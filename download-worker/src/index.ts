/**
 * 轻阅固定下载链接 (路由 code.jiangshu.ai/LightRead/download*):
 *
 *   /LightRead/download/                 按访问者系统跳到对应安装包; 识别不了回主页下载区
 *   /LightRead/download/windows          Windows x64 安装包 (.exe)       windows-arm64: ARM64 (.exe)
 *   /LightRead/download/mac              macOS Apple 芯片 (.dmg)        mac-intel: Intel (.dmg)
 *   /LightRead/download/linux            Linux x64 AppImage            linux-deb / linux-rpm
 *   /LightRead/download/linux-arm64      Linux ARM64 AppImage          linux-arm64-deb / linux-arm64-rpm
 *   /LightRead/download/android          安卓 App (.apk, app-vX.Y.Z 线)
 *   /LightRead/download/ios              iOS: TestFlight 公开链接
 *   /LightRead/download/ipa              最新的自签用 IPA，不改变 iPhone 默认的 TestFlight 入口
 *   /LightRead/download/latest.json      各平台最新版本与直链 (给脚本和 AI)
 *   /LightRead/download/file/<tag>/<文件名>  指定版本的安装包, 应用「关于」页的国内线路用
 *
 * 线路: 大陆访问 (或加 ?mirror=cn) 先用 CNB。跳转前真的向 CNB 要这个文件的第一个字节, 额度用完、限流、
 * 还没同步都会要不到, 这时退到 GitCode 上已校验的最新版, 再退到 GitHub。?mirror=gitcode / ?mirror=github 指定线路。
 *
 * 版本挑选与应用「关于」页同一套规则 (src/services/aboutLinks.ts): 桌面只认 vX.Y.Z, App 取最新带 APK 的 Release,
 * 草稿 / 预发布不算, GitCode 只认带 SHA256SUMS 的版本。Release 列表在每个边缘节点缓存 5 分钟。
 */
import { IOS_TESTFLIGHT_URL, detectPlatform, downloadArch, preferredPackage, iosDownload, parsePlatformReleases, type PackageKind, type PlatformDownload, type PlatformId, type ReleaseListSource } from '../../src/services/aboutLinks.ts'
import { CNB_RELEASES_URL, cnbDownloadUrl } from '../../src/services/mirrorSources.ts'

const SITE = 'https://code.jiangshu.ai/LightRead/'
const LISTS: Record<ReleaseListSource, string> = {
  github: 'https://api.github.com/repos/yzfly/LightRead/releases?per_page=30',
  gitcode: 'https://api.gitcode.com/api/v5/repos/langgpt/LightRead/releases?per_page=30&direction=desc',
}
type Route = ReleaseListSource | 'cn'
const RELEASE_PAGES: Record<Route, Record<'desktop' | 'app', string>> = {
  cn: { desktop: CNB_RELEASES_URL, app: CNB_RELEASES_URL },
  github: {
    desktop: 'https://github.com/yzfly/LightRead/releases/latest',
    app: 'https://github.com/yzfly/LightRead/releases?q=app-v&expanded=true',
  },
  gitcode: {
    desktop: 'https://gitcode.com/langgpt/LightRead/releases',
    app: 'https://gitcode.com/langgpt/LightRead/releases',
  },
}
const LIST_TTL = 300

/** 固定链接名 → 平台 + 安装包种类 */
const TARGETS: Record<string, { platform: PlatformId; kind: PackageKind }> = {
  windows: { platform: 'windows', kind: 'installer' },
  'windows-arm64': { platform: 'windows', kind: 'windowsArm64' },
  mac: { platform: 'mac', kind: 'appleSilicon' },
  'mac-arm64': { platform: 'mac', kind: 'appleSilicon' },
  'mac-intel': { platform: 'mac', kind: 'intel' },
  linux: { platform: 'linux', kind: 'appimage' },
  'linux-appimage': { platform: 'linux', kind: 'appimage' },
  'linux-deb': { platform: 'linux', kind: 'deb' },
  'linux-rpm': { platform: 'linux', kind: 'rpm' },
  'linux-arm64': { platform: 'linux', kind: 'appimageArm64' },
  'linux-arm64-deb': { platform: 'linux', kind: 'debArm64' },
  'linux-arm64-rpm': { platform: 'linux', kind: 'rpmArm64' },
  android: { platform: 'android', kind: 'apk' },
  ios: { platform: 'ios', kind: 'testflight' },
}

/**
 * GitHub API 对 Cloudflare 出口 IP 常被限流 (未认证 60 次/时), 限流时改读不限流的 releases.atom:
 * 只给已公开的 Release, 按发布时间倒序; 取最新的桌面 tag 与 App tag, 安装包名按发版脚本的固定格式拼出
 * (src-tauri bundle 与 scripts/build-android.mjs), 拼成与 API 同形的列表交给同一套挑选规则。
 */
async function githubFeedList(): Promise<unknown[]> {
  const res = await fetch('https://github.com/yzfly/LightRead/releases.atom', {
    headers: { 'user-agent': 'lightread-download-worker' },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`github feed ${res.status}`)
  const xml = await res.text()
  const tags = [...xml.matchAll(/\/releases\/tag\/([^"<\s]+)/g)].map(m => decodeURIComponent(m[1]))
  const base = 'https://github.com/yzfly/LightRead/releases/download/'
  const asset = (tag: string, name: string) => ({ name, browser_download_url: `${base}${tag}/${name}`, size: 0 })
  // 订阅里也有只推了 tag、Release 还是草稿的版本 (发版途中要等几十分钟): 安装包真的能下才采用,
  // 否则固定链接会指向 404 (2026-11-15 推 v2.10.4 tag 后即出现)。每条线最多看 3 个 tag。
  const published = async (tag: string, name: string) => {
    try {
      const r = await fetch(`${base}${tag}/${name}`, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000) })
      return r.status >= 200 && r.status < 400
    } catch {
      return false
    }
  }
  const pick = async (re: RegExp, file: (tag: string) => string) => {
    for (const tag of tags.filter(t => re.test(t)).slice(0, 3)) if (await published(tag, file(tag))) return tag
    return undefined
  }
  // The ten Atom entries can all be desktop and iOS tags. Paired desktop tags
  // suggest APK versions, but only public artifacts establish a release.
  const android = async () => {
    const apk = (tag: string) => `LightRead_${tag}_android_arm64.apk`
    const explicit = await pick(/^app-v\d+\.\d+\.\d+$/, apk)
    if (explicit) return explicit
    const candidates = new Set(tags.filter(t => /^v\d+\.\d+\.\d+$/.test(t)).map(t => `app-${t}`))
    for (const tag of [...candidates].slice(0, 3)) {
      if (!tags.includes(tag) && await published(tag, apk(tag)) && await published(tag, 'SHA256SUMS')) return tag
    }
    return undefined
  }
  const [desktop, app, ios] = await Promise.all([
    pick(/^v\d+\.\d+\.\d+$/, t => `LightRead_${t.slice(1)}_x64-setup.exe`),
    android(),
    pick(/^ios-v\d+\.\d+\.\d+$/, t => ipaName(t)),
  ])
  const out: unknown[] = []
  if (desktop) {
    const v = desktop.slice(1)
    const names = [`LightRead_${v}_x64-setup.exe`, `LightRead_${v}_aarch64.dmg`, `LightRead_${v}_x64.dmg`, `LightRead_${v}_amd64.AppImage`, `LightRead_${v}_amd64.deb`, `LightRead-${v}-1.x86_64.rpm`]
    const optional = [`LightRead_${v}_arm64-installer.exe`, `LightRead_${v}_aarch64.appimage`, `LightRead_${v}_arm64.deb`, `LightRead-${v}-aarch64.rpm`]
    const available = await Promise.all(optional.map(name => published(desktop, name)))
    names.push(...optional.filter((_, i) => available[i]))
    out.push({ tag_name: desktop, assets: names.map(name => asset(desktop, name)) })
  }
  if (app) out.push({ tag_name: app, assets: [asset(app, `LightRead_${app}_android_arm64.apk`)] })
  if (ios && await published(ios, 'SHA256SUMS')) {
    out.push({ tag_name: ios, assets: [asset(ios, ipaName(ios)), asset(ios, 'SHA256SUMS')] })
  }
  return out
}

interface Release {
  tag_name?: string
  draft?: boolean
  prerelease?: boolean
  release_status?: string
  assets?: { name: string; type?: string; state?: string }[]
}

async function loadReleases(source: ReleaseListSource, ctx: ExecutionContext): Promise<Release[]> {
  const cache = (caches as unknown as { default: Cache }).default
  const key = new Request(`https://lightread-download.cache/v3/${source}`)
  const hit = await cache.match(key)
  if (hit) return hit.json()
  const res = await fetch(LISTS[source], {
    headers: { accept: source === 'github' ? 'application/vnd.github+json' : 'application/json', 'user-agent': 'lightread-download-worker' },
    signal: AbortSignal.timeout(8000),
  })
  let body: string
  if (res.ok) body = await res.text()
  else if (source === 'github') body = JSON.stringify(await githubFeedList())
  else throw new Error(`${source} ${res.status}`)
  const items = JSON.parse(body)
  if (!Array.isArray(items)) return []
  if (items.length) {
    ctx.waitUntil(cache.put(key, new Response(body, { headers: { 'content-type': 'application/json', 'cache-control': `max-age=${LIST_TTL}` } })))
  }
  return items
}

/** 首选来源还缺目标安装包时，从另一来源获取。 */
async function loadAny<T>(prefer: ReleaseListSource, ctx: ExecutionContext, select: (items: PlatformDownload[]) => T | undefined) {
  for (const source of prefer === 'gitcode' ? ['gitcode', 'github'] as const : ['github', 'gitcode'] as const) {
    try {
      const items = parsePlatformReleases(await loadReleases(source, ctx), source)
      const value = items.length ? select(items) : undefined
      if (value !== undefined) return { source, value }
    } catch { /* 换下一个来源 */ }
  }
  return null
}

const GITHUB_DOWNLOAD = 'https://github.com/yzfly/LightRead/releases/download/'
const GITCODE_DOWNLOAD = 'https://gitcode.com/langgpt/LightRead/releases/download/'
const PROBE_TTL = 60

/**
 * 能不能真的下载: 跟着跳转取第一个字节 (只看 HEAD 不够, CNB 的 HEAD 不经过实际存储)。
 * 不带 Origin (CNB 见到就回 403)。结果按文件缓存 1 分钟: 额度用完后最多 1 分钟就会换线路, 恢复后也一样。
 */
async function downloadable(url: string, ctx: ExecutionContext): Promise<boolean> {
  const cache = (caches as unknown as { default: Cache }).default
  const key = new Request(`https://lightread-download.cache/probe/${encodeURIComponent(url)}`)
  const hit = await cache.match(key)
  if (hit) return (await hit.text()) === '1'
  let ok = false
  try {
    const res = await fetch(url, {
      headers: { range: 'bytes=0-0', 'user-agent': 'lightread-download-worker' },
      signal: AbortSignal.timeout(4000),
    })
    // 登录页、提示页也可能是 200: 安装包不会是 HTML
    ok = (res.status === 200 || res.status === 206) && !/text\/html/i.test(res.headers.get('content-type') ?? '')
    await res.body?.cancel()
  } catch { /* 连不上当作不可用 */ }
  ctx.waitUntil(cache.put(key, new Response(ok ? '1' : '0', { headers: { 'cache-control': `max-age=${PROBE_TTL}` } })))
  return ok
}

/** CNB 上这个文件可用时的地址; SHA256SUMS 最后上传, 有它才说明整版已同步并校验 */
async function fromCnb(tag: string, name: string, ctx: ExecutionContext): Promise<string | null> {
  const [file, sums] = await Promise.all([downloadable(cnbDownloadUrl(tag, name), ctx), downloadable(cnbDownloadUrl(tag, 'SHA256SUMS'), ctx)])
  return file && sums ? cnbDownloadUrl(tag, name) : null
}

/** /download/file/<tag>/<name>: 只认本项目的版本号与文件名, 不能当成任意跳转 */
async function fileRedirect(tag: string, name: string, route: Route, ctx: ExecutionContext): Promise<Response> {
  if (!/^(?:app-)?v\d+\.\d+\.\d+$/.test(tag) || !/^(?:LightRead[-_][\w.-]+|SHA256SUMS)$/.test(name)) return new Response('not found', { status: 404 })
  const file = `${encodeURIComponent(tag)}/${encodeURIComponent(name)}`
  if (route === 'cn') {
    const cnb = await fromCnb(tag, name, ctx)
    if (cnb) return redirect(cnb)
  }
  if (route !== 'github' && await downloadable(GITCODE_DOWNLOAD + file, ctx)) return redirect(GITCODE_DOWNLOAD + file)
  return redirect(GITHUB_DOWNLOAD + file)
}

// 自签安装包独立发版。只认同一版本的指定文件名和校验清单，绝不把 App Store 包当成自签包。
function ipaName(tag: string) {
  return `LightRead_${tag.slice(5)}_ios_resign.ipa`
}

async function latestIpa(route: Route, ctx: ExecutionContext) {
  for (const source of ['github', 'gitcode'] as const) {
    let releases: Release[]
    try { releases = await loadReleases(source, ctx) } catch { continue }
    const tags: string[] = []
    for (const r of releases) {
      const tag = r?.tag_name
      if (!tag || !/^ios-v\d+\.\d+\.\d+$/.test(tag) || r.draft || r.prerelease || r.release_status === 'pre') continue
      if (!Array.isArray(r.assets)) continue
      const files = new Set(r.assets.filter(a => a?.type !== 'source' && (!a?.state || a.state === 'uploaded')).map(a => a?.name))
      if (files.has(ipaName(tag)) && files.has('SHA256SUMS')) tags.push(tag)
    }
    const tag = tags.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0]
    if (!tag) continue
    const name = ipaName(tag)
    if (route === 'cn') {
      const cnb = await fromCnb(tag, name, ctx)
      if (cnb) return redirect(cnb)
    }
    const path = `${tag}/${name}`
    if (route !== 'github' && await downloadable(GITCODE_DOWNLOAD + path, ctx)
        && await downloadable(GITCODE_DOWNLOAD + tag + '/SHA256SUMS', ctx)) return redirect(GITCODE_DOWNLOAD + path)
    return redirect(GITHUB_DOWNLOAD + path)
  }
  return redirect(route === 'cn' ? CNB_RELEASES_URL : 'https://github.com/yzfly/LightRead/releases?q=ios-v&expanded=true')
}

function redirect(url: string, status = 302) {
  return new Response(null, { status, headers: { location: url, 'cache-control': 'no-store', 'access-control-allow-origin': '*' } })
}

async function latestJson(prefer: ReleaseListSource, ctx: ExecutionContext) {
  const got = await loadAny(prefer, ctx, items => items)
  const fixed = Object.fromEntries(Object.keys(TARGETS).filter(k => !['mac-arm64', 'linux-appimage'].includes(k)).map(k => [k, `${SITE}download/${k}`]))
  const body = {
    name: 'LightRead 轻阅',
    homepage: SITE,
    source: got?.source ?? null,
    fixedLinks: { ...fixed, ipa: `${SITE}download/ipa` },
    note: 'fixedLinks always redirect (HTTP 302) to the newest build; visitors in mainland China are sent to the CNB mirror automatically, append ?mirror=cn (CNB, falling back to GitCode, then GitHub), ?mirror=gitcode or ?mirror=github to choose. Desktop uses tags vX.Y.Z, the Android app uses app-vX.Y.Z, iOS defaults to TestFlight. The separate ipa link downloads an unsigned iOS build that requires signing before installation.',
    // 保留原客户端的 TestFlight 通道。自签用 IPA 只从 fixedLinks.ipa 获取。
    platforms: [...(got?.value ?? []), { platform: 'ios', channel: 'testflight', packages: iosDownload().packages }],
  }
  return new Response(JSON.stringify(body, null, 2), {
    status: got ? 200 : 503,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' },
  })
}

export default {
  async fetch(request: Request, _env: unknown, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const asked = (url.searchParams.get('mirror') ?? '').toLowerCase()
    const inChina = (request as { cf?: { country?: string } }).cf?.country === 'CN'
    const route: Route = asked === 'gitcode' || asked === 'github' ? asked
      : /^(cn|cnb)$/.test(asked) || inChina ? 'cn' : 'github'
    const path = url.pathname.replace(/^\/LightRead\/download/, '').replace(/^\/+|\/+$/g, '')
    const rest = path.toLowerCase()
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method not allowed', { status: 405 })

    // 版本清单按参数选来源, 不看访问地区: 应用拿它核对 GitHub 上的最新版本
    if (rest === 'ipa') return latestIpa(route, ctx)
    if (rest === 'latest.json') return latestJson(/^(gitcode|cn|cnb)$/.test(asked) ? 'gitcode' : 'github', ctx)
    if (rest.startsWith('file/')) {
      try {
        const [, tag = '', name = '', ...more] = path.split('/').map(decodeURIComponent)
        return more.length ? new Response('not found', { status: 404 }) : await fileRedirect(tag, name, route, ctx)
      } catch {
        return new Response('not found', { status: 404 })
      }
    }

    const manual = `${SITE}${asked && route !== 'github' ? `?mirror=${route}` : ''}#download`
    let target = TARGETS[rest]
    if (!rest) {
      const ua = request.headers.get('user-agent') ?? ''
      const platform = detectPlatform(ua)
      const hint = (header: string, param: string) =>
        (request.headers.get(header) ?? url.searchParams.get(param) ?? '').replace(/^"|"$/g, '').toLowerCase()
      const arch = downloadArch(ua, hint('sec-ch-ua-arch', 'arch'), hint('sec-ch-ua-bitness', 'bits'))
      const kind = preferredPackage(platform, arch)
      if (!platform || !kind) {
        const response = redirect(manual)
        const hints = 'Sec-CH-UA-Arch, Sec-CH-UA-Bitness'
        response.headers.set('Accept-CH', hints)
        response.headers.set('Critical-CH', hints)
        return response
      }
      target = { platform, kind }
    }
    if (!target) return redirect(manual)

    if (target.platform === 'ios') return redirect(IOS_TESTFLIGHT_URL)
    const line = target.platform === 'android' ? 'app' : 'desktop'
    const select = (items: PlatformDownload[]) => {
      const found = items.find(d => d.platform === target.platform)
      const pkg = found?.packages.find(p => p.kind === target.kind)
      return pkg && { url: pkg.url }
    }
    if (route === 'cn') {
      const newest = (await loadAny('github', ctx, select))?.value
      const [tag, name] = newest?.url.split('/').slice(-2).map(decodeURIComponent) ?? []
      const cnb = tag && name ? await fromCnb(tag, name, ctx) : null
      if (cnb) return redirect(cnb)
    }
    const got = await loadAny(route === 'github' ? 'github' : 'gitcode', ctx, select)
    return redirect(got?.value.url ?? (rest ? RELEASE_PAGES[route][line] : manual))
  },
}
