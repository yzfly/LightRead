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
