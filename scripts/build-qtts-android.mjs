#!/usr/bin/env node
// 手机本机语音 (src-tauri/src/local_llm/qtts.rs) 用的 libqtts.so: llama.cpp 固定提交 + 入库补丁
// (src-tauri/vendor/patches/qtts-llama-a691b23.patch: 手写的 NEON 计算程序与 tools/qtts 的 C 接口 qtts.h),
// 用 NDK 编成 arm64-v8a 的动态库。应用运行时才 dlopen 它, 构建 Rust 时不链接;
// 它不进 APK (2026-12-12 用户要求安装包要小): 传到 R2 的固定地址, 随 0.6B 语音模型下载 (local_llm/mod.rs 的 QTTS_ANDROID_ENGINE)。
// - 缓存在 ~/.cache/lightread/qtts-android/<提交>-<补丁摘要>/, 补丁变了才重编;
// - llama.cpp 源码: LLAMA_CPP_DIR 指向已有的 checkout (要含这个提交), 否则从 GitHub 浅取这一个提交;
// - 库里的 ggml 按 armv8.2-a+dotprod+fp16 编译 (K30 Pro 实测比普通 armv8-a 快三成: 1.75 倍对 1.31 倍);
//   处理器没有这两组指令时 qtts_cpu_supported() 为 0、qtts_load 拒绝加载, 应用据此不提供这个模型;
// - C++ 运行库静态链接 (APK 里没有 libc++_shared.so), 去掉调试段 (发版检查 verifyNativeLibraries 会拒收)。
//
//   node scripts/build-qtts-android.mjs             # 打印库所在目录
//   node scripts/build-qtts-android.mjs --publish   # 传到 R2 并回读校验, 打印要填进 QTTS_ANDROID_ENGINE 的值 (补丁变了时)
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { elfSectionNames } from './apk-layout.mjs'

export const QTTS_ANDROID = {
  llamaCommit: 'a691b2345844ce1b430201fc5fd404ce062e05f2',
  patch: 'src-tauri/vendor/patches/qtts-llama-a691b23.patch',
  lib: 'libqtts.so',
}
const ABI = 'arm64-v8a'
/** 与 K30 Pro 上实测的那份相同; 低于 Android 9 的手机本来也没有跑得动的处理器 (加载不了时只是不提供) */
const ANDROID_PLATFORM = 'android-28'
const EM_AARCH64 = 183
/** 只影响 libqtts.so 自己带的那份 ggml; 应用其余部分仍按普通 armv8-a 编译 */
const CPU_FLAGS = ['-DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16', '-DQTTS_REQUIRE_FAST_CPU=ON']

const repo = fileURLToPath(new URL('..', import.meta.url))
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const latest = dir => (existsSync(dir) ? readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1) : undefined)

function ndkRoot(env) {
  const explicit = env.NDK_HOME || env.ANDROID_NDK_HOME
  if (explicit) return explicit
  const sdk = env.ANDROID_HOME || join(homedir(), 'android-sdk')
  const version = latest(join(sdk, 'ndk'))
  if (!version) throw new Error('找不到 Android NDK: 设置 NDK_HOME, 或装到 $ANDROID_HOME/ndk/')
  return join(sdk, 'ndk', version)
}

/** cmake / ninja 不在 PATH 时, 用 ~/.local/bin 或 Android SDK 自带的那份 */
function toolPath(env) {
  const sdk = env.ANDROID_HOME || join(homedir(), 'android-sdk')
  const sdkCmake = latest(join(sdk, 'cmake'))
  const extra = [join(homedir(), '.local/bin'), sdkCmake && join(sdk, 'cmake', sdkCmake, 'bin')].filter(Boolean)
  return [env.PATH, ...extra].join(delimiter)
}

const has = (cmd, env) => {
  try {
    execFileSync(cmd, ['--version'], { env, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/** 编好的库: aarch64 的 ELF, 不带调试段 */
function verified(file) {
  if (!existsSync(file)) return false
  const elf = readFileSync(file)
  if (elfSectionNames(elf, file).some(name => name.startsWith('.debug_'))) throw new Error(`${file} 带调试段`)
  if (elf.readUInt16LE(0x12) !== EM_AARCH64) throw new Error(`${file} 不是 arm64 的库`)
  return true
}

/** 取 llama.cpp 的固定提交到 src (桌面的 build-qtts-desktop.mjs 也用); 不转换换行符, 补丁才对得上 */
export function fetchSource(src, env) {
  const run = (args, opts = {}) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { env, stdio: 'inherit', ...opts })
  rmSync(src, { recursive: true, force: true })
  mkdirSync(src, { recursive: true })
  if (env.LLAMA_CPP_DIR) {
    // 已有的 checkout: 只导出这个提交的文件, 不动那边的工作区
    const archive = execFileSync('git', ['-C', env.LLAMA_CPP_DIR, 'archive', '--format=tar', QTTS_ANDROID.llamaCommit], { env, maxBuffer: 1 << 30 })
    execFileSync('tar', ['-x', '-C', src], { input: archive })
    return
  }
  run(['-C', src, 'init', '-q'])
  run(['-C', src, 'fetch', '-q', '--depth', '1', 'https://github.com/ggml-org/llama.cpp', QTTS_ANDROID.llamaCommit])
  run(['-C', src, 'checkout', '-q', 'FETCH_HEAD'])
}

/** 缓存目录与 R2 地址共用的键: <提交>-<补丁摘要> */
export function qttsKey() {
  const patch = join(repo, QTTS_ANDROID.patch)
  if (!existsSync(patch)) throw new Error(`找不到 ${QTTS_ANDROID.patch}: 手机语音引擎的 llama.cpp 补丁`)
  return `${QTTS_ANDROID.llamaCommit.slice(0, 7)}-${sha256(patch).slice(0, 16)}`
}
const R2_BUCKET = 'lightread-assets'
const r2Key = () => `engines/qtts-android/${qttsKey()}/${QTTS_ANDROID.lib}`
export const qttsEngineUrl = () => `https://lightread-assets.jiangshu.ai/${r2Key()}`

/** 登记表 (QTTS_ANDROID_ENGINE) 指向的必须是当前补丁编出的库, 否则读者下到的引擎与应用对不上 */
export function verifyQttsEnginePin(registry = join(repo, 'src-tauri/src/local_llm/mod.rs')) {
  const body = readFileSync(registry, 'utf8').match(/const QTTS_ANDROID_ENGINE: ModelFile = ModelFile \{([\s\S]*?)\n\};/)?.[1]
  if (!body) throw new Error(`${registry} 里没有 QTTS_ANDROID_ENGINE`)
  if (!body.includes(`"${qttsEngineUrl()}"`)) {
    throw new Error(`手机语音引擎的补丁变了, QTTS_ANDROID_ENGINE 还指着旧库: 运行 node scripts/build-qtts-android.mjs --publish, 把它打印的值填进 ${registry}`)
  }
}

/** 编出 (或取缓存) 后传到 R2, 回读校验, 打印登记表要填的值 */
async function publish() {
  const file = join(await ensureQttsAndroid(), QTTS_ANDROID.lib)
  const bytes = readFileSync(file), digest = sha256(file)
  // 地址按 immutable 缓存一年: 已有的不能换成另一份 (换 NDK 重编出的字节不同), 要换就得改补丁, 地址随之变
  const existing = await fetch(qttsEngineUrl())
  if (existing.ok) {
    const live = createHash('sha256').update(Buffer.from(await existing.arrayBuffer())).digest('hex')
    if (live !== digest) throw new Error(`${qttsEngineUrl()} 已有另一份库 (${live}), 不能覆盖; 登记表应填线上这份`)
    console.log(`线上已有同一份库, 不重传.`)
    return printPin(bytes.length, digest)
  }
  execFileSync('npx', ['wrangler', 'r2', 'object', 'put', `${R2_BUCKET}/${r2Key()}`, '--file', file,
    '--content-type', 'application/octet-stream', '--cache-control', 'public, max-age=31536000, immutable', '--remote'],
  // 在 sync-server/ 下运行: 根目录构建会留下 .wrangler/deploy/config.json 干扰 wrangler
  { stdio: 'inherit', cwd: join(repo, 'sync-server') })
  const live = Buffer.from(await (await fetch(qttsEngineUrl())).arrayBuffer())
  if (createHash('sha256').update(live).digest('hex') !== digest) throw new Error(`${qttsEngineUrl()} 回读校验失败`)
  console.log('已发布并回读校验.')
  printPin(bytes.length, digest)
}

function printPin(size, digest) {
  console.log(`QTTS_ANDROID_ENGINE:\n    size: ${size.toLocaleString('en').replaceAll(',', '_')},\n    sha256: "${digest}",\n    urls_cn: &["${qttsEngineUrl()}"],`)
}

/** 确保 libqtts.so 在本机缓存里 (没有就取源码、打补丁、编译), 返回所在目录 */
export async function ensureQttsAndroid() {
  const patch = join(repo, QTTS_ANDROID.patch)
  const env = { ...process.env }
  env.PATH = toolPath(env)
  const key = qttsKey()
  const root = join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'lightread/qtts-android', key)
  const dir = join(root, ABI)
  const out = join(dir, QTTS_ANDROID.lib)
  if (verified(out)) return dir

  const src = join(root, 'src')
  const build = join(root, 'build')
  fetchSource(src, env)
  execFileSync('git', ['apply', '--whitespace=nowarn', patch], { cwd: src, env, stdio: 'inherit' })

  const ndk = ndkRoot(env)
  if (!has('cmake', env)) throw new Error('找不到 cmake: 装到 PATH 或 ~/.local/bin')
  rmSync(build, { recursive: true, force: true })
  execFileSync('cmake', [
    '-S', src, '-B', build, '-G', has('ninja', env) ? 'Ninja' : 'Unix Makefiles',
    `-DCMAKE_TOOLCHAIN_FILE=${join(ndk, 'build/cmake/android.toolchain.cmake')}`,
    `-DANDROID_ABI=${ABI}`, `-DANDROID_PLATFORM=${ANDROID_PLATFORM}`, '-DANDROID_STL=c++_static',
    '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_POSITION_INDEPENDENT_CODE=ON', '-DBUILD_SHARED_LIBS=OFF',
    '-DGGML_NATIVE=OFF', ...CPU_FLAGS, '-DGGML_OPENMP=OFF', '-DLLAMA_CURL=OFF', '-DLLAMA_OPENSSL=OFF',
    '-DLLAMA_BUILD_TESTS=OFF', '-DLLAMA_BUILD_EXAMPLES=OFF', '-DLLAMA_BUILD_SERVER=OFF', '-DLLAMA_BUILD_TOOLS=ON',
  ], { env, stdio: 'inherit' })
  execFileSync('cmake', ['--build', build, '--target', 'qtts', '-j', String(Math.min(8, availableParallelism()))], { env, stdio: 'inherit' })

  const host = latest(join(ndk, 'toolchains/llvm/prebuilt'))
  mkdirSync(dir, { recursive: true })
  const built = join(build, 'bin', QTTS_ANDROID.lib)
  if (host) execFileSync(join(ndk, 'toolchains/llvm/prebuilt', host, 'bin/llvm-strip'), ['--strip-unneeded', '-o', out, built], { stdio: 'inherit' })
  else copyFileSync(built, out)
  if (!verified(out)) throw new Error(`没有编出 ${out}`)
  writeFileSync(join(dir, 'SOURCE.txt'), `llama.cpp ${QTTS_ANDROID.llamaCommit} + ${QTTS_ANDROID.patch} (sha256 ${sha256(patch)})\nlibqtts.so sha256 ${sha256(out)}\n`)
  rmSync(build, { recursive: true, force: true })
  return dir
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--publish')) await publish()
  else console.log(await ensureQttsAndroid())
}
