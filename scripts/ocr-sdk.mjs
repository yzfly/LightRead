// 构建期只链接 MNN 的 CPU 推理库。读者选择识别后才下载字典和模型。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const tag = 'mnn-3.6.1-d407447e-r1'
const digests = {
  'android-arm64-v8a': '82988d6ad8feae7868c43c139bab4e968920c57505b963b47a7f96d6ffa50dcc',
  'ios-arm64': '7c4704add39db7f20943fbe83286dfab39e91ebb6bbeeab4175c24324c6bd755',
  'ios-arm64-sim': 'c439bed33ffa6f85b748d81f6593142dff10a2a44b10899c57a4123a6d2c0f13',
}

export function ocrSdk(target, ndkToolchain) {
  const expected = digests[target]
  if (!expected) throw new Error(`OCR 不支持构建目标 ${target}`)
  const name = `${tag}-${target}`
  const cache = resolve('src-tauri/target/ocr-sdk')
  const root = join(cache, name)
  const dir = join(root, 'lib')
  const includes = join(root, 'include')
  mkdirSync(cache, { recursive: true })
  if (!existsSync(root)) {
    const tmp = mkdtempSync(join(cache, 'sdk-'))
    try {
      const file = join(tmp, name + '.tar.gz')
      const pinned = process.env.MNN_PREBUILT_CACHE_DIR && join(process.env.MNN_PREBUILT_CACHE_DIR, name + '.tar.gz')
      if (pinned && existsSync(pinned)) copyFileSync(pinned, file)
      else execFileSync('curl', ['-fsSL', '--proto', '=https', '--retry', '3', '--max-time', '300', '-o', file,
        `https://github.com/zibo-chen/mnn-native-prebuilds/releases/download/${tag}/${name}.tar.gz`])
      if (createHash('sha256').update(readFileSync(file)).digest('hex') !== expected) {
        throw new Error(`OCR 构建依赖校验失败 ${name}`)
      }
      execFileSync('tar', ['-xzf', file, '-C', tmp, name + '/include', name + '/lib/libMNN.a', name + '/LICENSE-MNN.txt'])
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
  return { MNN_LIB_DIR: dir, MNN_INCLUDE_DIR: includes }
}
