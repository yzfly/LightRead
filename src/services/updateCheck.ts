import type { UpdateInfo } from './updater'

export const UPDATE_CACHE_TTL = 6 * 60 * 60 * 1000
const FOREGROUND_INTERVAL = 60_000
const MANIFEST = 'https://code.jiangshu.ai/LightRead/download/latest.json'

interface Channel {
  key: string
  mobile: boolean
  current: string
  enabled: () => boolean
  compare: (a: string, b: string) => number
  complete: (info: UpdateInfo) => boolean
  github: (timeout: number) => Promise<UpdateInfo>
  mirror: (timeout: number) => Promise<UpdateInfo>
  manifest: (url: string, accept: string, timeout: number) => Promise<unknown>
  timeouts: Record<'primary' | 'mirror' | 'patient', { connect: number }>
  remember: (source: 'github' | 'gitcode') => void
  failed: () => Error
}

// The official feed is a version cross-check only. Always resolve the actual asset
// and its checksum from the same release, never from an arbitrary manifest URL.
function publishedVersion(data: unknown, mobile: boolean): string | undefined {
  const feed = data as { source?: string; platforms?: Array<{ platform: string; version: string }> }
  if (feed?.source !== 'github' || !Array.isArray(feed.platforms)) return
  const platforms = mobile ? ['android'] : ['windows', 'mac', 'linux']
  return feed.platforms.find(p => platforms.includes(p?.platform) && /^\d+\.\d+\.\d+$/.test(p.version))?.version
}

export function createUpdateCheck(channel: Channel) {
  const { key, compare, timeouts } = channel

  function cached(): UpdateInfo | undefined {
    try {
      const { info, at } = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (!/^\d+\.\d+\.\d+$/.test(info.version) || !Array.isArray(info.assets)) return
      const ttl = channel.complete(info) ? UPDATE_CACHE_TTL : FOREGROUND_INTERVAL
      if (at > Date.now() - ttl && at <= Date.now()) {
        return { ...info, hasUpdate: compare(info.version, channel.current) > 0 }
      }
    } catch { /* Storage may be unavailable or contain an older format. */ }
  }

  async function checkUpdate(force = false, forInstall = false): Promise<UpdateInfo> {
    const previous = cached()
    if (!force && !forInstall && previous) return previous
    let floor = previous?.version
    const behind = (info: UpdateInfo) => floor && compare(info.version, floor) < 0
    let info: UpdateInfo
    try {
      info = await channel.github(timeouts.primary.connect)
    } catch (primaryError) {
      try {
        info = await channel.mirror(timeouts.mirror.connect)
        const manifest = await channel.manifest(MANIFEST, 'application/json', timeouts.primary.connect)
          .catch(() => null)
        const published = publishedVersion(manifest, channel.mobile)
        if (published && (!floor || compare(published, floor) > 0)) floor = published
        // An isolated mirror can suggest an update, but cannot confirm what to install.
        if (behind(info) || (forInstall && !published)) throw channel.failed()
      } catch {
        try {
          info = await channel.github(timeouts.patient.connect)
        } catch { throw primaryError }
      }
    }
    // Another window or a manual check may have finished while this request was pending.
    const newer = cached()
    if (behind(info) || (newer && compare(info.version, newer.version) < 0)) throw channel.failed()
    channel.remember(info.source ?? 'github')
    try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), info })) } catch { /* best effort */ }
    return info
  }

  function watchUpdateAvailability(onUpdate: (info: UpdateInfo) => void): () => void {
    if (!channel.enabled()) return () => {}
    let stopped = false
    let checking = false
    let lastAttempt = -Infinity
    async function refresh() {
      if (stopped || checking || document.visibilityState === 'hidden'
        || Date.now() - lastAttempt < FOREGROUND_INTERVAL) return
      checking = true
      lastAttempt = Date.now()
      try {
        const info = await checkUpdate(true)
        if (!stopped) onUpdate(info)
      } catch { /* Keep the last hint; clicking it always rechecks. */ }
      finally { checking = false }
    }
    const hint = cached()
    if (hint) onUpdate(hint)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    void refresh()
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }

  return { checkUpdate, watchUpdateAvailability }
}

// A permission prompt can outlive the version the reader originally selected.
export const PENDING_KEY = 'lightread-update-pending-install'
export function clearPendingInstall() {
  try { localStorage.removeItem(PENDING_KEY) } catch { /* ignore */ }
}

export function pendingInstaller(
  allowed: () => boolean,
  check: () => Promise<UpdateInfo>,
  install: (path: string) => boolean,
) {
  let checking = false
  return async function resumePendingInstall(): Promise<boolean> {
    if (checking || !allowed()) return false
    checking = true
    try {
      const raw = localStorage.getItem(PENDING_KEY)
      if (!raw) return false
      const { path, at } = JSON.parse(raw)
      if (!path || !(at > Date.now() - 30 * 60_000)) {
        clearPendingInstall()
        return false
      }
      const info = await check()
      if (localStorage.getItem(PENDING_KEY) !== raw || document.visibilityState === 'hidden') return false
      clearPendingInstall()
      return info.hasUpdate && info.assets.some(a => a.name === path.split(/[\\/]/).pop() && a.name.endsWith('.apk'))
        && install(path)
    } catch { return false }
    finally { checking = false }
  }
}
