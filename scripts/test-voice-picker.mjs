// App 音色选择面板的列表数据 (src/services/voicePicker.ts): 名字 / 特点 / 头像字 / 分组
// 运行: node --experimental-strip-types --test scripts/test-voice-picker.mjs
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

import { BAILIAN_VOICES, DOUBAO_VOICES, MINIMAX_VOICES, DEFAULT_BAILIAN_VOICE, DEFAULT_DOUBAO_VOICE, DEFAULT_MINIMAX_VOICE } from '../src/services/cloudTts.ts'
import { OFFLINE_CACHE_MINUTES, clampCacheMinutes, offlineCacheLabel, offlineVoiceLimit, OFFLINE_VOICES, OFFLINE_VOICE_VISIBLE_PER_GENDER, offlineVoiceGroups, offlineVoiceOf, visibleOfflineVoices } from '../src/services/offlineVoices.ts'
import { avatarOf, cloudVoiceRows, edgeVoiceRows, pickerTabs, tabOfEngine, SHORTLISTS, SHORTLIST_MAX, shortlistRows, capSystemRows } from '../src/services/voicePicker.ts'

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

test('API voices: grouped by gender, default marked', () => {
  const doubao = cloudVoiceRows(DOUBAO_VOICES, DEFAULT_DOUBAO_VOICE)
  assert.equal(doubao.female.length + doubao.male.length, DOUBAO_VOICES.length)
  assert.equal(doubao.female.find(r => r.id === DEFAULT_DOUBAO_VOICE).tag, 'default')
  const minimax = cloudVoiceRows(MINIMAX_VOICES, 'female-chengshu')
  assert.equal(minimax.male[0].avatar, '温')
})

// ---- 离线分页只有本机语音 QwenTTS (Kokoro 已去掉, 2026-12-11) ----
test('tabs: QwenTTS has no tab of its own, it is the 离线 page', () => {
  assert.deepEqual(pickerTabs(true), ['edge', 'local', 'system', 'cloud'])
  assert.deepEqual(pickerTabs(false), ['system'])
  assert.equal(tabOfEngine('qwen'), 'local')
  assert.equal(tabOfEngine('cloud'), 'cloud')
  assert.notEqual(tabOfEngine('edge'), tabOfEngine('qwen'))
})

// ---- 6 女 + 6 男 短名单 ----
const allRows = {
  edge: () => Object.values(edgeVoiceRows(EDGE_VOICES, DEFAULT_EDGE_VOICE)).flat(),
  minimax: () => Object.values(cloudVoiceRows(MINIMAX_VOICES, DEFAULT_MINIMAX_VOICE)).flat(),
  doubao: () => Object.values(cloudVoiceRows(DOUBAO_VOICES, DEFAULT_DOUBAO_VOICE)).flat(),
  bailian: () => Object.values(cloudVoiceRows(BAILIAN_VOICES, DEFAULT_BAILIAN_VOICE)).flat(),
}
const defaults = { edge: DEFAULT_EDGE_VOICE, minimax: DEFAULT_MINIMAX_VOICE, doubao: DEFAULT_DOUBAO_VOICE, bailian: DEFAULT_BAILIAN_VOICE }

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
})

test('shortlist: a saved voice outside the list stays visible as an extra top row of its gender', () => {
  const rows = allRows.edge()
  const extra = rows.find(r => r.gender === 'male' && !SHORTLISTS.edge.male.includes(r.id))
  const out = shortlistRows(rows, SHORTLISTS.edge, extra.id)
  assert.equal(out.male[0].id, extra.id)
  assert.equal(out.male.length, SHORTLIST_MAX + 1)
  assert.equal(out.female.length, SHORTLIST_MAX)
  assert.equal(shortlistRows(rows, SHORTLISTS.edge, SHORTLISTS.edge.male[1]).male.length, SHORTLIST_MAX, 'already listed: no duplicate')
  assert.equal(shortlistRows(rows, SHORTLISTS.edge, 'my-cloned-voice').male.length, SHORTLIST_MAX, 'custom ids are not catalogue rows')
})

test('system voices: no gender from the OS, at most 12, the chosen one is kept', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: `v${i}`, name: `v${i}`, traits: [], avatar: 'V' }))
  assert.equal(capSystemRows(rows, '').length, 12)
  assert.ok(capSystemRows(rows, 'v25').some(r => r.id === 'v25'))
  assert.equal(capSystemRows(rows, 'v25').length, 12)
  assert.equal(capSystemRows(rows.slice(0, 5), 'v1').length, 5)
})

// ---- 离线语音的音色目录 (services/offlineVoices.ts): 面板按目录列出, 不写死女声 / 男声 ----
test('offline voices: the built-in catalogue has one default per gender and at least one voice per gender', () => {
  for (const gender of ['female', 'male']) assert.equal(OFFLINE_VOICES.filter(v => v.gender === gender && v.default).length, 1, gender)
  // 不认识的 id 用女声的默认音色
  assert.equal(offlineVoiceOf('someone-else').id, 'zh_female')
  assert.equal(new Set(OFFLINE_VOICES.map(v => v.id)).size, OFFLINE_VOICES.length)
  const groups = offlineVoiceGroups()
  assert.ok(groups.female.length >= 1 && groups.male.length >= 1)
  assert.ok(OFFLINE_VOICES.every(v => v.nameKey))
})

test('offline voices: grouped by gender, default first; three shown until More, the current voice always shown', () => {
  const many = Array.from({ length: 17 }, (_, i) => ({ id: `v${i}`, gender: i % 2 ? 'male' : 'female', nameKey: `n${i}`, descKey: `d${i}`, ...(i === 8 ? { default: true } : {}) }))
  const groups = offlineVoiceGroups(many)
  assert.equal(groups.female.length, 9)
  assert.equal(groups.male.length, 8)
  assert.equal(groups.female[0].id, 'v8')
  assert.ok(groups.female.every(v => v.gender === 'female') && groups.male.every(v => v.gender === 'male'))
  // 2026-12-12 用户: 默认展示男女各 3 个, 点更多看到其余
  assert.equal(OFFLINE_VOICE_VISIBLE_PER_GENDER, 3)
  assert.deepEqual(visibleOfflineVoices(groups.male, 'v1').map(v => v.id), ['v1', 'v3', 'v5'])
  assert.deepEqual(visibleOfflineVoices(groups.male, 'v13').map(v => v.id), ['v1', 'v3', 'v5', 'v13'])
  // 真实目录: 每种性别都多于 3 个, 默认音色在最前
  const real = offlineVoiceGroups()
  assert.ok(real.female.length > 3 && real.male.length > 3)
  // 2026-12-12 用户: 默认普通话女声 / 男声, 其后是早先的「女声」「男声」
  assert.deepEqual(real.female.slice(0, 3).map(v => v.id), ['zh_female', 'female', 'serena'])
  assert.deepEqual(real.male.slice(0, 3).map(v => v.id), ['zh_male', 'male', 'uncle_fu'])
})

test('offline voices: a saved id the catalogue does not know reads with the default voice', () => {
  const voices = [{ id: 'a', gender: 'male', nameKey: 'a' }, { id: 'b', gender: 'female', nameKey: 'b' }, { id: 'c', gender: 'female', nameKey: 'c', default: true }]
  assert.equal(offlineVoiceOf('a', voices).id, 'a')
  assert.equal(offlineVoiceOf('gone', voices).id, 'c')
  assert.equal(offlineVoiceOf('gone', voices.slice(0, 2)).id, 'b', 'no default marked: the first female voice')
  assert.equal(offlineVoiceOf('gone', voices.slice(0, 1)).id, 'a')
  assert.equal(offlineVoiceOf('').id, 'zh_female')
  assert.equal(offlineVoiceOf('male').id, 'male')
})

// 2026-12-12 用户: 离线可以自己设置提前缓存多久 (预设之外可以手动输入)
test('offline voices: cache-ahead presets plus a custom value clamped to 1–180 minutes', () => {
  assert.deepEqual([...OFFLINE_CACHE_MINUTES], [5, 15, 30, 60])
  assert.equal(clampCacheMinutes('45'), 45)
  assert.equal(clampCacheMinutes(' 7.6 '), 8)
  assert.equal(clampCacheMinutes(0), 1)
  assert.equal(clampCacheMinutes('600'), 180)
  assert.equal(clampCacheMinutes(''), null)
  assert.equal(clampCacheMinutes('abc'), null)
  const tr = (key, p) => `${key}:${p.n}`
  assert.equal(offlineCacheLabel(30, tr), 'tts.offlineCacheMinutes:30')
  assert.equal(offlineCacheLabel(60, tr), 'tts.offlineCacheHours:1')
})

// 2026-12-12 回顾: 只读一种语言的音色 (默认的普通话音色、各语言的社区音色) 标出来, 读别的语言时会换成别的音色
test('offline voices: voices that read only one language say so', () => {
  const tr = (key, p) => key === 'localVoice.onlyReads' ? `只读${p.lang}` : key === 'localVoice.langName.zh' ? '中文' : key === 'localVoice.langName.de' ? '德文' : key
  const byId = id => OFFLINE_VOICES.find(v => v.id === id)
  assert.equal(offlineVoiceLimit(byId('zh_female'), tr), '只读中文')
  assert.equal(offlineVoiceLimit(byId('de_male'), tr), '只读德文')
  assert.equal(offlineVoiceLimit(byId('serena'), tr), '')
  assert.equal(offlineVoiceLimit(byId('female'), tr), '')
})
