/**
 * 送去本机语音合成前的文字整理 (纯函数, 不依赖 Vue / 浏览器 API; scripts/test-speech-text.mjs)。
 *
 * 在线语音 (Edge / 云端) 自己会读数字和符号; 本机的小模型 (Qwen3-TTS 0.6B) 不会:
 * 英文里的 "In 1815, 72,000 men" 会读成乱码并一直读到帧数上限, 脚注号 "[1]"、"* * *" 会被念出来或让它卡住。
 * 这里把这些写成读得出来的字: 数字、年份、日期、时间、百分数、分数、单位、货币、常见缩写、罗马数字章节号,
 * 去掉脚注号、分隔线、网址等不该读的东西。只改送去合成的那份文字, 高亮与进度仍按原文计算。
 *
 * 规则只收评测集 (scripts/qtts-quality) 上量出过效果的; 没量过的读法不加。
 */

export type SpeechTextLang = 'zh' | 'en' | 'ja' | 'ko' | 'ru' | 'de' | 'fr' | 'es' | 'it' | 'pt'

export interface SpeechTextOptions {
  /**
   * 繁体转简体 (services/zhConvert.ts 的 loadZhConverter('t2s')): 模型读繁体字的差错是简体的几倍
   * (评测集《西遊記》繁体段落, 拼音错误率 5.3% 对简体 0.8%), 中文一律转成简体再合成。不传就不转。
   */
  toSimplified?: (text: string) => string
}

/** 整理一块要朗读的文字。lang: 这一块按哪种语言读 (localVoiceCore.ts 的 speechLang) */
export function prepareSpeech(text: string, lang: SpeechTextLang, options: SpeechTextOptions = {}): string {
  let s = stripUnspoken(text, lang)
  if (lang === 'zh') {
    if (options.toSimplified) s = options.toSimplified(s)
    s = zhNumbers(s)
  } else if (lang === 'en') s = enNumbers(enAbbreviations(s))
  return tidy(s)
}

// ---------------- 不该读出来的东西 ----------------

const CIRCLED = /[①-⑳❶-❿㉑-㉟㊱-㊿]/g

function stripUnspoken(text: string, lang: SpeechTextLang): string {
  let s = text
    .replace(/[​-‏⁠﻿­]/g, '')
    // 网址与邮箱: 读出来是一串字母
    .replace(/\s*(?:https?:\/\/|www\.)[^\s　-〿＀-￯一-鿿]+\s*/gi, lang === 'zh' ? '链接' : ' link ')
    // 脚注号: [1] [注2] 〔3〕 ①, 以及紧跟在字后面的 * † ‡
    .replace(/\[(?:注|註|note\s*)?\d{1,3}\]/gi, '')
    .replace(/[〔【](?:注|註)?\d{1,3}[〕】]/g, '')
    .replace(CIRCLED, '')
    .replace(/(?<=[\p{L}\p{N}.,!?;:”’"'。，！？；：」』）)])[*†‡§]+/gu, '')
    .replace(/[※＊]+/g, '')
  // 只有符号的行 (分隔线 "* * *" "———" "===" "· · ·") 整行去掉
  s = s.split('\n').filter(line => !line.trim() || /[\p{L}\p{N}]/u.test(line)).join('\n')
  // 行首的列表 / 标题记号
  s = s.replace(/^[ \t　]*(?:[#>]+|[*•·▪■□◆◇●○►▶–-])[ \t]+/gmu, '')
  // 成串的装饰符号
  s = s.replace(/[*_~^`|\\<>#=+]{2,}/g, ' ').replace(/[■□◆◇●○★☆▲△▼▽►▶◀♦♣♠♥→←↑↓]/g, ' ')
  if (lang === 'en') s = s.replace(/\s*&\s*/g, ' and ')
  else if (lang === 'zh') s = s.replace(/(?<=[一-鿿])\s*&\s*(?=[一-鿿])/g, '和')
  // 重复的标点
  s = s.replace(/([!?！？])\1{1,}/g, '$1').replace(/。{2,}/g, '……').replace(/(?:\.\s?){4,}/g, '... ').replace(/…{3,}/g, '……')
    .replace(/[—─－]{3,}/g, '——').replace(/-{3,}/g, '—')
  return s
}

function tidy(s: string): string {
  return s.replace(/[ \t　]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/ +([,.;:!?])/g, '$1').trim()
}

// ---------------- 中文数字 ----------------

const ZH_DIGITS = '零一二三四五六七八九'

/** 逐位读: 2023 → 二零二三 */
export function zhDigits(digits: string): string {
  return [...digits].map(d => ZH_DIGITS[+d] ?? d).join('')
}

function zhSection(n: number): string {
  // 0..9999, 不带前导零
  const units = ['', '十', '百', '千']
  const ds = String(n)
  let out = ''
  let zero = false
  for (let i = 0; i < ds.length; i++) {
    const d = +ds[i]
    const unit = units[ds.length - 1 - i]
    if (d === 0) {
      zero = true
    } else {
      if (zero && out) out += '零'
      zero = false
      out += ZH_DIGITS[d] + unit
    }
  }
  return out
}

/** 整数的读法: 1234 → 一千二百三十四; 2000 → 两千; 105 → 一百零五; 超过 16 位逐位读 */
export function zhInteger(digits: string): string {
  const ds = digits.replace(/^0+(?=\d)/, '')
  if (ds.length > 16) return zhDigits(ds)
  if (ds === '0') return '零'
  const big = ['', '万', '亿', '万亿']
  const groups: number[] = []
  for (let end = ds.length; end > 0; end -= 4) groups.unshift(+ds.slice(Math.max(0, end - 4), end))
  let out = ''
  let gap = false
  groups.forEach((g, i) => {
    const unit = big[groups.length - 1 - i]
    if (g === 0) {
      gap = true
      return
    }
    if (out && (gap || g < 1000)) out += '零'
    gap = false
    out += zhSection(g) + unit
  })
  // 一十五 → 十五; 开头的 二千 / 二万 / 二亿 → 两千 / 两万 / 两亿
  out = out.replace(/^一十/, '十')
  if (/^二[千万亿]/.test(out)) out = '两' + out.slice(1)
  return out
}

/** 带小数: 3.50 → 三点五零 */
function zhNumber(num: string): string {
  const [int, frac] = num.replace(/,/g, '').split('.')
  return zhInteger(int) + (frac ? '点' + zhDigits(frac) : '')
}

const ZH_UNITS: [RegExp, string][] = [
  [/^km\/h|^公里\/小时|^千米\/小时/i, '千米每小时'],
  [/^m\/s/i, '米每秒'],
  [/^(?:km²|km2|平方公里)/i, '平方千米'],
  [/^(?:m²|m2|㎡)/i, '平方米'],
  [/^(?:m³|m3)/i, '立方米'],
  [/^(?:℃|°C)/, '摄氏度'],
  [/^(?:℉|°F)/, '华氏度'],
  [/^km(?![a-z])/i, '千米'],
  [/^cm(?![a-z])/i, '厘米'],
  [/^mm(?![a-z])/i, '毫米'],
  [/^kg(?![a-z])/i, '千克'],
  [/^mg(?![a-z])/i, '毫克'],
  [/^ml(?![a-z])/i, '毫升'],
  [/^kw(?![a-z])/i, '千瓦'],
  [/^gb(?![a-z])/i, 'G B'],
  [/^mb(?![a-z])/i, 'M B'],
  [/^m(?![a-z])/, '米'],
  [/^g(?![a-z])/, '克'],
  [/^L(?![a-z])/, '升'],
  [/^°/, '度'],
]

/** 「2」读「两」的量词 (2 个、2 小时; 不含 2 月、2 日、2 号、2 年级这类序数用法) */
const LIANG_AFTER = /^(?:个|位|名|只|条|张|本|件|次|回|遍|天|小时|分钟|秒|周|倍|种|头|匹|辆|台|部|座|间|家|户|口|块|斤|两|碗|杯|瓶|岁|米|公里|千米|公斤|千克|吨|亩|里|人|年(?![级代度])|万|亿|千|百(?=[^分]))/

function zhNumbers(text: string): string {
  let s = text
  // 货币: ￥45.80 → 四十五点八零元
  s = s.replace(/[￥¥]\s?(\d[\d,]*(?:\.\d+)?)(?!\s*[元块])/g, (_m, n) => `${zhNumber(n)}元`)
    .replace(/(?:US\$|\$)\s?(\d[\d,]*(?:\.\d+)?)/g, (_m, n) => `${zhNumber(n)}美元`)
    .replace(/€\s?(\d[\d,]*(?:\.\d+)?)/g, (_m, n) => `${zhNumber(n)}欧元`)
    .replace(/£\s?(\d[\d,]*(?:\.\d+)?)/g, (_m, n) => `${zhNumber(n)}英镑`)
  // 时间: 8:30 → 八点三十分; 14:05 → 十四点零五分; 8:00 → 八点
  s = s.replace(/(?<![\d:：.])([01]?\d|2[0-3])[:：]([0-5]\d)(?:[:：]([0-5]\d))?(?![\d:：])/g, (_m, h, mi, sec) => {
    const minute = mi === '00' ? (sec ? '零分' : '') : (mi[0] === '0' ? '零' + ZH_DIGITS[+mi[1]] : zhInteger(mi)) + '分'
    return `${zhInteger(h)}点${minute}${sec ? zhInteger(sec) + '秒' : ''}`
  })
  // 年份逐位读: 1998年、1840—1842年、2023年10月; 「1980年代」同样
  s = s.replace(/(?<!\d)([12]\d{3})\s?[—–~～\-至到]{1,2}\s?([12]\d{3})(?=\s?年)/g, (_m, a, b) => `${zhDigits(a)}到${zhDigits(b)}`)
    .replace(/(?<![\d.])([12]\d{3})(?=\s?年(?!以?[前后内来]|之[前后内]|[间里中多余]))/g, (_m, y) => zhDigits(y))
  // 百分数、千分数
  s = s.replace(/(\d[\d,]*(?:\.\d+)?)\s?[%％]/g, (_m, n) => `百分之${zhNumber(n)}`)
    .replace(/(\d[\d,]*(?:\.\d+)?)\s?‰/g, (_m, n) => `千分之${zhNumber(n)}`)
  // 分数: 2/3 → 三分之二 (不动 2023/10/1 这样的日期)
  s = s.replace(/(?<![\d/.])(\d{1,3})\/(\d{1,3})(?![\d/])/g, (_m, a, b) => `${zhInteger(b)}分之${zhInteger(a)}`)
  // 零下、负数
  s = s.replace(/(?<![\dA-Za-z)）])[-−－](\d[\d,]*(?:\.\d+)?)(?=\s?(?:℃|°C|度))/g, (_m, n) => `零下${zhNumber(n)}`)
    .replace(/(?<![\dA-Za-z一-鿿)）\-−－])[-−－](\d[\d,]*(?:\.\d+)?)/g, (_m, n) => `负${zhNumber(n)}`)
  // 电话、编号: 用连字符连起来的几组数字, 或 0 开头的长串, 逐位读
  s = s.replace(/(?<![\d.])\d{2,5}(?:-\d{2,8}){1,3}(?![\d.])/g, m => /^\d{4}-\d{1,2}-\d{1,2}$/.test(m) ? m : zhDigits(m.replace(/-/g, '')))
    .replace(/(?<![\d.,])0\d{4,}(?![\d.])/g, m => zhDigits(m))
  // 日期 2023-10-01 / 2023/10/1
  s = s.replace(/(?<!\d)([12]\d{3})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g, (_m, y, mo, d) => `${zhDigits(y)}年${zhInteger(mo)}月${zhInteger(d)}日`)
  // 范围: 3～5章 → 三到五章
  s = s.replace(/(\d[\d,]*(?:\.\d+)?)\s?[~～—–]{1,2}\s?(?=\d)/g, (_m, a) => `${zhNumber(a)}到`)
  // 其余数字: 带千分位、小数; 后面跟单位的把单位也读成中文
  s = s.replace(/(?<![\d.])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?![\d])/g, (m, int: string, frac: string | undefined, offset: number, whole: string) => {
    const after = whole.slice(offset + m.length)
    const digits = int.replace(/,/g, '')
    // 没有千分位的长串 (8 位以上) 且后面不是量词或单位: 编号, 逐位读
    if (!frac && !int.includes(',') && digits.length >= 8 && !/^\s?(?:人|元|块|美元|米|公里|千米|吨|个|名|位|次|年|岁|字|册|本|户|辆|台|株|颗|亩|公顷|平方|立方|千克|公斤|斤|倍|万|亿)/.test(after)) return zhDigits(digits)
    let out = zhInteger(digits) + (frac ? '点' + zhDigits(frac.slice(1)) : '')
    if (out === '二' && !frac && LIANG_AFTER.test(after)) out = '两'
    return out
  })
  // 数字后的单位 (数字已是中文)
  s = s.replace(/(?<=[零一二三四五六七八九十百千万亿两])\s?(km\/h|m\/s|km²|km2|m²|m2|㎡|m³|m3|℃|°C|℉|°F|km|cm|mm|kg|mg|ml|kw|m|g|L|°)(?![a-zA-Z])/g, (m, u: string) => {
    for (const [re, word] of ZH_UNITS) if (re.test(u)) return word
    return m
  })
  return s
}

// ---------------- 英文 ----------------

const EN_ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

function enBelowThousand(n: number): string {
  const parts: string[] = []
  if (n >= 100) {
    parts.push(EN_ONES[Math.floor(n / 100)], 'hundred')
    n %= 100
    if (n) parts.push('and')
  }
  if (n >= 20) parts.push(EN_TENS[Math.floor(n / 10)] + (n % 10 ? '-' + EN_ONES[n % 10] : ''))
  else if (n > 0 || !parts.length) parts.push(EN_ONES[n])
  return parts.join(' ')
}

/** 1234 → one thousand two hundred and thirty-four; 超过 15 位逐位读 */
export function enInteger(digits: string): string {
  const ds = digits.replace(/^0+(?=\d)/, '')
  if (ds.length > 15) return [...ds].map(d => EN_ONES[+d]).join(' ')
  const scales = ['', 'thousand', 'million', 'billion', 'trillion']
  const groups: number[] = []
  for (let end = ds.length; end > 0; end -= 3) groups.unshift(+ds.slice(Math.max(0, end - 3), end))
  const parts: string[] = []
  groups.forEach((g, i) => {
    if (!g) return
    const scale = scales[groups.length - 1 - i]
    parts.push(enBelowThousand(g) + (scale ? ' ' + scale : ''))
  })
  return parts.length ? parts.join(' ') : 'zero'
}

function enDigits(digits: string): string {
  return [...digits].map(d => (d === '0' ? 'oh' : EN_ONES[+d])).join(' ')
}

/** 年份: 1815 → eighteen fifteen; 1905 → nineteen oh five; 2005 → two thousand and five; 2021 → twenty twenty-one */
export function enYear(y: number): string {
  if (y % 1000 === 0) return enInteger(String(y))
  if (y >= 2000 && y < 2010) return `two thousand and ${EN_ONES[y % 10]}`
  const hi = Math.floor(y / 100), lo = y % 100
  if (lo === 0) return `${enBelowThousand(hi)} hundred`
  return `${enBelowThousand(hi)} ${lo < 10 ? 'oh ' + EN_ONES[lo] : enBelowThousand(lo)}`
}

const EN_ORDINAL_WORDS: Record<string, string> = {
  one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth',
}

export function enOrdinal(digits: string): string {
  const words = enInteger(digits)
  const m = /^(.*?)([a-z]+)$/.exec(words)
  if (!m) return words
  const last = m[2]
  const ord = EN_ORDINAL_WORDS[last] ?? (last.endsWith('y') ? last.slice(0, -1) + 'ieth' : last + 'th')
  return m[1] + ord
}

function enNumber(num: string): string {
  const [int, frac] = num.replace(/,/g, '').split('.')
  return enInteger(int) + (frac ? ' point ' + [...frac].map(d => EN_ONES[+d]).join(' ') : '')
}

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }

/** 罗马数字 (1–3999); 不是规范写法返回 0 */
export function romanValue(s: string): number {
  const up = s.toUpperCase()
  if (!/^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(up) || !up) return 0
  let total = 0
  for (let i = 0; i < up.length; i++) {
    const v = ROMAN[up[i]], next = ROMAN[up[i + 1]] ?? 0
    total += v < next ? -v : v
  }
  return total
}

const EN_UNITS: [RegExp, string, string][] = [
  [/^km\/h\b|^kph\b/i, 'kilometer per hour', 'kilometers per hour'],
  [/^mph\b/i, 'mile per hour', 'miles per hour'],
  [/^km\b/i, 'kilometer', 'kilometers'],
  [/^cm\b/i, 'centimeter', 'centimeters'],
  [/^mm\b/i, 'millimeter', 'millimeters'],
  [/^kg\b/i, 'kilogram', 'kilograms'],
  [/^lbs?\b/i, 'pound', 'pounds'],
  [/^oz\b/i, 'ounce', 'ounces'],
  [/^ft\b/i, 'foot', 'feet'],
  [/^(?:℃|°C)/, 'degree Celsius', 'degrees Celsius'],
  [/^(?:℉|°F)/, 'degree Fahrenheit', 'degrees Fahrenheit'],
  [/^m\b/, 'meter', 'meters'],
  [/^g\b/, 'gram', 'grams'],
]

function enAbbreviations(text: string): string {
  let s = text
  // 全大写的标题行 ("CHAPTER XII." "THE RETURN") 改成普通大小写, 否则会被逐字母拼读
  s = s.split('\n').map(line => {
    const letters = line.replace(/[^A-Za-z]/g, '')
    if (letters.length < 4 || /[a-z]/.test(line) || !/\b[A-Z]{4,}\b/.test(line)) return line
    return line.replace(/\b([A-Z])([A-Z']+)\b/g, (m, a: string, rest: string) => (romanValue(m) && m.length > 1 && !/^(MIX|MILD|DIM|LIVID|CIVIL|MI|DI|LI|MD|CD|DC|CV|ID)$/.test(m) ? m : a + rest.toLowerCase()))
  }).join('\n')
  // 章节号里的罗马数字: Chapter XII → Chapter twelve
  s = s.replace(/\b(Chapter|Book|Part|Volume|Vol\.|Act|Scene|Canto|Section|Letter|Stave)\s+([IVXLCDM]+)\b/gi, (m, head: string, roman: string) => {
    const v = romanValue(roman)
    return v ? `${head} ${enInteger(String(v))}` : m
  })
  s = s.replace(/\bMr\.(?=\s)/g, 'Mister').replace(/\bMrs\.(?=\s)/g, 'Missus').replace(/\bMs\.(?=\s)/g, 'Miz')
    .replace(/\bDr\.(?=\s+[A-Z])/g, 'Doctor').replace(/\bProf\.(?=\s+[A-Z])/g, 'Professor')
    .replace(/\bSt\.(?=\s+[A-Z])/g, 'Saint').replace(/\bMt\.(?=\s+[A-Z])/g, 'Mount')
    .replace(/\bMessrs\.(?=\s)/g, 'Messers').replace(/\bJr\.(?=[\s,]|$)/g, 'Junior').replace(/\bSr\.(?=[\s,]|$)/g, 'Senior')
    .replace(/\bvs\.?(?=\s)/g, 'versus').replace(/\betc\.(?=\s+[a-z]|[,;)])/g, 'et cetera').replace(/\betc\.(?=\s|$)/g, 'et cetera.')
    .replace(/\be\.\s?g\.,?/gi, 'for example,').replace(/\bi\.\s?e\.,?/gi, 'that is,')
    .replace(/\bNo\.\s?(?=\d)/g, 'number ').replace(/\b(\d+)(?:st|nd|rd|th) ed\./gi, (_m, n) => `${enOrdinal(n)} edition`)
    .replace(/\bed\.(?=\s*\))/g, 'edition')
  // a.m. / p.m. / U.S. 这类带点的字母缩写: 去掉点, 字母间留空格
  s = s.replace(/\b([apAP])\.\s?[mM]\.(?=\s+[A-Z]|\s*$)/g, (_m, a: string) => `${a.toUpperCase()} M.`).replace(/\b([apAP])\.\s?[mM]\./g, (_m, a: string) => `${a.toUpperCase()} M`)
    .replace(/\b(?:[A-Z]\.){2,}/g, m => {
      const letters = m.replace(/\./g, '').split('').join(' ')
      return letters
    })
  return s
}

function enNumbers(text: string): string {
  let s = text
  // 货币
  s = s.replace(/\$\s?(\d[\d,]*)(?:\.(\d\d))?(?:\s?(million|billion|trillion))?/g, (_m, d: string, c: string | undefined, scale: string | undefined) => {
    if (scale) return `${enNumber(c ? `${d}.${c}` : d)} ${scale} dollars`
    const dollars = `${enInteger(d.replace(/,/g, ''))} ${d === '1' ? 'dollar' : 'dollars'}`
    return c && c !== '00' ? `${dollars} and ${enInteger(c)} ${c === '01' ? 'cent' : 'cents'}` : dollars
  }).replace(/£\s?(\d[\d,]*(?:\.\d+)?)/g, (_m, n: string) => `${enNumber(n)} pounds`)
    .replace(/€\s?(\d[\d,]*(?:\.\d+)?)/g, (_m, n: string) => `${enNumber(n)} euros`)
  // 时间 10:30 → ten thirty; 10:05 → ten oh five; 10:00 → ten o'clock
  s = s.replace(/(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/g, (_m, h: string, mi: string) =>
    `${enInteger(h)} ${mi === '00' ? "o'clock" : mi[0] === '0' ? 'oh ' + EN_ONES[+mi[1]] : enInteger(mi)}`)
  // 序数 3rd, 19th
  s = s.replace(/\b(\d{1,4})(?:st|nd|rd|th)\b/g, (_m, n: string) => enOrdinal(n))
  // 百分数
  s = s.replace(/(\d[\d,]*(?:\.\d+)?)\s?%/g, (_m, n: string) => `${enNumber(n)} percent`)
  // 年代 1920s; 年份 (1100–2099, 没有千分位和小数; "1500 men" 读成 fifteen hundred men 也是通顺的英语)
  s = s.replace(/\b(1[1-9]|20)(\d)0s\b/g, (_m, c: string, d: string) => `${enBelowThousand(+c)} ${d === '0' ? 'hundreds' : EN_TENS[+d].replace(/y$/, 'ies')}`)
  s = s.replace(/(?<![\d,.$-])(1[1-9]\d\d|20\d\d)(?!\d|[,.]\d|\s?%)/g, (_m, y: string) => enYear(+y))
  // 电话、编号: 连字符连起来的数字组逐位读
  s = s.replace(/(?<![\d.])\d{2,5}(?:-\d{2,8}){1,3}(?![\d.])/g, m => m.split('-').map(enDigits).join(', '))
  // 其余数字 + 单位
  s = s.replace(/(?<![\d.])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s?(km\/h|kph|mph|km|cm|mm|kg|lbs?|oz|ft|℃|°C|℉|°F|m|g)\b)?/g, (m, int: string, frac: string | undefined, unit: string | undefined) => {
    const digits = int.replace(/,/g, '')
    const words = !frac && !int.includes(',') && digits.length >= 8 ? enDigits(digits) : enNumber(digits + (frac ?? ''))
    if (!unit) return words
    for (const [re, one, many] of EN_UNITS) if (re.test(unit)) return `${words} ${digits === '1' && !frac ? one : many}`
    return m
  })
  return s
}
