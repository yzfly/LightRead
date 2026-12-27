/**
 * Small i18n without dependencies.
 * - zh and en are part of the app. Every other language is one JSON file, loaded when it is chosen; a text it does not
 *   have yet is shown in English (Traditional Chinese: in Simplified).
 * - t() reads reactive state while a component renders, so changing the language redraws by itself.
 * - The store is fetched late: services import this module before pinia exists.
 */
import { shallowReactive, watch } from 'vue'
import { useSettings } from '../stores/settings.ts'
import { zhWishes, enWishes } from './wishes.ts'
import { zhReading, enReading } from './reading.ts'
import zh from './zh.ts'
import en from './en.ts'
import { zhUpload, enUpload } from './libraryUpload.ts'
import { asLocale, textLang, type Locale } from './locale.ts'
import { UI } from './ui.ts'

type Dict = Record<string, string>
/** `common` for both interfaces; `desktop` / `mobile` where the same key says something else, or exists in one only */
interface LocaleFile { common: Dict; desktop: Dict; mobile: Dict }

const dicts = shallowReactive<Partial<Record<Locale, Dict>>>({
  zh: { ...zh, ...zhUpload, ...zhReading, ...zhWishes }, en: { ...en, ...enUpload, ...enReading, ...enWishes },
})

const files = (() => {
  try {
    return import.meta.glob<LocaleFile>('./locales/*.json', { import: 'default' })
  } catch {
    return {} // node tests: no Vite
  }
})()

export async function loadLocale(locale: Locale): Promise<void> {
  if (dicts[locale]) return
  const file = await (files as Record<string, (() => Promise<LocaleFile>) | undefined>)[`./locales/${locale}.json`]?.()
  if (file) dicts[locale] = { ...file.common, ...file[UI] }
}

let settings: ReturnType<typeof useSettings> | null = null

function currentLang(): Locale {
  if (!settings) {
    try {
      settings = useSettings()
    } catch {
      // pinia is not there yet (a module that loads before app.use(pinia))
      return 'zh'
    }
  }
  return asLocale(settings.language)
}

/** Before the first page is drawn: load the chosen language, and follow later changes. Never keeps the app from starting. */
export async function startI18n(): Promise<void> {
  watch(currentLang, locale => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : locale
    void loadLocale(locale).catch(() => {})
  }, { immediate: true })
  await loadLocale(currentLang()).catch(() => {})
}

export function t(key: string, params?: Record<string, string | number>): string {
  const lang = currentLang()
  let text = dicts[lang]?.[key] ?? dicts[textLang(lang)]![key] ?? dicts.zh![key] ?? key
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(String(value))
    }
  }
  return text
}
