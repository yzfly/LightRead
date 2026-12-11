// Adds a "norm" field (the text after services/speechText.ts) to every item of the evaluation set.
// usage: node --experimental-strip-types scripts/qtts-quality/add-norm.mjs <evalset.json> > evalset-norm.json   (--show prints the changed ones)
import { readFileSync } from 'node:fs'
import { prepareSpeech } from '../../src/services/speechText.ts'
import * as t2cn from 'opencc-js/t2cn'

const toSimplified = t2cn.Converter({ from: 'tw', to: 'cn' })

const items = JSON.parse(readFileSync(process.argv[2], 'utf8'))
for (const it of items) it.norm = prepareSpeech(it.text, it.lang, { toSimplified })
if (process.argv.includes('--show')) {
  for (const it of items) if (it.norm !== it.text.trim()) console.log(`${it.id}\n  text:   ${JSON.stringify(it.text)}\n  norm:   ${JSON.stringify(it.norm)}${it.spoken ? `\n  spoken: ${JSON.stringify(it.spoken)}` : ''}`)
} else console.log(JSON.stringify(items, null, 1))
