// Voice conversation of the AI chat (services/voiceChatCore.ts) and the interface languages (i18n/locale.ts)
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addCaption, captionText, liveErrorOf, liveSession, liveVoice, micErrorOf, openAiKey, spokenTurns } from '../src/services/voiceChatCore.ts'
import { answerIn, asLocale, listComma, localeTag, LOCALES, matchLocale, textLang } from '../src/i18n/locale.ts'
import { resolveTarget } from '../src/services/translateCore.ts'

test('session: current models, book prompt first, only the last turns, no key inside', () => {
  const history = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `turn ${i} ${'x'.repeat(3000)}` }))
  const s = liveSession('The reader is reading "Pensées".', 'en', history)
  assert.equal(s.model, 'gpt-live-1.2')
  assert.equal(s.delegation.responses.model, 'gpt-6-luna')
  assert.ok(s.instructions.startsWith('The reader is reading "Pensées".'))
  assert.equal(s.input.length, 8)
  assert.equal(s.input[0].content[0].type, 'input_text')
  assert.equal(s.input[1].content[0].type, 'output_text')
  assert.ok(s.input.every(m => m.content[0].text.length <= 1200))
  assert.equal(liveSession('x', 'en', []).input, undefined)
  const page = liveSession('x', 'en', history, ` Man is but\n a reed. ${'y'.repeat(9000)}`).input[0]
  assert.equal(page.role, 'developer')
  assert.match(page.content[0].text, /Man is but a reed/)
  assert.ok(page.content[0].text.length < 2200)
  assert.equal(liveVoice('zh'), 'bailin')
  assert.equal(liveVoice('sv'), 'marin')
})

test('captions: pieces join per speaker, also while both talk; a pause after the other one starts a new caption', () => {
  const captions = []
  const say = (role, delta, start_ms, end_ms) => addCaption(captions, role, { delta, start_ms, end_ms })
  say('user', 'What is', 0, 400)
  say('user', ' a reed?', 400, 900)
  say('assistant', 'A plant', 1000, 1400)
  say('user', ' I mean here', 1200, 1700)
  say('assistant', ' by the water.', 1500, 2200)
  say('user', 'Thanks', 6000, 6400)
  say('assistant', ' ', 9000, 9100)
  assert.deepEqual(captions.map(c => `${c.role}: ${c.text}`), ['user: What is a reed? I mean here', 'assistant: A plant by the water.', 'user: Thanks'])
  assert.deepEqual(spokenTurns([{ role: 'user', text: ' a ' }, { role: 'user', text: 'b' }, { role: 'assistant', text: '  ' }]), [{ role: 'user', text: 'a b' }])
})

test('captions read like written text in every language', () => {
  assert.equal(captionText('你说的那段本文 ,所以 没法确定 。'), '你说的那段本文,所以没法确定。')
  assert.equal(captionText('《Walden》 是 1854 年的书'), '《Walden》是 1854 年的书')
  assert.equal(captionText(' It is  a reed. Yes, a reed.'), 'It is a reed. Yes, a reed.')
  assert.equal(captionText('그것은 갈대입니다. 네.'), '그것은 갈대입니다. 네.')
})

test('errors are told apart, and the key may come from the chat when that is OpenAI', () => {
  assert.equal(liveErrorOf(401, ''), 'key')
  assert.equal(liveErrorOf(429, '{"error":{"code":"insufficient_quota"}}'), 'quota')
  assert.equal(liveErrorOf(404, ''), 'access')
  assert.equal(liveErrorOf(503, ''), 'server')
  assert.equal(micErrorOf({ name: 'NotAllowedError' }), 'mic')
  assert.equal(micErrorOf({ name: 'NotFoundError' }), 'noMic')
  assert.equal(openAiKey({ openaiApiKey: ' own ', aiBaseUrl: 'https://api.openai.com/v1', aiApiKey: 'chat' }), 'own')
  assert.equal(openAiKey({ openaiApiKey: '', aiBaseUrl: 'https://api.openai.com/v1', aiApiKey: 'chat' }), 'chat')
  assert.equal(openAiKey({ openaiApiKey: '', aiBaseUrl: 'https://api.example.org/v1', aiApiKey: 'other service' }), '')
  assert.equal(openAiKey({ openaiApiKey: '', aiBaseUrl: '', aiApiKey: 'x' }), '')
})

test('languages: matched from the system, unknown values fall back, texts and answers follow', () => {
  assert.equal(matchLocale('zh-TW'), 'zh-Hant')
  assert.equal(matchLocale('zh-Hans-HK'), 'zh')
  assert.equal(matchLocale('en-AU'), 'en')
  assert.equal(matchLocale('tlh'), undefined)
  assert.equal(asLocale('not-a-language'), 'zh')
  for (const { id } of LOCALES) assert.doesNotThrow(() => new Intl.DateTimeFormat(localeTag(id)))
  assert.equal(textLang('zh-Hant'), 'zh')
  assert.equal(textLang('ja'), 'en', 'texts that exist in two languages only: English for everybody else, never Chinese')
  assert.equal(listComma('de'), ', ')
  assert.equal(answerIn('en'), '')
  assert.match(answerIn('zh-Hant'), /繁體/)
})

test('translation goes into the interface language', () => {
  assert.equal(resolveTarget('人不过是一根芦苇', 'auto', 'zh'), 'en')
  assert.equal(resolveTarget('人不过是一根芦苇', 'auto', 'ja'), 'ja')
  assert.equal(resolveTarget('Man is but a reed', 'auto', 'zh-Hant'), 'zh-Hant')
  assert.equal(resolveTarget('Man is but a reed', 'auto', 'pt'), 'en', 'not a translation target yet')
})
