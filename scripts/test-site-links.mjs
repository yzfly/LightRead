// 应用内官网链接与站点构建的路径一致 (src/services/siteLinks.ts ↔ scripts/build-site.mjs)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/services/siteLinks.ts', import.meta.url), 'utf8')
const build = readFileSync(new URL('./build-site.mjs', import.meta.url), 'utf8')

test('每个应用内映射都对应 build-site.mjs 生成的页面', () => {
  const app = [...src.matchAll(/'(docs\/[^']+\.md)': '([^']*)'/g)].map(m => [m[1], m[2]])
  const site = new Map([...build.matchAll(/src: '([^']+)', out: '([^']+)'/g)].map(m => [m[1], m[2].replace(/index\.html$/, '')]))
  assert.ok(app.length >= 10)
  assert.equal(app.length, site.size)
  for (const [repo, page] of app) assert.equal(site.get(repo), page, repo)
})

test('站点地址一致', () => {
  assert.match(src, /SITE_URL = 'https:\/\/code\.jiangshu\.ai\/LightRead\/'/)
  assert.match(build, /SITE = 'https:\/\/code\.jiangshu\.ai\/LightRead\/'/)
})

test('中英文 README 和官网提供各平台固定下载地址，iOS 保留两条入口', () => {
  const platforms = ['android','ios','ipa','windows','windows-arm64','mac','mac-intel',
    'linux','linux-arm64','linux-deb','linux-arm64-deb','linux-rpm','linux-arm64-rpm']
  for (const path of ['README.md', 'README.en.md']) {
    const text = readFileSync(new URL('../' + path, import.meta.url), 'utf8')
    const links = [...text.matchAll(/\]\(https:\/\/code\.jiangshu\.ai\/LightRead\/download\/([a-z0-9-]+)\)/g)]
    assert.deepEqual(new Set(links.map(m => m[1])), new Set(platforms), path)
    assert.match(text.split('</div>')[0], /IPA[^\]]*(?:自签|sign it yourself)/)
    assert.ok(text.includes('docs/installation.md#ios-ipa'))
  }
  const site = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8')
  for (const platform of platforms) assert.ok(site.includes(`href="download/${platform}"`), platform)
  assert.ok(readFileSync(new URL('../docs/installation.md', import.meta.url), 'utf8').includes('id="ios-ipa"'))
})
