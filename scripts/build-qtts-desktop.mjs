#!/usr/bin/env node
// 电脑上的本机语音 (src-tauri/src/local_llm/qtts.rs) 用的引擎库: Windows x64 的 qtts.dll、Apple 芯片 Mac 的 libqtts.dylib。
// 与手机的 build-qtts-android.mjs 同一份 llama.cpp 固定提交 + 入库补丁, 只是编给电脑。应用运行时才加载它,
// 构建 Rust 时不链接; 打包时经 tauri build --config <这里写出的配置> 放进安装包:
//   Windows: 安装目录 (程序旁边), 来自 bundle.resources;
//   macOS:   LightRead.app/Contents/Frameworks, 来自 bundle.macOS.frameworks (tauri 打包时与应用一起签名)。
// 其他平台 (Linux、Intel Mac、Windows ARM) 不带这个库, 本机语音的 0.6B 在那里显示「这个版本没有带本机语音引擎」。
//
// - 缓存在 ~/.cache/lightread/qtts-desktop/<提交>-<补丁摘要>/<目标>/, 补丁变了才重编;
// - llama.cpp 源码: LLAMA_CPP_DIR 指向已有的 checkout (要含这个提交), 否则从 GitHub 浅取这一个提交;
// - Windows: 必须用 clang-cl (补丁里 x86 的快速计算程序只在 Clang 下编进去; MSVC 编出的库慢得多),
//   默认走 Visual Studio 生成器的 ClangCL 工具集 (GitHub 的 Windows 机器自带); C 运行库静态链接 (与根目录
//   .cargo/config.toml 一致, 用户机器不需要装 VC 运行库)。ggml 按 AVX2 + FMA + F16C 编, 处理器没有这些指令时
//   qtts_cpu_supported() 为 0, 应用不提供这个模型。QTTS_WIN_TOOLCHAIN 指向 clang-cl 交叉工具链文件时改用 Ninja
//   (在 Linux 上用 cargo-xwin 的工具链验证这个脚本);
// - macOS: 只编 arm64, 最低 macOS 11 (Apple 芯片的第一版)。不用 GGML_NATIVE (那样会按构建机的芯片编,
//   旧芯片上可能用到没有的指令), 固定 armv8.2-a+dotprod+fp16: M1 起的每一代都有, 与手机同一组指令;
//   只依赖系统库 (Accelerate 等), 不带 Metal (这个模型只用处理器)。
//
//   node scripts/build-qtts-desktop.mjs [--target <rust 目标>] [--tauri-config <输出.json>]
//   不给 --target 时按本机; 打印库的路径。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { QTTS_ANDROID, fetchSource } from './build-qtts-android.mjs'

export const QTTS_DESKTOP_TARGETS = {
  'x86_64-pc-windows-msvc': { lib: 'qtts.dll', os: 'windows' },
  'aarch64-apple-darwin': { lib: 'libqtts.dylib', os: 'macos' },
}
const MACOS_MIN = '11.0'
const COMMON = [
  '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF', '-DGGML_NATIVE=OFF', '-DGGML_OPENMP=OFF',
  '-DLLAMA_CURL=OFF', '-DLLAMA_OPENSSL=OFF', '-DLLAMA_BUILD_TESTS=OFF', '-DLLAMA_BUILD_EXAMPLES=OFF',
  '-DLLAMA_BUILD_SERVER=OFF', '-DLLAMA_BUILD_TOOLS=ON',
]
const PLATFORM_FLAGS = {
  windows: [
    '-DCMAKE_POLICY_DEFAULT_CMP0091=NEW', '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded',
    '-DGGML_AVX=ON', '-DGGML_AVX2=ON', '-DGGML_FMA=ON', '-DGGML_F16C=ON',
    // ggml 的大小核检测要用 advapi32 (注册表)
    '-DCMAKE_SHARED_LINKER_FLAGS=advapi32.lib', '-DCMAKE_EXE_LINKER_FLAGS=advapi32.lib',
  ],
  macos: [
    '-DCMAKE_OSX_ARCHITECTURES=arm64', `-DCMAKE_OSX_DEPLOYMENT_TARGET=${MACOS_MIN}`,
    '-DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16', '-DGGML_METAL=OFF',
  ],
}

const repo = fileURLToPath(new URL('..', import.meta.url))
/** Windows 打包前把库拷到 src-tauri 下的这个目录 (不入库, 见 .gitignore) */
const BUNDLE_DIR = 'qtts-bundle'
const sha256 = buf => createHash('sha256').update(buf).digest('hex')

function hostTarget() {
  if (process.platform === 'win32' && process.arch === 'x64') return 'x86_64-pc-windows-msvc'
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'aarch64-apple-darwin'
  return undefined
}

/** 编好的库是对的架构: PE 的机器号 0x8664 / Mach-O 64 位的 arm64 */
export function libArch(buf) {
  if (buf.length > 0x40 && buf.readUInt16LE(0) === 0x5a4d) {
    const pe = buf.readUInt32LE(0x3c)
    return buf.readUInt32LE(pe) === 0x4550 && buf.readUInt16LE(pe + 4) === 0x8664 ? 'x86_64-pc-windows-msvc' : 'pe-other'
  }
  if (buf.length > 8 && buf.readUInt32LE(0) === 0xfeedfacf) return buf.readUInt32LE(4) === 0x0100000c ? 'aarch64-apple-darwin' : 'macho-other'
  return 'unknown'
}

function verified(file, target) {
  if (!existsSync(file)) return false
  const buf = readFileSync(file)
  if (libArch(buf) !== target) throw new Error(`${file} 不是 ${target} 的库 (${libArch(buf)})`)
  // C 接口: 应用按名字找这些函数 (qtts.rs 的 Api)
  for (const name of ['qtts_cpu_supported', 'qtts_load', 'qtts_speak', 'qtts_free']) {
    if (!buf.includes(Buffer.from(name))) throw new Error(`${file} 缺少 ${name}`)
  }
  if (QTTS_DESKTOP_TARGETS[target].os === 'macos' && process.platform === 'darwin') {
    // 只能依赖系统自带的库: 读者的 Mac 上没有 Homebrew 之类
    const deps = execFileSync('otool', ['-L', file], { encoding: 'utf8' }).split('\n').slice(1).map(l => l.trim().split(' ')[0]).filter(Boolean)
    const foreign = deps.filter(d => !d.startsWith('/usr/lib/') && !d.startsWith('/System/') && !d.endsWith('libqtts.dylib'))
    if (foreign.length) throw new Error(`${file} 依赖了系统以外的库: ${foreign.join(', ')}`)
  }
  return true
}

/** 补丁按 LF 读 (Windows 上检出的仓库可能把它转成 CRLF, 那样对不上 llama.cpp 的源码) */
function readPatch() {
  const path = join(repo, QTTS_ANDROID.patch)
  if (!existsSync(path)) throw new Error(`找不到 ${QTTS_ANDROID.patch}: 本机语音引擎的 llama.cpp 补丁`)
  return Buffer.from(readFileSync(path, 'utf8').replace(/\r\n/g, '\n'))
}

function findBuilt(build, lib) {
  for (const sub of ['bin', 'bin/Release', 'tools/qtts/Release', 'tools/qtts']) {
    const file = join(build, sub, lib)
    if (existsSync(file)) return file
  }
  throw new Error(`没有编出 ${lib} (在 ${build} 下找不到)`)
}

/** 确保库在本机缓存里 (没有就取源码、打补丁、编译), 返回库的路径 */
export function ensureQttsDesktop(target = hostTarget()) {
  const spec = QTTS_DESKTOP_TARGETS[target]
  if (!spec) throw new Error(`本机语音引擎库只编给 ${Object.keys(QTTS_DESKTOP_TARGETS).join(' / ')} (收到 ${target ?? '本机'})`)
  const patch = readPatch()
  const env = { ...process.env }
  const key = `${QTTS_ANDROID.llamaCommit.slice(0, 7)}-${sha256(patch).slice(0, 16)}`
  const root = join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'lightread/qtts-desktop', key)
  const dir = join(root, target)
  const out = join(dir, spec.lib)
  if (verified(out, target)) return out

  // 源码与编译目录都在按补丁摘要区分的目录里: 中断后再跑接着编, 不重新取源码
  const src = join(root, 'src')
  const build = join(root, `build-${target}`)
  const patched = join(root, 'src.patched')
  if (!existsSync(patched)) {
    fetchSource(src, env)
    const patchFile = join(root, 'qtts.patch')
    writeFileSync(patchFile, patch)
    execFileSync('git', ['apply', '--whitespace=nowarn', patchFile], { cwd: src, env, stdio: 'inherit' })
    writeFileSync(patched, `${QTTS_ANDROID.llamaCommit}\n`)
  }
  const generator = spec.os === 'windows'
    ? (env.QTTS_WIN_TOOLCHAIN ? ['-G', 'Ninja', `-DCMAKE_TOOLCHAIN_FILE=${env.QTTS_WIN_TOOLCHAIN}`] : ['-A', 'x64', '-T', 'ClangCL'])
    : []
  execFileSync('cmake', ['-S', src, '-B', build, ...generator, ...COMMON, ...PLATFORM_FLAGS[spec.os]], { env, stdio: 'inherit' })
  execFileSync('cmake', ['--build', build, '--config', 'Release', '--target', 'qtts', '-j', String(Math.min(8, availableParallelism()))], { env, stdio: 'inherit' })

  mkdirSync(dir, { recursive: true })
  const built = findBuilt(build, spec.lib)
  // 去掉本地符号 (导出的 qtts_* 留着); 签名由 tauri 打包时做
  if (spec.os === 'macos') execFileSync('strip', ['-x', '-o', out, built], { stdio: 'inherit' })
  else copyFileSync(built, out)
  if (!verified(out, target)) throw new Error(`没有编出 ${out}`)
  writeFileSync(join(dir, 'SOURCE.txt'), `llama.cpp ${QTTS_ANDROID.llamaCommit} + ${QTTS_ANDROID.patch} (LF sha256 ${sha256(patch)})\n${spec.lib} sha256 ${sha256(readFileSync(out))}\n`)
  rmSync(build, { recursive: true, force: true })
  return out
}

/** tauri build --config 用的配置片段: 把库放进安装包 */
export function tauriConfigFor(target, lib) {
  const { os } = QTTS_DESKTOP_TARGETS[target]
  return os === 'windows' ? { bundle: { resources: { [lib]: QTTS_DESKTOP_TARGETS[target].lib } } } : { bundle: { macOS: { frameworks: [lib] } } }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = name => {
    const i = process.argv.indexOf(name)
    return i > 0 ? process.argv[i + 1] : undefined
  }
  const target = arg('--target') ?? hostTarget()
  const lib = ensureQttsDesktop(target)
  const config = arg('--tauri-config')
  if (config) {
    // Windows: tauri 解析不了另一个盘上的绝对路径资源 (GitHub 的机器上缓存在 C:, 源码在 D:, 报
    // 「resource path /Users\… doesn't exist」)。拷进 src-tauri, 按相对 src-tauri 的路径给它
    let bundled = lib
    if (QTTS_DESKTOP_TARGETS[target].os === 'windows') {
      const dir = join(repo, 'src-tauri', BUNDLE_DIR)
      mkdirSync(dir, { recursive: true })
      copyFileSync(lib, join(dir, QTTS_DESKTOP_TARGETS[target].lib))
      bundled = `${BUNDLE_DIR}/${QTTS_DESKTOP_TARGETS[target].lib}`
    }
    mkdirSync(dirname(resolve(config)), { recursive: true })
    writeFileSync(config, `${JSON.stringify(tauriConfigFor(target, bundled), null, 2)}\n`)
  }
  console.log(lib)
}
