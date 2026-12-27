import { textLang } from '../../i18n/locale.ts'
import { reactive } from 'vue'
import { unzip } from 'fflate'
import { t } from '../../i18n'
import catalog from '../data/font-catalog.json'
import { fetchRemote } from '../../services/net'
import type { useSettings } from '../../stores/settings'
import { fontAvailable, saveFontResource, type CustomFont } from './fonts'
import { toast } from '../../services/toast'
import { fontResourceFile, installedResource, markFontNoticeHandled, READER_FONT_PRESETS, resolveReaderFont, takeFontNotice, type FontChoice } from './fontPresetsCore'
import { abortWhileReading, createSingleFlight, fontSources, fromFirstSource } from './fontDownloadCore'

export const FONT_RESOURCES = catalog
export type FontResource = typeof catalog[number]
async function digest(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('')
}
/** 从一个地址下载字体包, 核对大小与 SHA-256 */
async function fetchArchive(font: FontResource, url: string, signal: AbortSignal, progress: (fraction: number) => void): Promise<Uint8Array> {
  const network = abortWhileReading(signal)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    const response = await fetchRemote(url, undefined, { signal: network.signal })
    const reader = response.body?.getReader()
    if (!reader) throw new Error(t('fontCatalog.invalidPackage'))
    try {
      while (true) {
        signal.throwIfAborted()
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > font.bytes) throw new Error(t('fontCatalog.invalidPackage'))
        chunks.push(value); progress(size / font.bytes * 0.9)
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
  } finally { network.release() }
  if (size !== font.bytes) throw new Error(t('fontCatalog.invalidPackage'))
  const archive = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { archive.set(chunk, offset); offset += chunk.byteLength }
  if (await digest(archive) !== font.sha256) throw new Error(t('fontCatalog.invalidPackage'))
  return archive
}
async function downloadFontResource(font: FontResource, signal: AbortSignal, progress: (fraction: number) => void): Promise<CustomFont> {
  // 主地址 (GitCode) 不通、或内容不对时换我们自己 R2 上的同一份
  const archive = await fromFirstSource(fontSources(font), signal, url => fetchArchive(font, url, signal, progress))
  signal.throwIfAborted()
  const entries = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(archive, { filter: entry => entry.name === font.fontFile || entry.name === 'LICENSE.txt' }, (error, files) => error ? reject(error) : resolve(files))
  })
  const bytes = entries[font.fontFile], license = entries['LICENSE.txt']
  if (!bytes || bytes.length !== font.fontBytes || !license || await digest(bytes) !== font.fontSha256) throw new Error(t('fontCatalog.invalidPackage'))
  const face = new FontFace(font.name, bytes.slice().buffer)
  await face.load()
  signal.throwIfAborted()
  const installed = await saveFontResource(font.name, fontResourceFile(font), bytes, license)
  progress(1)
  return installed
}

/** 正在安装的字体 id → 进度 (0–1): 「更多字体」据此显示在别处开始的下载 */
export const fontInstallProgress = reactive<Record<string, number>>({})
const joinInstall = createSingleFlight<CustomFont>((id, fraction) => {
  if (fraction === undefined) delete fontInstallProgress[id]
  else fontInstallProgress[id] = fraction
})

/**
 * 下载 (已下载且文件还在就直接用) 并加进字体列表; 「更多字体」、排版预设和金句卡片都走这里。
 * 同一款字体同时只装一次 (分块写文件, 两次交错会写坏): 后来的调用等前一个; 取消只取消自己的等待,
 * 等着的都取消了才停下下载 (fontDownloadCore.ts 的 createSingleFlight)。
 */
export function installFontResource(settings: ReturnType<typeof useSettings>, font: FontResource, signal: AbortSignal, progress: (fraction: number) => void): Promise<CustomFont> {
  return joinInstall(font.id, signal, progress, async (shared, report) => {
    const existing = installedResource(font, settings.customFonts)
    if (existing && await fontAvailable(existing).catch(() => false)) return existing
    const installed = await downloadFontResource(font, shared, report)
    if (!settings.customFonts.some(item => item.file === installed.file)) settings.customFonts.push(installed)
    return installed
  })
}

/** 阅读设置里的字体值现在怎么显示 (custom:名字 / 宋体楷体预设 / 系统字体栈) */
export const readerFontChoice = (value: string, installed: CustomFont[]): FontChoice<CustomFont, FontResource> => resolveReaderFont(value, FONT_RESOURCES, installed)

/** 正文选着的宋体 / 楷体还没下载时: 要下载的字体资源、预设名 (宋体) 与字体名 (思源宋体); 其余情况 null */
export function missingReaderFont(settings: ReturnType<typeof useSettings>, value: string) {
  const choice = readerFontChoice(value, settings.customFonts)
  if (choice.kind !== 'missing') return null
  const preset = READER_FONT_PRESETS.find(item => item.value === value)
  return { resource: choice.resource, label: preset ? t(preset.labelKey) : '', name: textLang(settings.language) === 'en' ? choice.resource.nameEn : choice.resource.name }
}

/**
 * 打开书时正文选着的宋体 / 楷体还没下载 (升级前字体随 App 打包): 提示一次原因, 「去下载」打开排版面板里的下载提示。
 * 读者点了「去下载」或关掉提示, 这款字体以后不再提示; 提示到时自己消失的, 下次启动再提示。
 */
export function noticeMissingReaderFont(settings: ReturnType<typeof useSettings>, openPanel: () => void) {
  const missing = missingReaderFont(settings, settings.readerPrefs.fontFamily)
  if (!missing || !takeFontNotice(missing.resource.id, localStorage)) return
  const { resource } = missing
  toast(t('fontOffer.notice', { label: missing.label, font: missing.name, size: `${(resource.bytes / 1048576).toFixed(1)} MB` }), 'info', 10000,
    {
      label: t('fontOffer.noticeAction'),
      run: () => { markFontNoticeHandled(resource.id, localStorage); openPanel() },
      closed: () => markFontNoticeHandled(resource.id, localStorage),
    })
}
