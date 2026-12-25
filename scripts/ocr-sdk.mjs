// 扫描识别的构建依赖：只链接 MNN 的 CPU 推理静态库。读者选择识别后才下载字典和模型。
// 桌面由 tauri 的 beforeBuildCommand / beforeDevCommand 自动运行；直接用 cargo 前先跑一次
// `node scripts/ocr-sdk.mjs`。库放进 .cargo/config.toml 指定的固定目录。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const tag = 'mnn-3.6.1-d407447e-r1'
const digests = {
  'android-arm64-v8a': '82988d6ad8feae7868c43c139bab4e968920c57505b963b47a7f96d6ffa50dcc',
  'ios-arm64': '7c4704add39db7f20943fbe83286dfab39e91ebb6bbeeab4175c24324c6bd755',
  'ios-arm64-sim': 'c439bed33ffa6f85b748d81f6593142dff10a2a44b10899c57a4123a6d2c0f13',
  'linux-x86_64': 'f1cf3e509deb82769db038f55af7eb63aeab1c5ffd8d4ba80efbf9af38b17474',
  'linux-aarch64': '069967b5d83d90339c6a553ed2820051e53f5a7d45b6c741221e2e988f0f474d',
  'macos-universal': '1bd39996fe07940efb36918b78f349f8e317899a41071f4dcaffb7ce0e124bf3',
  'windows-x86_64': '13f70a97a99108b206f99b08f185c6b0c189f145256889f5c54b61fccc79f949',
  'windows-aarch64': '88ce9d5f3cedefd2d08d6c8b0b939fce37587d0231b55977265195c969709edc',
}
const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const cache = join(repo, 'src-tauri/target/ocr-sdk')

export function ocrSdk(target, ndkToolchain) {
  const expected = digests[target]
  if (!expected) throw new Error(`OCR 不支持构建目标 ${target}`)
  const windows = target.startsWith('windows-')
  const name = `${tag}-${target}`
  const archive = name + (windows ? '.zip' : '.tar.gz')
  const root = join(cache, name)
  const dir = join(root, 'lib')
  mkdirSync(cache, { recursive: true })
  if (!existsSync(root)) {
    const tmp = mkdtempSync(join(cache, 'sdk-'))
    try {
      const file = join(tmp, archive)
      const pinned = process.env.MNN_PREBUILT_CACHE_DIR && resolve(process.env.MNN_PREBUILT_CACHE_DIR, archive)
      if (pinned && existsSync(pinned)) copyFileSync(pinned, file)
      else execFileSync('curl', ['-fsSL', '--proto', '=https', '--retry', '3', '--max-time', '300', '-o', file,
        `https://github.com/zibo-chen/mnn-native-prebuilds/releases/download/${tag}/${archive}`])
      if (createHash('sha256').update(readFileSync(file)).digest('hex') !== expected) {
        throw new Error(`OCR 构建依赖校验失败 ${name}`)
      }
      // Windows 自带的 bsdtar 能解 zip；Git Bash 的 GNU tar 会抢在前面，所以写全路径
      const tar = windows && process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
      const lib = windows ? 'MNN_static.lib' : 'libMNN.a'
      execFileSync(tar, ['-xf', archive, name + '/include', `${name}/lib/${lib}`, name + '/LICENSE-MNN.txt'], { cwd: tmp })
      // 包里的 MNN.lib 是动态库的导入库，静态库要用链接时查找的名字
      if (windows) renameSync(join(tmp, name, 'lib', lib), join(tmp, name, 'lib/MNN.lib'))
      renameSync(join(tmp, name), root)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
  if (target === 'android-arm64-v8a') {
    if (!ndkToolchain) throw new Error('OCR 构建需要 Android NDK')
    // 避免将整个 sysroot 加入链接路径，导致静态 libc 抢在 Android 的系统库之前被链接。
    for (const lib of ['libc++_static.a', 'libc++abi.a']) {
      copyFileSync(join(ndkToolchain, 'sysroot/usr/lib/aarch64-linux-android', lib), join(dir, lib))
    }
  }
  return { MNN_LIB_DIR: dir, MNN_INCLUDE_DIR: join(root, 'include') }
}

/** tauri 给的目标平台优先，否则按本机；移动端由 build-android / build-ios 自己取，这里返回 null。 */
export function desktopTarget(env = process.env, platform = process.platform, arch = process.arch) {
  const os = env.TAURI_ENV_PLATFORM ?? { win32: 'windows', darwin: 'macos', linux: 'linux' }[platform]
  if (os === 'darwin' || os === 'macos') return 'macos-universal'
  if (os !== 'windows' && os !== 'linux') return null
  const cpu = env.TAURI_ENV_ARCH ?? { x64: 'x86_64', arm64: 'aarch64' }[arch]
  return `${os}-${cpu}`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = desktopTarget()
  if (target) {
    const active = join(cache, 'desktop')
    const stamp = join(active, 'target.txt')
    const want = `${tag}-${target}`
    if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== want) {
      ocrSdk(target)
      rmSync(active, { recursive: true, force: true })
      cpSync(join(cache, want), active, { recursive: true })
      writeFileSync(stamp, want)
    }
    console.log(`扫描识别引擎库 ${want}`)
  }
}
