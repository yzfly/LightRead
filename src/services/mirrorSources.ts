/**
 * 国内下载源 (docs/cnb-mirror.md): 国内优先 CNB, CNB 额度用完、限流或缺文件时退到 GitCode, 最后 GitHub。
 * 桌面与 App 的更新器共用; 官网固定链接 (download-worker) 用同一个地址格式。
 *
 * CNB 的附件地址拒绝任何带 Origin 头的请求 (403, 2026-12-26 实测), 网页脚本读不到,
 * 浏览器直接打开和原生请求 (不带 Origin) 正常。所以网页里不直接探测 CNB, 交给 download-worker 判断。
 */
export const CNB_RELEASES_URL = 'https://cnb.cool/langgpt/LightRead/-/releases'
export const CNB_DOWNLOAD_BASE = `${CNB_RELEASES_URL}/download/`
const SMART_FILE_BASE = 'https://code.jiangshu.ai/LightRead/download/file/'

const path = (tag: string, name: string) => `${encodeURIComponent(tag)}/${encodeURIComponent(name)}`

export const cnbDownloadUrl = (tag: string, name: string) => CNB_DOWNLOAD_BASE + path(tag, name)
/** 浏览器里打开的国内链接: 服务端先试 CNB, 不行再跳 GitCode / GitHub */
export const smartDownloadUrl = (tag: string, name: string) => `${SMART_FILE_BASE}${path(tag, name)}?mirror=cn`

export const isCnbUrl = (url: string) => /^https:\/\/(?:[a-z0-9-]+\.)*cnb\.cool\//i.test(url)

/** 按系统时区判断是否在大陆 (与官网下载区同一规则): 只决定先试哪个源, 判断错了也能下载 */
export function inMainlandChina(): boolean {
  try {
    return /^Asia\/(Shanghai|Chongqing|Urumqi|Harbin)$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone)
  } catch {
    return false
  }
}
