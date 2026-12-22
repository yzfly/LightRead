import { t } from '../i18n'
import { fetchRemote, type RequestAuth } from './net'
import { FOLDER_MAX_DEPTH, FOLDER_MAX_FILES, type FolderScan } from './folderSource'
import { IGNORED_DIRS } from './folderPick'

export interface DavItem {
  name: string
  folder: boolean
  size: number
}

const properties = '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>'

// 仅接受当前目录的直接子项。下载地址始终由已配置的根目录和逐段编码的名字构造，
// 绝不把认证头发往 XML 内提供的任意地址。
function childName(href: string, directory: URL): string | undefined {
  try {
    if (!href || /[\\?#]/.test(href)) return
    const url = new URL(href, directory)
    if (url.origin !== directory.origin || url.username || url.password) return
    const parent = directory.pathname.split('/').slice(0, -1)
    const segments = url.pathname.replace(/\/$/, '').split('/')
    if (segments.length !== parent.length + 1 || parent.some((s, i) => decodeURIComponent(s) !== decodeURIComponent(segments[i]))) return
    const name = decodeURIComponent(segments.at(-1)!)
    if (!name || name.startsWith('.') || /[\/\\\x00-\x1f]|%(?:2f|5c|2e|25)/i.test(name)) return
    return name
  } catch { return }
}

export function webdavBooks(address: string, auth: RequestAuth) {
  const root = new URL(address.trim().replace(/\/*$/, '/'))
  if (!/^https?:$/.test(root.protocol) || root.username || root.password || root.search || root.hash) {
    throw new Error(t('webdav.err.badAddress'))
  }
  const location = (path: string[]) => new URL(path.map(encodeURIComponent).join('/'), root)

  async function list(path: string[], signal: AbortSignal): Promise<DavItem[]> {
    const dir = location([...path, ''])
    const res = await fetchRemote(dir.href, auth, {
      method: 'PROPFIND', headers: { depth: '1', 'content-type': 'application/xml; charset=utf-8' }, body: properties, signal,
    })
    const doc = new DOMParser().parseFromString(await res.text(), 'application/xml')
    if (doc.documentElement.localName !== 'multistatus') throw new Error(t('bulk.badDav'))
    const items = new Map<string, DavItem>()
    for (const row of doc.getElementsByTagNameNS('*', 'response')) {
      const name = childName(row.getElementsByTagNameNS('*', 'href')[0]?.textContent?.trim() ?? '', dir)
      if (!name || items.has(name)) continue
      const folder = !!row.getElementsByTagNameNS('*', 'collection').length
      if (folder && IGNORED_DIRS.has(name.toLowerCase())) continue
      const size = row.getElementsByTagNameNS('*', 'getcontentlength')[0]?.textContent
      items.set(name, { name, folder, size: size ? Number(size) : 1 })
      if (items.size > FOLDER_MAX_FILES) throw new Error(t('bulk.tooMany', { n: FOLDER_MAX_FILES }))
    }
    return [...items.values()].sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, undefined, { numeric: true }))
  }

  // 预览时只请求目录。确认后，导入队列逐本 GET。
  async function scan(path: string[], selected: DavItem[], signal: AbortSignal): Promise<FolderScan> {
    const result: FolderScan = { name: path.at(-1) || 'WebDAV', entries: [], truncated: false }
    let visited = 0
    async function walk(parts: string[], items: DavItem[]) {
      for (const item of items) {
        if (signal.aborted || result.truncated) return
        if (++visited > FOLDER_MAX_FILES) { result.truncated = true; return }
        const next = [...parts, item.name]
        const full = [...path, ...next]
        if (item.folder) {
          if (parts.length >= FOLDER_MAX_DEPTH) { result.depthLimited = true; continue }
          await walk(next, await list(full, signal))
        } else {
          result.entries.push({
            name: item.name, size: item.size, path: next.join('/'),
            async load() {
              const res = await fetchRemote(location(full).href, auth)
              const blob = await res.blob()
              if (!blob.size || (item.size > 1 && item.size !== blob.size)
                || (/text\/html/i.test(blob.type) && !/\.html?$/i.test(item.name))) throw new Error(t('bulk.badDownload'))
              return new File([blob], item.name)
            },
          })
        }
      }
    }
    await walk([], selected)
    return result
  }

  return { list, scan }
}
