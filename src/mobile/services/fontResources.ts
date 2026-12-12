import { unzip } from 'fflate'
import { t } from '../../i18n'
import catalog from '../data/font-catalog.json'
import { fetchRemote } from '../../services/net'
import type { useSettings } from '../../stores/settings'
import { fontAvailable, saveFontResource, type CustomFont } from './fonts'
import { fontResourceFile, installedResource, resolveReaderFont, type FontChoice } from './fontPresetsCore'

export const FONT_RESOURCES = catalog
export type FontResource = typeof catalog[number]
async function digest(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('')
}
async function downloadFontResource(font: FontResource, signal: AbortSignal, progress: (fraction: number) => void): Promise<CustomFont> {
  const response = await fetchRemote(font.url, undefined, { signal })
  const chunks: Uint8Array[] = []
  let size = 0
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
  if (size !== font.bytes) throw new Error(t('fontCatalog.invalidPackage'))
  const archive = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { archive.set(chunk, offset); offset += chunk.byteLength }
  if (await digest(archive) !== font.sha256) throw new Error(t('fontCatalog.invalidPackage'))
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

/** 下载 (已下载且文件还在就直接用) 并加进字体列表; 「更多字体」、排版预设和金句卡片都走这里 */
export async function installFontResource(settings: ReturnType<typeof useSettings>, font: FontResource, signal: AbortSignal, progress: (fraction: number) => void): Promise<CustomFont> {
  const existing = installedResource(font, settings.customFonts)
  if (existing && await fontAvailable(existing).catch(() => false)) return existing
  const installed = await downloadFontResource(font, signal, progress)
  if (!settings.customFonts.some(item => item.file === installed.file)) settings.customFonts.push(installed)
  return installed
}

/** 阅读设置里的字体值现在怎么显示 (custom:名字 / 宋体楷体预设 / 系统字体栈) */
export const readerFontChoice = (value: string, installed: CustomFont[]): FontChoice<CustomFont, FontResource> => resolveReaderFont(value, FONT_RESOURCES, installed)
