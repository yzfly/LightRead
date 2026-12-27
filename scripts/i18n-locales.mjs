#!/usr/bin/env node
/**
 * The languages beyond Chinese and English (src/i18n/locales/<id>.json).
 *   node scripts/i18n-locales.mjs                  check: known keys, same {placeholders}, how much is translated
 *   node scripts/i18n-locales.mjs --hant           write zh-Hant from the Simplified texts (OpenCC, Taiwan wording)
 *   node scripts/i18n-locales.mjs --todo ja        print what ja still lacks: { "English text": "" }
 *   node scripts/i18n-locales.mjs --fill ja file   add translations from such a file
 * Texts are translated once per English wording, so both interfaces and all keys that share it stay the same.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const dir = `${src}i18n/locales/`
const load = async file => await import(`${src}${file}`)
const shared = await Promise.all(['libraryUpload', 'reading', 'wishes'].map(name => load(`i18n/${name}.ts`)))
const sharedOf = lang => Object.assign({}, ...shared.flatMap(m => Object.entries(m).filter(([name]) => name.startsWith(lang)).map(([, dict]) => dict)))
const source = {}
for (const lang of ['zh', 'en']) {
  source[lang] = {
    desktop: { ...(await load(`i18n/${lang}.ts`)).default, ...sharedOf(lang) },
    mobile: { ...(await load(`mobile/i18n/${lang}.ts`)).default, ...sharedOf(lang) },
  }
}
const slots = text => [...text.matchAll(/\{\w+\}/g)].map(m => m[0]).sort().join()
const read = id => JSON.parse(readFileSync(`${dir}${id}.json`, 'utf8'))

/** desktop + mobile dictionaries → one file that says everything once */
function pack({ desktop, mobile }) {
  const out = { common: {}, desktop: {}, mobile: {} }
  for (const key of [...new Set([...Object.keys(desktop), ...Object.keys(mobile)])].sort()) {
    if (desktop[key] === mobile[key]) out.common[key] = desktop[key]
    else {
      if (desktop[key] !== undefined) out.desktop[key] = desktop[key]
      if (mobile[key] !== undefined) out.mobile[key] = mobile[key]
    }
  }
  return out
}
const write = (id, dicts) => writeFileSync(`${dir}${id}.json`, JSON.stringify(pack(dicts), null, 1) + '\n')
const unpack = file => ({ desktop: { ...file.common, ...file.desktop }, mobile: { ...file.common, ...file.mobile } })

async function hant() {
  const { Converter } = await import('opencc-js/cn2t')
  const taiwan = Converter({ from: 'cn', to: 'twp' })
  // OpenCC keeps 賬; Taiwan writes 帳號, 帳戶
  const convert = text => taiwan(text).replaceAll('賬', '帳')
  return Object.fromEntries(Object.entries(source.zh).map(([ui, dict]) => [ui, Object.fromEntries(Object.entries(dict).map(([k, v]) => [k, convert(v)]))]))
}

const [mode, id, file] = process.argv.slice(2)
if (mode === '--hant') {
  write('zh-Hant', await hant())
} else if (mode === '--todo' || mode === '--fill') {
  const have = (() => { try { return unpack(read(id)) } catch { return { desktop: {}, mobile: {} } } })()
  const given = mode === '--fill' ? JSON.parse(readFileSync(file, 'utf8')) : {}
  const todo = {}
  for (const ui of ['desktop', 'mobile']) {
    for (const [key, english] of Object.entries(source.en[ui])) {
      if (have[ui][key]) continue
      if (given[english] && slots(given[english]) === slots(english)) have[ui][key] = given[english]
      else todo[english] = given[english] ?? ''
    }
  }
  if (mode === '--fill') write(id, have)
  console.log(mode === '--todo' ? JSON.stringify(todo, null, 1) : `${id}: ${Object.keys(todo).length} texts left`)
} else {
  const problems = []
  for (const name of readdirSync(dir).filter(n => n.endsWith('.json'))) {
    const locale = name.slice(0, -5)
    const own = unpack(read(locale))
    let missing = 0
    for (const ui of ['desktop', 'mobile']) {
      const base = source[locale === 'zh-Hant' ? 'zh' : 'en'][ui]
      for (const key of Object.keys(base)) if (!own[ui][key]) missing++
      for (const [key, text] of Object.entries(own[ui])) {
        if (base[key] === undefined) { if (source.en[ui === 'desktop' ? 'mobile' : 'desktop'][key] === undefined) problems.push(`${locale}: ${key} no longer exists`) }
        else if (slots(text) !== slots(base[key])) problems.push(`${locale}: ${key} has other placeholders than the source`)
      }
    }
    if (locale === 'zh-Hant' && JSON.stringify(pack(await hant())) !== JSON.stringify(read(locale))) problems.push('zh-Hant is out of date: run node scripts/i18n-locales.mjs --hant')
    console.log(`${locale}: ${missing ? `${missing} texts missing, shown in English` : 'complete'}`)
  }
  if (problems.length) { console.error(problems.slice(0, 40).join('\n')); process.exit(1) }
}
