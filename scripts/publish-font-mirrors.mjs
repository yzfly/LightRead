// App 的字体资源 (src/mobile/data/font-catalog.json) 主地址在 GitCode, 它对浏览器 UA 会返回 418;
// 本脚本把同一份字体包传到我们自己的 R2 作第二个地址 (mobile/services/fontDownloadCore.ts 依次尝试), 回读校验后写进 mirrors。
//   node scripts/publish-font-mirrors.mjs            # 上传 (已有同一份就不重传) 并写 mirrors
//   node scripts/publish-font-mirrors.mjs --check    # 只核对线上每个 mirrors 地址的大小与 SHA-256
// 需要 CLOUDFLARE_API_TOKEN (~/.config/tokenssh-ai/cloudflare-workers-token)。
// 地址含摘要, 按 immutable 缓存一年: 已有的地址不能换成另一份内容。
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const CATALOG = join(repo, 'src/mobile/data/font-catalog.json')
const R2_BUCKET = 'lightread-assets'
const HOST = 'https://lightread-assets.jiangshu.ai'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
export const mirrorKey = font => `fonts/${font.id}/${font.sha256.slice(0, 16)}/${font.archive}`

/** 读线上那份。带一次性查询串: 不带的话还没上传时的 404 会在 CDN 边缘缓存, 读者在那段时间里也拿到 404 */
async function live(url) {
  const res = await fetch(`${url}?publish-check=${Date.now()}`, { headers: { 'accept-encoding': 'identity', 'user-agent': 'LightRead' } })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

const matches = (bytes, font) => bytes.length === font.bytes && sha256(bytes) === font.sha256

/** 上传到含摘要的地址并回读校验; 线上已有同一份就不重传, 内容不同则报错。返回公开地址 */
export async function publishImmutable(key, asset, contentType, readBytes) {
  const url = `${HOST}/${key}`
  const existing = await live(url)
  if (existing) {
    if (!matches(existing, asset)) throw new Error(`${url} 已有另一份内容, 不能覆盖`)
    console.log(`${key}: 线上已有同一份, 不重传`)
    return url
  }
  const bytes = await readBytes()
  if (!matches(bytes, asset)) throw new Error(`${key}: 大小或 SHA-256 与登记不符, 不上传`)
  const work = mkdtempSync(join(tmpdir(), 'publish-asset-'))
  try {
    const file = join(work, 'asset')
    writeFileSync(file, bytes)
    execFileSync('npx', ['wrangler', 'r2', 'object', 'put', `${R2_BUCKET}/${key}`, '--file', file,
      '--content-type', contentType, '--cache-control', 'public, max-age=31536000, immutable', '--remote'],
    // 在 sync-server/ 下运行: 根目录构建会留下 .wrangler/deploy/config.json 干扰 wrangler
    { stdio: 'inherit', cwd: join(repo, 'sync-server') })
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  const back = await live(url)
  if (!back || !matches(back, asset)) throw new Error(`${url} 回读校验失败`)
  console.log(`${key}: 已上传并回读校验`)
  return url
}

async function publish(catalog) {
  for (const font of catalog) {
    const url = await publishImmutable(mirrorKey(font), font, 'application/zip', async () => {
      // GitCode 对浏览器 UA 返回 418, 用应用自己的 UA (services/remoteUserAgent.ts)
      const res = await fetch(font.url, { headers: { 'user-agent': 'LightRead' } })
      if (!res.ok) throw new Error(`${font.url}: HTTP ${res.status}`)
      return Buffer.from(await res.arrayBuffer())
    })
    font.mirrors = [url]
    console.log(`  ${url}  ${font.bytes} 字节  ${font.sha256}`)
  }
  writeFileSync(CATALOG, `${JSON.stringify(catalog, null, 2)}\n`)
  console.log(`已写 ${CATALOG}`)
}

async function check(catalog) {
  for (const font of catalog) {
    for (const url of font.mirrors ?? []) {
      const bytes = await live(url)
      if (!bytes || !matches(bytes, font)) throw new Error(`${url}: 线上内容与登记不符`)
      console.log(`${font.id}: ${url} ${bytes.length} 字节 SHA-256 一致`)
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const catalog = JSON.parse(readFileSync(CATALOG, 'utf8'))
  await (process.argv.includes('--check') ? check(catalog) : publish(catalog))
}
