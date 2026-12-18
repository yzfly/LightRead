#!/usr/bin/env node
// 把 packaging/ 下各渠道的清单从 release.json 记录的版本改到新的桌面版本。
// 安装包的 SHA-256 取自该版本 Release 的 SHA256SUMS，提交取自 tag。
//
//   node packaging/bump.mjs --version 2.16.0 --sums SHA256SUMS --commit <sha> --date 2026-12-20 [--dir packaging]
//
// 只做字面替换：旧版本号、旧摘要、旧提交换成新的；metainfo 另外加一条 <release>。
// 新版本与记录相同时不改任何文件。发版后的自动更新见 .github/workflows/distribute.yml。
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

// 各渠道用到的桌面安装包（{v} 是版本号）
export const ASSETS = [
  'LightRead_{v}_x64-setup.exe',
  'LightRead_{v}_arm64-installer.exe',
  'LightRead_{v}_aarch64.dmg',
  'LightRead_{v}_x64.dmg',
  'LightRead_{v}_amd64.deb',
]

// 只做字面替换的文件
const PLAIN = [
  'winget/yzfly.LightRead.yaml',
  'winget/yzfly.LightRead.installer.yaml',
  'winget/yzfly.LightRead.locale.en-US.yaml',
  'winget/yzfly.LightRead.locale.zh-CN.yaml',
  'homebrew/lightread.rb',
  'aur/PKGBUILD',
  'aur/.SRCINFO',
  'flatpak/io.github.yzfly.LightRead.yml',
]
const METAINFO = 'flatpak/io.github.yzfly.LightRead.metainfo.xml'

export function parseSums(text) {
  const sums = new Map()
  for (const line of text.split('\n')) {
    const m = line.match(/^([0-9a-f]{64})\s+\*?(.+?)\s*$/i)
    if (m) sums.set(m[2], m[1].toLowerCase())
  }
  return sums
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// 版本号前后不能紧挨数字或点，免得 2.15.0 匹配到 12.15.0 或 2.15.01
const versionPattern = (v) => new RegExp(`(?<![\\d.])${escape(v)}(?![\\d])`, 'g')

export function bump(dir, { version, sums, commit, date }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`版本号应为 X.Y.Z：${version}`)
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`提交应为 40 位 SHA：${commit}`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`日期应为 YYYY-MM-DD：${date}`)
  const recordPath = join(dir, 'release.json')
  const old = JSON.parse(readFileSync(recordPath, 'utf8'))
  if (old.version === version) return false

  const hashes = {}
  const swaps = [] // [旧摘要, 新摘要]
  for (const pattern of ASSETS) {
    const name = pattern.replace('{v}', version)
    const hash = sums.get(name)
    if (!hash) throw new Error(`SHA256SUMS 里没有 ${name}`)
    const before = old.sha256[pattern]
    if (!before) throw new Error(`release.json 缺少 ${pattern} 的摘要`)
    hashes[pattern] = hash
    swaps.push([before, hash])
  }

  for (const file of PLAIN) {
    const path = join(dir, file)
    let text = readFileSync(path, 'utf8')
    for (const [before, after] of swaps) {
      text = text.replaceAll(before, after).replaceAll(before.toUpperCase(), after.toUpperCase())
    }
    text = text.replaceAll(old.commit, commit).replace(versionPattern(old.version), version)
    text = text.replace(/^ReleaseDate: .*$/m, `ReleaseDate: ${date}`)
    text = text.replace(/^pkgrel=.*$/m, 'pkgrel=1').replace(/^\tpkgrel = .*$/m, '\tpkgrel = 1')
    writeFileSync(path, text)
  }

  const metainfoPath = join(dir, METAINFO)
  let metainfo = readFileSync(metainfoPath, 'utf8')
  metainfo = metainfo.replaceAll(`/LightRead/v${old.version}/`, `/LightRead/v${version}/`)
  const release =
    `    <release version="${version}" date="${date}">\n` +
    `      <url type="details">https://github.com/yzfly/LightRead/releases/tag/v${version}</url>\n` +
    `    </release>\n`
  metainfo = metainfo.replace(/( *)<releases>\n/, (m) => m + release)
  writeFileSync(metainfoPath, metainfo)

  writeFileSync(recordPath, JSON.stringify({ version, commit, date, sha256: hashes }, null, 2) + '\n')
  return true
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      version: { type: 'string' },
      sums: { type: 'string' },
      commit: { type: 'string' },
      date: { type: 'string' },
      dir: { type: 'string', default: dirname(fileURLToPath(import.meta.url)) },
    },
  })
  const version = (values.version ?? '').replace(/^v/, '')
  const changed = bump(values.dir, {
    version,
    sums: parseSums(readFileSync(values.sums, 'utf8')),
    commit: values.commit ?? '',
    date: values.date ?? '',
  })
  console.log(changed ? `packaging 已更新到 ${version}` : `packaging 已是 ${version}`)
}
