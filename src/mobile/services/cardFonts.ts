/**
 * 金句卡片可选字体 (App): 宋体、楷体、得意黑用「更多字体」里的思源宋体 / 霞鹜文楷 / 得意黑 (按需下载, 不随安装包分发),
 * 没下载时先用系统字体; 黑体用系统字体。
 */
import { textLang } from '../../i18n/locale.ts'
import type { CardFontChoice } from '../../services/cardFontChoice'
import type { useSettings } from '../../stores/settings'
import { addFontFace, type CustomFont } from './fonts'
import { FONT_RESOURCES, installFontResource } from './fontResources'
import { CARD_FONT_RESOURCES, resourceChoice } from './fontPresetsCore'

export interface CardFontDef { key: string; labelKey: string; family: string; url?: string }

/** family 是没下载时的系统字体栈 */
export const CARD_FONTS: CardFontDef[] = [
  { key: 'serif', labelKey: 'reader.fontSongti', family: '"Noto Serif CJK SC", "Noto Serif SC", serif' },
  { key: 'sans', labelKey: 'reader.fontHeiti', family: '"Noto Sans CJK SC", "Noto Sans SC", "PingFang SC", sans-serif' },
  { key: 'kai', labelKey: 'reader.fontKaiti', family: 'KaiTi, STKaiti, serif' },
  { key: 'smiley', labelKey: 'card.fontSmiley', family: 'sans-serif' },
]

/** 卡片用到的字体文件 (下载的或导入的) 注册进主文档 */
export const loadCardFont = (font: CustomFont) => addFontFace(document, font)

export function cardFontChoice(def: CardFontDef, settings: ReturnType<typeof useSettings>): CardFontChoice {
  const resource = FONT_RESOURCES.find(font => font.id === CARD_FONT_RESOURCES[def.key])
  if (!resource) return { kind: 'css', family: def.family, url: def.url }
  const choice = resourceChoice(resource, def.family, settings.customFonts)
  if (choice.kind !== 'missing') return choice
  return {
    kind: 'missing',
    family: choice.family,
    font: textLang(settings.language) === 'en' ? resource.nameEn : resource.name,
    bytes: resource.bytes,
    install: (signal, progress) => installFontResource(settings, resource, signal, progress),
  }
}
