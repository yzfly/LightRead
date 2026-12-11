// App 音色选择面板的列表数据 (src/services/voicePicker.ts): 名字 / 特点 / 头像字 / 分组
// 运行: node --experimental-strip-types --test scripts/test-voice-picker.mjs
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

import { KOKORO_VOICES, DEFAULT_KOKORO_SID } from '../src/services/kokoroVoices.ts'
import { BAILIAN_VOICES, DOUBAO_VOICES, MINIMAX_VOICES, DEFAULT_BAILIAN_VOICE, DEFAULT_DOUBAO_VOICE, DEFAULT_MINIMAX_VOICE } from '../src/services/cloudTts.ts'
import { avatarOf, cloudVoiceRows, edgeVoiceRows, kokoroGroupOf, kokoroVoiceRow, kokoroVoiceRows, offlineEngineOf, pickerTabs, tabOfEngine, SHORTLISTS, SHORTLIST_MAX, shortlistRows, capSystemRows } from '../src/services/voicePicker.ts'

// edgeTts.ts 引用 '../storage/types' (无扩展名), 换成桩
const edgeUrl = new URL('../src/services/edgeTts.ts', import.meta.url).href
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === edgeUrl && specifier === '../storage/types') {
      return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent('export const isTauri = () => false')}` }
    }
    return nextResolve(specifier, context)
  },
})
const { EDGE_VOICES, DEFAULT_EDGE_VOICE } = await import(edgeUrl)
hook.deregister()

const labels = { female: '女声', male: '男声', zh: '中文', us: '美式英语', uk: '英式英语' }

test('avatar: first character, Latin upper-cased', () => {
  assert.equal(avatarOf('晓晓'), '晓')
  assert.equal(avatarOf('aria'), 'A')
  assert.equal(avatarOf(''), '?')
})

test('Edge: every voice lands in one group, names drop the bracketed marks', () => {
  const rows = edgeVoiceRows(EDGE_VOICES, DEFAULT_EDGE_VOICE)
  const all = [...rows.mandarin, ...rows.dialect, ...rows.foreign]
  assert.equal(all.length, EDGE_VOICES.length)
  for (const r of all) {
    assert.doesNotMatch(r.name, /[（）·]/, r.name)
    for (const trait of r.traits) assert.doesNotMatch(trait, /（(默认|推荐)）/)
  }
  const def = all.find(r => r.id === DEFAULT_EDGE_VOICE)
  assert.equal(def.tag, 'default')
  assert.equal(def.name, '曉臻')
  const xiaoxiao = all.find(r => r.id === 'zh-CN-XiaoxiaoNeural')
  assert.deepEqual([xiaoxiao.name, xiaoxiao.tag, xiaoxiao.traits[0]], ['晓晓', 'recommended', '女声温暖'])
  assert.ok(rows.foreign.some(r => r.id === 'en-US-AriaNeural'))
})

test('Kokoro: 103 voices split into female / male / English, recommended starts with the default', () => {
  const rows = kokoroVoiceRows(KOKORO_VOICES, DEFAULT_KOKORO_SID, labels)
  assert.equal(rows.female.length + rows.male.length + rows.english.length, 103)
  assert.equal(rows.english.length, 3)
  assert.equal(rows.recommended[0].id, String(DEFAULT_KOKORO_SID))
  assert.equal(rows.recommended[0].tag, 'default')
  assert.ok(rows.recommended.some(r => r.name === '女声 001' && r.tag === 'recommended'))
  assert.ok(rows.recommended.some(r => r.name === '男声 010'))
  const maple = rows.english.find(r => r.id === '0')
  assert.deepEqual([maple.name, maple.avatar, maple.traits], ['Maple', 'M', ['美式英语', '女声']])
  assert.deepEqual(rows.english.find(r => r.id === '2').traits, ['英式英语', '女声'])
})

test('Kokoro: the sheet opens on the group that holds the current voice', () => {
  const rows = kokoroVoiceRows(KOKORO_VOICES, DEFAULT_KOKORO_SID, labels)
  assert.equal(kokoroGroupOf(DEFAULT_KOKORO_SID, rows), 'recommended')
  assert.equal(kokoroGroupOf(4, rows), 'female')
  assert.equal(kokoroGroupOf(60, rows), 'male')
  assert.equal(kokoroGroupOf(1, rows), 'english')
  assert.equal(kokoroGroupOf(999, rows), 'recommended')
})

test('API voices: grouped by gender, default marked', () => {
  const doubao = cloudVoiceRows(DOUBAO_VOICES, DEFAULT_DOUBAO_VOICE)
  assert.equal(doubao.female.length + doubao.male.length, DOUBAO_VOICES.length)
  assert.equal(doubao.female.find(r => r.id === DEFAULT_DOUBAO_VOICE).tag, 'default')
  const minimax = cloudVoiceRows(MINIMAX_VOICES, 'female-chengshu')
  assert.equal(minimax.male[0].avatar, '温')
})

// ---- 离线分页里的两套引擎 (标准 Kokoro / QwenTTS), 2026-12-11 ----
test('tabs: QwenTTS has no tab of its own, it lives under 离线', () => {
  assert.deepEqual(pickerTabs(true), ['edge', 'local', 'system', 'cloud'])
  assert.deepEqual(pickerTabs(false), ['system'])
  assert.equal(tabOfEngine('qwen'), 'local')
  assert.equal(tabOfEngine('local'), 'local')
  assert.equal(tabOfEngine('cloud'), 'cloud')
})

test('offline: opens on the engine in use, else the installed one, else the standard pack', () => {
  const off = { qwenOffered: true, qwenInstalled: false, packInstalled: false }
  assert.equal(offlineEngineOf('qwen', off), 'qwen')
  assert.equal(offlineEngineOf('local', { ...off, qwenInstalled: true }), 'local')
  assert.equal(offlineEngineOf('edge', { ...off, qwenInstalled: true }), 'qwen')
  assert.equal(offlineEngineOf('edge', { ...off, qwenInstalled: true, packInstalled: true }), 'local')
  assert.equal(offlineEngineOf('edge', off), 'local')
  // not offered on this device: QwenTTS is never picked, even when settings still say qwen
  assert.equal(offlineEngineOf('qwen', { ...off, qwenOffered: false, qwenInstalled: true }), 'local')
})

test('offline: the source dot sits on 离线 for either engine', () => {
  assert.equal(tabOfEngine('qwen'), tabOfEngine('local'))
  assert.notEqual(tabOfEngine('edge'), tabOfEngine('local'))
})

// ---- 6 女 + 6 男 短名单 ----
const allRows = {
  edge: () => Object.values(edgeVoiceRows(EDGE_VOICES, DEFAULT_EDGE_VOICE)).flat(),
  kokoro: () => KOKORO_VOICES.map(v => kokoroVoiceRow(v, DEFAULT_KOKORO_SID, labels)),
  minimax: () => Object.values(cloudVoiceRows(MINIMAX_VOICES, DEFAULT_MINIMAX_VOICE)).flat(),
  doubao: () => Object.values(cloudVoiceRows(DOUBAO_VOICES, DEFAULT_DOUBAO_VOICE)).flat(),
  bailian: () => Object.values(cloudVoiceRows(BAILIAN_VOICES, DEFAULT_BAILIAN_VOICE)).flat(),
}
const defaults = { edge: DEFAULT_EDGE_VOICE, kokoro: String(DEFAULT_KOKORO_SID), minimax: DEFAULT_MINIMAX_VOICE, doubao: DEFAULT_DOUBAO_VOICE, bailian: DEFAULT_BAILIAN_VOICE }

for (const src of Object.keys(allRows)) {
  test(`shortlist ${src}: at most 6 per gender, every id exists with the right gender, default present, no repeats`, () => {
    const rows = allRows[src]()
    const out = shortlistRows(rows, SHORTLISTS[src])
    for (const g of ['female', 'male']) {
      assert.ok(out[g].length >= 1 && out[g].length <= SHORTLIST_MAX, `${src} ${g}: ${out[g].length}`)
      assert.equal(SHORTLISTS[src][g].length, out[g].length, `${src} ${g}: a picked id is missing from the catalogue`)
      assert.ok(out[g].every(r => r.gender === g), `${src} ${g}: wrong gender in list`)
      assert.equal(new Set(out[g].map(r => r.id)).size, out[g].length)
    }
    assert.ok([...out.female, ...out.male].some(r => r.id === defaults[src]), `${src}: default voice is in the list`)
    assert.deepEqual(shortlistRows(rows, SHORTLISTS[src]), out, 'stable')
  })
}

test('shortlist: Chinese-first, recommended voices are in, Cantonese and English only as a tail', () => {
  const edge = shortlistRows(allRows.edge(), SHORTLISTS.edge)
  assert.equal(edge.female[0].id, DEFAULT_EDGE_VOICE)
  assert.ok(edge.female.some(r => r.id === 'zh-CN-XiaoxiaoNeural') && edge.male.some(r => r.id === 'zh-CN-YunxiNeural'))
  for (const g of ['female', 'male']) assert.ok(edge[g].filter(r => /^(zh-HK|en-|ja-)/.test(r.id)).length <= 2)
  const kokoro = shortlistRows(allRows.kokoro(), SHORTLISTS.kokoro)
  assert.deepEqual([kokoro.female[0].id, kokoro.female[1].name], ['50', '女声 001'])
  assert.ok(kokoro.male.some(r => r.name === '男声 010'))
  assert.equal(kokoro.male.filter(r => r.traits[0] !== '中文').length, 0)
})

test('shortlist: a saved voice outside the list stays visible as an extra top row of its gender', () => {
  const rows = allRows.kokoro()
  const out = shortlistRows(rows, SHORTLISTS.kokoro, '90')
  assert.equal(out.male[0].id, '90')
  assert.equal(out.male.length, SHORTLIST_MAX + 1)
  assert.equal(out.female.length, SHORTLIST_MAX)
  assert.equal(shortlistRows(rows, SHORTLISTS.kokoro, '59').male.length, SHORTLIST_MAX, 'already listed: no duplicate')
  assert.equal(shortlistRows(rows, SHORTLISTS.kokoro, 'my-cloned-voice').male.length, SHORTLIST_MAX, 'custom ids are not catalogue rows')
})

test('system voices: no gender from the OS, at most 12, the chosen one is kept', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: `v${i}`, name: `v${i}`, traits: [], avatar: 'V' }))
  assert.equal(capSystemRows(rows, '').length, 12)
  assert.ok(capSystemRows(rows, 'v25').some(r => r.id === 'v25'))
  assert.equal(capSystemRows(rows, 'v25').length, 12)
  assert.equal(capSystemRows(rows.slice(0, 5), 'v1').length, 5)
})
