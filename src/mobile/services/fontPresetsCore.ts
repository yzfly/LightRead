/**
 * App 的宋体 / 楷体 / 得意黑不随安装包分发, 用「更多字体」里的同一份字体资源 (data/font-catalog.json) 按需下载。
 * 这里只放纯逻辑: 预设对应哪款字体资源, 选中的字体现在能不能用、还是要先下载。
 */

/** font-catalog.json 里用到的字段 */
export interface CatalogFont { id: string; name: string; nameEn: string; version: string; fontFile: string; bytes: number }
/** 已保存的字体 (fonts.ts 的 CustomFont) */
export interface InstalledFont { name: string; file: string }

export const fontResourceFile = (font: CatalogFont) =>
  `catalog-${font.id}-${font.version.replace(/[^a-zA-Z0-9.-]/g, '-')}.${font.fontFile.split('.').at(-1)}`

export function installedResource<F extends InstalledFont>(font: CatalogFont, installed: readonly F[]): F | undefined {
  return installed.find(item => item.name === font.name && item.file.endsWith(fontResourceFile(font)))
}

/**
 * 排版面板的预设字体。value 是存进 readerPrefs.fontFamily 的值, 与打包字体时一样, 已选宋体 / 楷体的读者升级后仍对得上;
 * resource 是实际显示用的字体资源, 没下载时按 value 里的系统字体显示。
 */
export const READER_FONT_PRESETS = [
  { labelKey: 'reader.fontDefault', value: '' },
  { labelKey: 'reader.fontSongti', value: '"Songti SC", "Noto Serif SC", SimSun, serif', resource: 'source-serif' },
  { labelKey: 'reader.fontHeiti', value: '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif' },
  { labelKey: 'reader.fontKaiti', value: '"Kaiti SC", KaiTi, "Noto Serif SC", serif', resource: 'wenkai' },
] as const satisfies readonly { labelKey: string; value: string; resource?: string }[]

/** 金句卡片里要下载的字体: 卡片字体 key → 字体资源 */
export const CARD_FONT_RESOURCES: Readonly<Record<string, string>> = { serif: 'source-serif', kai: 'wenkai', smiley: 'smiley' }

/**
 * 选中的字体怎么显示:
 *  - css: 只靠 CSS 字体栈 (默认、黑体、系统字体、找不到文件的导入字体)
 *  - font: 要把这个字体文件注入文档, family 第一项就是它
 *  - missing: 预设对应的字体还没下载, 先用 family 里的系统字体, 面板提示下载
 */
export type FontChoice<F extends InstalledFont = InstalledFont, C extends CatalogFont = CatalogFont> =
  | { kind: 'css'; family: string }
  | { kind: 'font'; family: string; font: F }
  | { kind: 'missing'; family: string; resource: C }

/** 卡片 / 阅读器共用: 一款字体资源按已下载与否给出显示方式, fallback 是没下载时的系统字体栈 */
export function resourceChoice<F extends InstalledFont, C extends CatalogFont>(resource: C, fallback: string, installed: readonly F[]): FontChoice<F, C> {
  const font = installedResource(resource, installed)
  return font ? { kind: 'font', family: `"${font.name}", ${fallback}`, font } : { kind: 'missing', family: fallback, resource }
}

/** readerPrefs.fontFamily (预设值 / custom:名字 / 系统字体栈) → 显示方式 */
export function resolveReaderFont<F extends InstalledFont, C extends CatalogFont>(value: string, catalog: readonly C[], installed: readonly F[]): FontChoice<F, C> {
  const custom = value.match(/^custom:(.+)$/)
  if (custom) {
    const font = installed.find(item => item.name === custom[1])
    return font ? { kind: 'font', family: `"${font.name}"`, font } : { kind: 'css', family: `"${custom[1]}"` }
  }
  const preset = READER_FONT_PRESETS.find(item => item.value === value)
  const resource = preset && 'resource' in preset ? catalog.find(font => font.id === preset.resource) : undefined
  return resource ? resourceChoice(resource, value, installed) : { kind: 'css', family: value }
}

/**
 * 升级后宋体 / 楷体没下载时, 打开书提示一次 (mobile/views/ReaderView.vue): 每次启动最多一次;
 * 读者点过提示里的「去下载」或关掉了提示, 这款字体以后不再提示 (排版面板里的下载提示一直在)。
 */
const FONT_NOTICE_KEY = 'lightread.fontNoticeHandled'
interface NoticeStore { getItem(key: string): string | null; setItem(key: string, value: string): void }
let noticeShown = false

function handledFonts(store: NoticeStore): string[] {
  try {
    const list = JSON.parse(store.getItem(FONT_NOTICE_KEY) ?? '[]')
    return Array.isArray(list) ? list.filter(item => typeof item === 'string') : []
  } catch { return [] }
}

/** 缺着字体资源 id 时这次该不该提示 (该提示时同时记下本次启动已提示过) */
export function takeFontNotice(id: string, store: NoticeStore): boolean {
  if (noticeShown || handledFonts(store).includes(id)) return false
  noticeShown = true
  return true
}

export function markFontNoticeHandled(id: string, store: NoticeStore) {
  try { store.setItem(FONT_NOTICE_KEY, JSON.stringify([...new Set([...handledFonts(store), id])])) } catch { /* 存不下就下次再提示 */ }
}

/** 测试用: 当作重新启动 */
export function resetFontNoticeSession() { noticeShown = false }
