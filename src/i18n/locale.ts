/**
 * The interface languages, in one place. Code that depends on the language asks here and never compares
 * `settings.language` with 'zh' or 'en' itself: every other language would then get Chinese.
 * To add a language: a line below, `src/i18n/locales/<id>.json` (scripts/i18n-locales.mjs), nothing else.
 */
export const LOCALES = [
  { id: 'zh', name: '简体中文', english: 'Simplified Chinese', tag: 'zh-CN' },
  { id: 'zh-Hant', name: '繁體中文', english: 'Traditional Chinese', tag: 'zh-TW' },
  { id: 'en', name: 'English', english: 'English', tag: 'en-US' },
] as const

export type Locale = typeof LOCALES[number]['id']

const find = (id: string) => LOCALES.find(l => l.id === id)

/** A stored or synced value; a newer version may have a language this one does not know */
export function asLocale(value: unknown): Locale {
  return find(String(value))?.id ?? 'zh'
}

/** The language a system or browser asks for ('zh-TW', 'pt-BR'); undefined when the app does not have it */
export function matchLocale(tag: string): Locale | undefined {
  const lower = tag.toLowerCase().replace(/_/g, '-')
  if (/^zh\b/.test(lower)) return !/hans/.test(lower) && /hant|-(tw|hk|mo)\b/.test(lower) ? 'zh-Hant' : 'zh'
  return LOCALES.find(l => l.id.toLowerCase() === lower || l.id === lower.split('-')[0])?.id
}

/**
 * Texts that exist in Chinese and English only (prompts, book list titles, dictionaries of the servers):
 * Chinese for the two Chinese scripts, English for everybody else.
 */
export function textLang(locale: string): 'zh' | 'en' {
  return locale === 'zh' || locale === 'zh-Hant' ? 'zh' : 'en'
}

/** For Intl and toLocaleString */
export function localeTag(locale: string): string {
  return find(locale)?.tag ?? 'en-US'
}

/** Between the items of a short list inside a sentence */
export function listComma(locale: string): string {
  return textLang(locale) === 'zh' || locale === 'ja' ? '、' : ', '
}

/** One more sentence for an English or Chinese prompt, so that the answer comes in the reader's language */
export function answerIn(locale: string): string {
  if (locale === 'zh' || locale === 'en') return ''
  return locale === 'zh-Hant' ? '\n請用繁體中文回答，除非讀者用別的語言提問。'
    : `\nAnswer in ${find(locale)?.english ?? 'English'}, unless the reader writes in another language.`
}
