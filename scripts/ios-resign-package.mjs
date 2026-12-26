// 仅对本项目的真机归档副本操作。TestFlight 的导出包和原归档始终保留原签名。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function packageForSigning(app, output, version) {
  const field = key => execFileSync('plutil', ['-extract', key, 'raw', '-o', '-', join(app, 'Info.plist')], { encoding: 'utf8' }).trim()
  if (!/^\d+\.\d+\.\d+$/.test(version) || field('CFBundleShortVersionString') !== version ||
      field('CFBundleIdentifier') !== 'com.yzfly.lightread' || field('DTPlatformName') !== 'iphoneos' ||
      field('CFBundleExecutable') !== 'LightRead') throw new Error('需要匹配当前版本的轻阅 iPhoneOS 归档')
  const name = `LightRead_${version}_ios_resign.ipa`
  mkdirSync(output, { recursive: true })
  const stage = mkdtempSync(join(output, '.stage-'))
  try {
    const target = join(stage, 'Payload/LightRead.app')
    mkdirSync(join(stage, 'Payload'))
    execFileSync('ditto', ['--norsrc', '--noextattr', app, target])
    const binary = join(target, 'LightRead')
    if (execFileSync('lipo', ['-archs', binary], { encoding: 'utf8' }).trim() !== 'arm64') throw new Error('需要 arm64 真机包')
    const loadCommands = () => execFileSync('otool', ['-l', binary], { encoding: 'utf8' })
    if (loadCommands().includes('cmd LC_CODE_SIGNATURE')) execFileSync('codesign', ['--remove-signature', target])
    for (const metadata of ['embedded.mobileprovision', '_CodeSignature']) {
      rmSync(join(target, metadata), { recursive: true, force: true })
    }
    if (/cmd LC_CODE_SIGNATURE|cryptid [1-9]/.test(loadCommands()) ||
        readdirSync(target, { recursive: true }).some(path => /(?:\.mobileprovision|\.p12|\.p8|\.pem|\.key|\.appex|\.framework|_CodeSignature)$/i.test(path))) {
      throw new Error('自签包中存在未处理的签名、授权文件或嵌套组件')
    }
    execFileSync('zip', ['-qrX', name, 'Payload'], { cwd: stage })
    execFileSync('unzip', ['-tq', name], { cwd: stage })
    const file = join(output, name)
    const hash = createHash('sha256').update(readFileSync(join(stage, name))).digest('hex')
    copyFileSync(join(stage, name), file)
    writeFileSync(join(output, 'SHA256SUMS'), `${hash}  ${name}\n`)
    console.log('已生成自签用 IPA', file, hash)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
