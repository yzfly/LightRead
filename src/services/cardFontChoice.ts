import type { CustomFont } from './fonts'

/**
 * 金句卡片的一种字体现在怎么画 (cardFonts.ts 的 cardFontChoice, 桌面与 App 各一份):
 *  - css: 字体栈, 带 url 的先注册进主文档 (family 第一项即注册名)
 *  - font: 注入这个字体文件
 *  - missing: App 的字体资源还没下载, 先用系统字体, 卡片里就地提示下载
 */
export type CardFontChoice =
  | { kind: 'css'; family: string; url?: string }
  | { kind: 'font'; family: string; font: CustomFont }
  | { kind: 'missing'; family: string; font: string; bytes: number; install: (signal: AbortSignal, progress: (fraction: number) => void) => Promise<unknown> }

/**
 * 记住的卡片字体在这次的列表里是哪一项。下载的思源宋体 / 霞鹜文楷 / 得意黑以宋体 / 楷体 / 得意黑出现, 不单列,
 * 所以以前存下的 custom:霞鹜文楷 对应楷体; 都找不到时用宋体。
 */
export function cardFontKey(saved: string, fonts: readonly { key: string; choice: CardFontChoice }[]): string {
  if (fonts.some(f => f.key === saved)) return saved
  return fonts.find(f => f.choice.kind === 'font' && `custom:${f.choice.font.name}` === saved)?.key ?? 'serif'
}
