/**
 * 导入本机字体 (issue #30) 的纯逻辑: 选择框接受哪些文件、按文件头认格式、取字体名、存成什么文件名。
 * App 用网页的文件选择框 (与导入书籍同一条路): Android 按 MIME 过滤, 文件管理器常把字体报成
 * octet-stream 或各种 x-font-*, 只写扩展名会让字体变灰选不上; 多出来能选的文件由 sniffFontFormat 拒收。
 */
export const FONT_FORMATS = ['ttf', 'otf', 'woff', 'woff2', 'ttc'] as const
export type FontFormat = typeof FONT_FORMATS[number]

export const FONT_MIME_TYPES = [
  'font/*',
  'font/ttf',
  'font/otf',
  'font/sfnt',
  'font/woff',
  'font/woff2',
  'font/collection',
  'application/x-font-ttf',
  'application/x-font-otf',
  'application/x-font-opentype',
  'application/x-font-truetype',
  'application/font-sfnt',
  'application/font-woff',
  'application/vnd.ms-opentype',
  'application/octet-stream',
] as const

export const FONT_ACCEPT = [...FONT_FORMATS.map(ext => `.${ext}`), ...FONT_MIME_TYPES].join(',')

/** 按文件头认字体格式; 不是字体返回 null (扩展名不可信: 选择框给的名字可能没有扩展名) */
export function sniffFontFormat(bytes: Uint8Array): FontFormat | null {
  if (bytes.length < 12) return null
  const tag = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!)
  if (tag === 'wOFF') return 'woff'
  if (tag === 'wOF2') return 'woff2'
  if (tag === 'ttcf') return 'ttc'
  if (tag === 'OTTO') return 'otf'
  if (tag === 'true' || (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0)) return 'ttf'
  return null
}

/** 展示名与 CSS font-family 名: 选中文件的名字去掉目录与字体扩展名 */
export function fontNameFromFile(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? ''
  return base.replace(/\.(ttf|otf|woff2?|ttc)$/i, '').replace(/["\\]/g, '').trim()
}

/** 存进应用数据目录的文件名: 只含安全字符, 由内容决定 (同一个字体再导入覆盖同一个文件) */
export function storedFontFileName(sha256Hex: string, format: FontFormat): string {
  return `user-${sha256Hex.slice(0, 16)}.${format}`
}

/**
 * 保存过的字体文件现在在哪: 存下的是当时的绝对路径, 而 iOS 每次更新应用都换数据目录, 旧路径读不到。
 * 还在现在的数据目录里的原样用; 不在的只认文件名, 接到现在数据目录的 fonts/ 下 (字体一律存在那里)。
 */
export function fontPathIn(dataDir: string, savedFile: string): string {
  const root = dataDir.replace(/[\\/]+$/, '')
  if (savedFile.startsWith(`${root}/`) || savedFile.startsWith(`${root}\\`)) return savedFile
  const name = savedFile.split(/[\\/]/).pop() ?? ''
  if (!name || /^\.+$/.test(name)) throw new Error('Invalid font file name')
  return `${root}/fonts/${name}`
}

/** 导入的字体与已有同名字体合并成一项 (同名再导入是换了一个版本, 不出现两个同名选项) */
export function withImportedFont<T extends { name: string; file: string }>(list: readonly T[], font: T): { list: T[]; replaced?: T } {
  const replaced = list.find(item => item.name === font.name)
  return { list: [...list.filter(item => item.name !== font.name), font], replaced: replaced && replaced.file !== font.file ? replaced : undefined }
}

/** 字体目录里的「已导入」: 不是从目录下载的那几款 (下载的文件名以 catalog- 开头) */
export function isImportedFont(font: { file: string }): boolean {
  return !/(^|[\\/:])catalog-[^\\/]+$/.test(font.file)
}
