// 音色目录契约: Edge 在线音色
// 运行: node --experimental-strip-types --test scripts/test-voice-catalog.mjs
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'


// edgeTts.ts 引用 '../storage/types' (无扩展名, Node 无法直接解析), 这里替换成桩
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

// 改动前的音色列表: 用户设置里可能存了这些 id, 不能删
const LEGACY_EDGE_IDS = [
  'zh-CN-XiaoxiaoNeural', 'zh-CN-YunxiNeural', 'zh-CN-YunjianNeural', 'zh-CN-XiaoyiNeural',
  'zh-CN-YunyangNeural', 'zh-CN-YunxiaNeural', 'zh-CN-liaoning-XiaobeiNeural', 'zh-CN-shaanxi-XiaoniNeural',
  'zh-TW-HsiaoChenNeural', 'zh-HK-HiuMaanNeural', 'en-US-AriaNeural', 'en-US-AndrewNeural', 'ja-JP-NanamiNeural',
]

test('Edge: id 唯一, 默认音色存在, 旧 id 全部保留', () => {
  const ids = EDGE_VOICES.map(v => v.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(DEFAULT_EDGE_VOICE, 'zh-TW-HsiaoChenNeural')
  assert.ok(ids.includes(DEFAULT_EDGE_VOICE))
  for (const id of LEGACY_EDGE_IDS) assert.ok(ids.includes(id), `missing legacy voice ${id}`)
})

test('Edge: 字段合法, 中文音色在前', () => {
  for (const v of EDGE_VOICES) {
    assert.match(v.id, /^[a-z]{2}-[A-Z]{2}(-[a-z]+)?-[A-Za-z]+Neural$/)
    assert.ok(v.label.trim().length > 0, v.id)
    if (v.gender) assert.ok(['female', 'male'].includes(v.gender), v.id)
    if (v.group) assert.ok(['mandarin', 'dialect', 'foreign'].includes(v.group), v.id)
    assert.equal(v.group === 'foreign', !v.id.startsWith('zh-'), v.id)
  }
  const firstForeign = EDGE_VOICES.findIndex(v => !v.id.startsWith('zh-'))
  assert.ok(EDGE_VOICES.slice(firstForeign).every(v => !v.id.startsWith('zh-')))
  assert.ok(EDGE_VOICES.find(v => v.id === DEFAULT_EDGE_VOICE).recommended)
})
