import { computed, ref, shallowRef } from 'vue'
import { t } from '../i18n'
import { useDownloadArch } from './useDownloadArch.ts'
import { toast } from '../services/toast'
import {
  canInAppInstall, checkUpdate, clearPendingInstall, compareVersions, copyLink,
  downloadErrorMessage, downloadInstaller, installPermissionGranted, installWithPrompt,
  openDownload, parseReleaseDownloadUrl, pickDownloads, watchPendingInstall, watchUpdateAvailability,
  type DownloadOption, type UpdateInfo,
} from '../services/updater'

// One release and one installer per client, shared by the sidebar and About.
const updateInfo = shallowRef<UpdateInfo | null>(null)
let cpu: ReturnType<typeof useDownloadArch> | undefined
const downloads = computed(() => {
  if (!updateInfo.value) return []
  cpu ??= useDownloadArch()
  return pickDownloads(updateInfo.value.assets, navigator.userAgent, cpu.value)
})
const recommended = computed(() => downloads.value.find(d => d.recommended))
const checking = ref(false)
const checkError = ref('')
const installing = ref('')
const updateProgress = ref<number | null>(null)
const installer = shallowRef<{ path: string; kind: string; name: string } | null>(null)
const installedPath = computed(() => installer.value?.path ?? '')
const needsInstallPermission = ref(false)

function forgetInstaller() {
  installer.value = null
  needsInstallPermission.value = false
  clearPendingInstall()
}

function accept(info: UpdateInfo) {
  if (updateInfo.value && compareVersions(info.version, updateInfo.value.version) < 0) return false
  if (installer.value && (info.version !== updateInfo.value?.version ||
    !info.assets.some(a => a.name === installer.value?.name))) forgetInstaller()
  updateInfo.value = info
  checkError.value = ''
  return true
}

export function startUpdateChecks() {
  const stop = watchUpdateAvailability(accept)
  const stopPending = watchPendingInstall()
  const permission = () => {
    if (needsInstallPermission.value && document.visibilityState !== 'hidden') {
      needsInstallPermission.value = !installPermissionGranted()
    }
  }
  document.addEventListener('visibilitychange', permission)
  return () => {
    stop()
    stopPending()
    document.removeEventListener('visibilitychange', permission)
  }
}

async function refresh(forInstall: boolean) {
  checking.value = true
  checkError.value = ''
  try {
    const info = await checkUpdate(true, forInstall)
    if (!accept(info)) throw new Error()
    return info
  } catch {
    checkError.value = t('update.checkFailed')
    return null
  } finally {
    checking.value = false
  }
}

// Keep only the package kind across checks and retries. Never carry an old URL
// into the download, even when the reader clicks an old toast.
async function runUpdate(kind?: string, copy = false) {
  if (installing.value || checking.value) return
  const retry = { label: t('update.retry'), run: () => { void runUpdate(kind, copy) } }
  installing.value = t('update.checking')
  updateProgress.value = null
  try {
    const info = await refresh(true)
    if (!info) return toast(checkError.value, 'error', 10_000, retry)
    if (!info.hasUpdate) return toast(t('update.latest'), 'info')
    const option = kind ? downloads.value.find(d => d.kind === kind) : recommended.value
    if (!option) {
      await openDownload(info.pageUrl)
      // 认不出处理器架构的浏览器: 发布页列出全部安装包, 由读者自己选
      return cpu?.value ? toast(t('update.platformPending'), 'info') : undefined
    }
    const asset = parseReleaseDownloadUrl(option.url)
    if (!asset || asset.tag.replace(/^(?:app-)?v/, '') !== info.version) {
      return toast(t('update.checkFailed'), 'error', 10_000, retry)
    }
    if (copy) {
      const ok = await copyLink(option.url)
      return toast(ok ? t('update.linkCopied') : t('common.copyFailed'), ok ? 'success' : 'error')
    }
    if (!canInAppInstall()) {
      await openDownload(option.url)
      return toast(t('update.browserDownloadStarted'), 'success')
    }
    if (!installer.value || installer.value.name !== asset.name) {
      forgetInstaller()
      installing.value = t('common.connecting')
      const path = await downloadInstaller(option.url, asset.name, p => {
        updateProgress.value = p.fraction
        installing.value = p.fraction != null
          ? t('update.downloadingPct', { pct: (p.fraction * 100).toFixed(0), received: p.receivedMB, total: p.totalMB })
          : t('update.downloadingMB', { received: p.receivedMB })
      })
      // A foreground refresh may have announced a newer version during transfer.
      if (updateInfo.value?.version !== info.version || !updateInfo.value.assets.some(a => a.name === asset.name)) {
        return toast(t('update.newVersion'), 'info', 10_000, retry)
      }
      installer.value = { path, kind: option.kind, name: asset.name }
    }
    try {
      await installWithPrompt(installer.value.path)
      needsInstallPermission.value = !installPermissionGranted()
    } catch {
      forgetInstaller()
      toast(t('update.openFailed'), 'error', 10_000, retry)
    }
  } catch (e) {
    toast(downloadErrorMessage(e), 'error', 10_000, retry)
  } finally {
    installing.value = ''
    updateProgress.value = null
  }
}

export function useAppUpdate() {
  const checkedManually = ref(false)
  async function doCheckUpdate() {
    if (checking.value || installing.value) return
    checkedManually.value = true
    await refresh(false)
  }
  return {
    updateInfo, downloads, checking, checkError, checkedManually, doCheckUpdate,
    installing, installedPath, needsInstallPermission, updateProgress,
    downloadOption: (d: DownloadOption) => runUpdate(d.kind),
    doCopyLink: (d: DownloadOption) => runUpdate(d.kind, true),
    installDownloaded: () => runUpdate(installer.value?.kind),
    handleSidebarUpdate: () => runUpdate(),
    downloadedInstaller: computed(() => installer.value?.kind === recommended.value?.kind && installedPath.value),
    sidebarDownload: recommended,
    updateBusy: computed(() => !!installing.value || checking.value),
  }
}
