// node --test packaging/bump.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ASSETS, bump, parseSums } from './bump.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const record = JSON.parse(readFileSync(join(here, 'release.json'), 'utf8'))

function copy() {
  const dir = mkdtempSync(join(tmpdir(), 'lightread-packaging-'))
  cpSync(here, dir, { recursive: true, filter: (p) => !/(node|cargo)-sources\.json$/.test(p) })
  return dir
}
const files = (dir) =>
  readdirSync(dir, { recursive: true })
    .map((f) => join(dir, f))
    .filter((p) => statSync(p).isFile() && !/\.(mjs|sh)$|release\.json$|\.gitignore$/.test(p))

test('release.json 记录的摘要都出现在清单里', () => {
  const all = files(here).map((p) => readFileSync(p, 'utf8').toLowerCase()).join('\n')
  for (const pattern of ASSETS) assert.ok(all.includes(record.sha256[pattern]), pattern)
  assert.ok(all.includes(record.commit))
})

test('换到新版本后不留旧版本号、旧摘要和旧提交', () => {
  const dir = copy()
  const sums = new Map(ASSETS.map((p, i) => [p.replace('{v}', '12.3.4'), String(i).repeat(64)]))
  const commit = 'a'.repeat(40)
  assert.equal(bump(dir, { version: '12.3.4', sums, commit, date: '2027-01-02' }), true)
  for (const path of files(dir)) {
    const text = readFileSync(path, 'utf8')
    const lower = text.toLowerCase()
    for (const pattern of ASSETS) assert.ok(!lower.includes(record.sha256[pattern]), `${path} 仍有旧摘要`)
    assert.ok(!text.includes(record.commit), `${path} 仍有旧提交`)
    if (path.endsWith('.metainfo.xml')) {
      // 旧版本留在发布历史里, 新版本排在最前
      assert.ok(text.indexOf('version="12.3.4"') < text.indexOf(`version="${record.version}"`))
      assert.ok(!text.includes(`/v${record.version}/docs/`))
    } else {
      assert.ok(!text.includes(record.version), `${path} 仍有旧版本号`)
    }
  }
  const installer = readFileSync(join(dir, 'winget/yzfly.LightRead.installer.yaml'), 'utf8')
  assert.match(installer, /InstallerSha256: 0{64}/)
  assert.match(installer, /ReleaseDate: 2027-01-02/)
  assert.match(installer, /download\/v12\.3\.4\/LightRead_12\.3\.4_x64-setup\.exe/)
  assert.match(readFileSync(join(dir, 'homebrew/lightread.rb'), 'utf8'), /version "12\.3\.4"/)
  assert.match(readFileSync(join(dir, 'aur/.SRCINFO'), 'utf8'), /pkgver = 12\.3\.4/)
  assert.match(readFileSync(join(dir, 'flatpak/io.github.yzfly.LightRead.yml'), 'utf8'), /tag: v12\.3\.4\n\s+commit: a{40}/)
  // 再跑一次同一版本不改文件
  assert.equal(bump(dir, { version: '12.3.4', sums, commit, date: '2027-01-02' }), false)
})

test('SHA256SUMS 缺少安装包时拒绝更新', () => {
  const dir = copy()
  assert.throws(() => bump(dir, { version: '12.3.4', sums: new Map(), commit: 'a'.repeat(40), date: '2027-01-02' }), /SHA256SUMS 里没有/)
})

test('解析 SHA256SUMS', () => {
  const sums = parseSums(`${'A'.repeat(64)}  LightRead_1.0.0_x64.dmg\n${'b'.repeat(64)} *SHA256SUMS\n`)
  assert.equal(sums.get('LightRead_1.0.0_x64.dmg'), 'a'.repeat(64))
  assert.equal(sums.size, 2)
})

test('Flatpak 离线取的扫描识别引擎与 scripts/ocr-sdk.mjs 是同一份', () => {
  const script = readFileSync(join(here, '../scripts/ocr-sdk.mjs'), 'utf8')
  const manifest = readFileSync(join(here, 'flatpak/io.github.yzfly.LightRead.yml'), 'utf8')
  const tag = script.match(/const tag = '([^']+)'/)[1]
  const sha256 = script.match(/'linux-x86_64': '(\w{64})'/)[1]
  assert.ok(manifest.includes(`/${tag}/${tag}-linux-x86_64.tar.gz\n        sha256: ${sha256}`))
})
