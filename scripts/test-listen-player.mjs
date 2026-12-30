// 听书管线契约: 分块 / 块内时刻 / 静音裁剪与响度 / 停顿排期 (纯函数),
// 预取的顺序 / 并发 / 退回 (假引擎), 以及 ListenPlayer 整体 (假 AudioContext + 加速时钟 + 假系统语音)
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import {
  speechWeight, nextChunkSize, planChunks, chunkText, makeChunk, sentenceOffsets, analyzeSpeech, trimAndFade,
  chunkGain, gapSeconds, nextStartTime, endsSentence, CHUNK_PROFILES, PAUSE_SECONDS, TARGET_RMS,
  chunkWeight, estimateSeconds, MIN_CHUNK,
} from '../src/services/listenPlan.ts'
import { ChunkPrefetcher, SentenceSource, MarkTicker, FeedError } from '../src/services/audioQueue.ts'

const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))
const S = (key, text, extra = {}) => ({ key, text, ...extra })
/** n 个汉字的句子 */
const zh = (n, end = '。') => '字'.repeat(n - 1) + end

// ================= 纯函数 =================

test('朗读量: 汉字 1, 西文字母 0.35, 标点记停顿', () => {
  assert.equal(speechWeight('你好'), 2)
  assert.equal(speechWeight('你好。'), 3)
  assert.equal(speechWeight('你，好'), 2.6)
  assert.ok(Math.abs(speechWeight('hello') - 1.75) < 1e-9)
  assert.equal(speechWeight('  '), 0)
})

test('句末判断: 允许后随右引号, 逗号软切的半句不算', () => {
  assert.ok(endsSentence('他说：“走吧。”'))
  assert.ok(endsSentence('Done.'))
  assert.ok(!endsSentence('然而，'))
  assert.ok(!endsSentence('第一章 风起'))
})

test('首块约一句, 尽快出声', () => {
  const p = CHUNK_PROFILES.edge // firstMax 60
  const pending = [S('a', zh(40)), S('b', zh(40)), S('c', zh(40))]
  assert.equal(nextChunkSize(pending, p, 0, true), 1)
  // 两句短句合起来仍在首块上限内
  assert.equal(nextChunkSize([S('a', zh(20)), S('b', zh(20)), S('c', zh(40))], p, 0, true), 2)
  // 单句超过上限也整句成块, 不在句内切
  assert.equal(nextChunkSize([S('a', zh(150)), S('b', zh(5))], p, 0, true), 1)
})

test('章节末必断, 段末且够长时断, 短段与后文合并; 每块至少 20 字 (段末、章末也不例外)', () => {
  const p = CHUNK_PROFILES.edge
  assert.equal(nextChunkSize([S('a', zh(24), { sectionEnd: true }), S('b', zh(10))], p, 1, true), 1)
  assert.equal(nextChunkSize([S('a', zh(40), { paragraphEnd: true }), S('b', zh(10))], p, 1, true), 1)
  // 一句一段的短对话: 合并到 minParagraph 以上再断
  const dialog = [S('a', '“嗯。”', { paragraphEnd: true }), S('b', '“走吧。”', { paragraphEnd: true }), S('c', zh(20), { paragraphEnd: true })]
  assert.equal(nextChunkSize(dialog, p, 1, true), 3)
  // 首块遇段末就断, 但先凑够 20 字
  assert.equal(nextChunkSize(dialog, p, 0, true), 3)
  assert.equal(nextChunkSize([S('a', zh(22), { paragraphEnd: true }), S('b', zh(10))], p, 0, true), 1)
  // 2026-12-12 用户: 不到 20 字的章名 / 短句不单独成块, 带上后面的句子 (跨章也一样)
  for (const profile of [CHUNK_PROFILES.edge, CHUNK_PROFILES.qwenPhone, CHUNK_PROFILES.qwen]) {
    assert.equal(nextChunkSize([S('t', '第二卷', { sectionEnd: true, paragraphEnd: true }), S('a', zh(30)), S('b', zh(30))], profile, 3, true) >= 2, true)
    assert.equal(nextChunkSize([S('a', '是的。', { paragraphEnd: true }), S('b', zh(25), { paragraphEnd: true })], profile, 0, true), 2)
  }
  // 全书最后一块可以短
  assert.equal(nextChunkSize([S('a', '完。')], p, 5, true), 1)
})

test('在线引擎以整段为块: 段末断; 超长段在句末断, 逗号软切的半句后面不断', () => {
  const p = CHUNK_PROFILES.edge // target 500, max 600
  const para = [S('a', zh(150)), S('b', zh(150)), S('c', zh(150), { paragraphEnd: true }), S('d', zh(30))]
  assert.equal(nextChunkSize(para, p, 1, true), 3, '整段在上限内: 一直读到段末')
  const long = [S('a', zh(250)), S('b', zh(250)), S('c', zh(250)), S('d', zh(60), { paragraphEnd: true })]
  assert.equal(nextChunkSize(long, p, 1, true), 2, '段末超出上限: 在达到目标的那句后断')
  const soft = [S('a', zh(260)), S('b', '字'.repeat(249) + '，'), S('c', zh(80)), S('d', zh(250))]
  assert.equal(nextChunkSize(soft, p, 1, true), 3, '逗号软切的半句后面不断, 延到句末')
})

test('句子不够决定时要求读入更多, 读完时整批交付', () => {
  const p = CHUNK_PROFILES.edge
  assert.equal(nextChunkSize([S('a', zh(20)), S('b', zh(20))], p, 1, false), 0)
  assert.equal(nextChunkSize([S('a', zh(20)), S('b', zh(20))], p, 1, true), 2)
  assert.equal(nextChunkSize([S('a', zh(260)), S('b', zh(260))], p, 1, false), 0, '达到目标后还要看段末在不在上限内')
  assert.equal(nextChunkSize([], p, 1, true), 0)
})

test('手机本机语音: 首块 40–60 字 (分得出几组 20 字以上的句子组), 之后逐块放大, 稳定后一块 25–40 秒且至少 4 句', () => {
  const p = CHUNK_PROFILES.qwenPhone
  // 每句约 4 秒, 三句一段
  const sentences = Array.from({ length: 120 }, (_, i) => S(`k${i}`, zh(18), { paragraphEnd: i % 3 === 2 }))
  const chunks = planChunks(sentences, p)
  const secs = chunks.map(c => estimateSeconds(chunkWeight(c), 1))
  const firstWeight = chunks[0].weights.reduce((x, y) => x + y, 0)
  // 按整句取: 落在「60 字减一句」到 60 字之间, 至少分得出 2 组 20 字以上的句子组
  assert.ok(firstWeight >= 2 * MIN_CHUNK && firstWeight <= p.firstMax && secs[0] <= 15, `首块 ${chunks[0].keys.length} 句 ${firstWeight} 字 ${secs[0]} 秒`)
  // 起播后逐块变长, 每块不超过上一块的 1.3 倍 (多出的部分在上一块播放期间合成得完; 按整句取整, 相邻两块可能一样长)
  for (let i = 1; i < 6; i++) assert.ok(secs[i] >= secs[i - 1] && secs[i] <= secs[i - 1] * 1.3 + 4.5, `第 ${i} 块 ${secs[i]} 秒`)
  assert.ok(secs[5] > secs[0] * 2, '几块之后明显变长')
  for (const [i, c] of chunks.entries()) {
    if (i < 7 || i === chunks.length - 1) continue
    assert.ok(secs[i] >= 25 && secs[i] <= 40, `第 ${i} 块 ${secs[i]} 秒`)
    assert.ok(c.keys.length >= 4, `第 ${i} 块只有 ${c.keys.length} 句`)
  }
  // 长句: 达到目标后仍凑够 4 句 (不超过上限)
  const long = Array.from({ length: 6 }, (_, i) => S(`l${i}`, zh(40)))
  assert.equal(nextChunkSize(long, p, 9, true), 4)
  // 句子更长时上限优先: 不为凑句数超过 40 秒
  const longer = Array.from({ length: 6 }, (_, i) => S(`m${i}`, zh(70)))
  assert.equal(nextChunkSize(longer, p, 9, true), 2)
  // 章节末照样必断
  assert.equal(nextChunkSize([S('a', zh(20), { sectionEnd: true }), S('b', zh(20))], p, 9, true), 1)
})

test('planChunks 不丢句不重复, 每块 20 字到上限之间 (单句超长、最后一块除外), 章节末只在块尾 (不够 20 字时带上下一章开头)', () => {
  const sentences = []
  for (let i = 0; i < 200; i++) {
    sentences.push(S(`k${i}`, zh(5 + (i * 37) % 80), { paragraphEnd: i % 4 === 3, sectionEnd: i % 50 === 49 }))
  }
  for (const profile of Object.values(CHUNK_PROFILES)) {
    const chunks = planChunks(sentences, profile)
    assert.deepEqual(chunks.flatMap(c => c.keys), sentences.map(s => s.key))
    chunks.forEach((c, i) => {
      const w = c.weights.reduce((a, b) => a + b, 0)
      const cap = i === 0 ? profile.firstMax : profile.max
      // 超过上限只有一种情况: 最后一句之前还不够 20 字
      if (c.keys.length > 1 && w > cap) assert.ok(w - c.weights.at(-1) < MIN_CHUNK, `chunk ${i} too long: ${w}`)
      if (i < chunks.length - 1) assert.ok(w >= MIN_CHUNK, `chunk ${i} too short: ${w}`)
      // 章末之后还在同一块的, 只能是因为章末前不够 20 字
      c.sentences.slice(0, -1).forEach((s, k) => assert.ok(!s.sectionEnd || c.weights.slice(0, k + 1).reduce((a, b) => a + b, 0) < MIN_CHUNK, 'sectionEnd 只能在块尾'))
    })
  }
  // 离线语音每块不超过 200 字
  for (const name of ['qwen', 'qwenPhone', 'local']) assert.ok(CHUNK_PROFILES[name].max <= 200, name)
})

test('合成文本: 中文不加空格, 西文加空格, 无标点标题补句号', () => {
  assert.equal(chunkText([S('a', '第一章 风起', { paragraphEnd: true }), S('b', '夜色很深。')]), '第一章 风起。夜色很深。')
  assert.equal(chunkText([S('a', 'Chapter One', { paragraphEnd: true }), S('b', 'It was dark.')]), 'Chapter One. It was dark.')
  assert.equal(chunkText([S('a', '他说：“走。”'), S('b', '我没动。')]), '他说：“走。”我没动。')
  const c = makeChunk([S('a', zh(5)), S('b', zh(5), { paragraphEnd: true })])
  assert.equal(c.pause, 'paragraph')
  assert.equal(makeChunk([S('a', '然而，')]).pause, 'clause')
  assert.equal(makeChunk([S('a', zh(3), { sectionEnd: true, paragraphEnd: true })]).pause, 'section')
})

test('块内逐句时刻: 第一句在 0, 按朗读量占比分配', () => {
  assert.deepEqual(sentenceOffsets([10, 30, 60], 10), [0, 1, 4])
  assert.deepEqual(sentenceOffsets([5], 3), [0])
  assert.deepEqual(sentenceOffsets([0, 0], 4), [0, 2])
})

test('静音裁剪: 去掉两端静音, 留少量余量; 全静音原样保留', () => {
  const sr = 1000
  const samples = new Float32Array(3000) // 0–1s 静音, 1–2s 有声, 2–3s 静音
  for (let i = 1000; i < 2000; i++) samples[i] = (i % 2 ? 0.3 : -0.3)
  samples[100] = 0.0005 // 底噪不算有声
  const st = analyzeSpeech(samples, sr, { leadMs: 20, tailMs: 60 })
  assert.equal(st.start, 980)
  assert.equal(st.end, 2060)
  assert.ok(Math.abs(st.peak - 0.3) < 1e-6)
  assert.ok(Math.abs(st.activeRms - 0.3) < 1e-6)
  const silent = analyzeSpeech(new Float32Array(500), sr)
  assert.deepEqual([silent.start, silent.end, silent.activeRms], [0, 500, 0])
})

test('句间停顿不拉低响度估计', () => {
  const sr = 1000
  const samples = new Float32Array(3000)
  for (let i = 0; i < 1000; i++) samples[i] = 0.2 * (i % 2 ? 1 : -1)
  for (let i = 2000; i < 3000; i++) samples[i] = 0.2 * (i % 2 ? 1 : -1)
  const st = analyzeSpeech(samples, sr)
  assert.ok(Math.abs(st.activeRms - 0.2) < 1e-6)
})

test('截取并淡入淡出: 两端为 0, 中段不变', () => {
  const samples = new Float32Array(100).fill(1)
  const out = trimAndFade(samples, 10, 90, 10)
  assert.equal(out.length, 80)
  assert.equal(out[0], 0)
  assert.equal(out[79], 0)
  assert.ok(Math.abs(out[5] - 0.5) < 1e-6)
  assert.equal(out[40], 1)
  // 原数组不被改动
  assert.equal(samples[10], 1)
  // 极短的块: 淡入淡出不超过一半
  assert.deepEqual(Array.from(trimAndFade(new Float32Array(4).fill(1), 0, 4, 10)), [0, 0.5, 0.5, 0])
})

test('响度: 拉到目标值, 限幅, 与上一块折中, 不削波', () => {
  assert.ok(Math.abs(chunkGain({ activeRms: TARGET_RMS / 2, peak: 0.2 }, null) - 2) < 1e-9)
  assert.equal(chunkGain({ activeRms: 0.001, peak: 0.01 }, null), 2.5)
  assert.equal(chunkGain({ activeRms: 0, peak: 0 }, null), 1)
  assert.ok(Math.abs(chunkGain({ activeRms: TARGET_RMS, peak: 0.3 }, 2) - 1.5) < 1e-9)
  assert.ok(Math.abs(chunkGain({ activeRms: 0.02, peak: 0.9 }, null) - 0.98 / 0.9) < 1e-9)
})

test('块间停顿: 句 < 段 < 章, 倍速越快越短; 时间线空时立即开始', () => {
  assert.ok(gapSeconds('clause', 1) < gapSeconds('sentence', 1))
  assert.ok(gapSeconds('sentence', 1) < gapSeconds('paragraph', 1))
  assert.ok(gapSeconds('paragraph', 1) < gapSeconds('section', 1))
  assert.equal(gapSeconds('paragraph', 2), PAUSE_SECONDS.paragraph / 2)
  assert.equal(gapSeconds('paragraph', 0.5), PAUSE_SECONDS.paragraph / 0.75)
  assert.equal(gapSeconds(null, 1), 0)
  assert.equal(nextStartTime(10, 12, 0.4), 12.4)
  assert.equal(nextStartTime(10, 5, 0.4), 10.05)
})

// ================= 预取 =================

function makeFeed(sentences, delay = 0) {
  let i = 0
  let calls = 0
  let concurrent = 0
  const feed = {
    maxConcurrent: 0,
    get calls() { return calls },
    async next() {
      calls++
      concurrent++
      feed.maxConcurrent = Math.max(feed.maxConcurrent, concurrent)
      if (delay) await tick(delay)
      concurrent--
      return i < sentences.length ? sentences[i++] : null
    },
  }
  return feed
}

function book(n, opts = {}) {
  const out = []
  for (let i = 0; i < n; i++) {
    out.push(S(`s${i}`, zh(opts.len ? opts.len(i) : 8 + (i * 13) % 30), {
      paragraphEnd: i % 3 === 2, sectionEnd: opts.section ? i % opts.section === opts.section - 1 : false,
    }))
  }
  return out
}

function controlled() {
  const calls = []
  let inFlight = 0
  const ctl = {
    calls, maxInFlight: 0,
    synth: chunk => new Promise((resolve, reject) => {
      inFlight++
      ctl.maxInFlight = Math.max(ctl.maxInFlight, inFlight)
      calls.push({ chunk, resolve: () => { inFlight--; resolve({ seconds: 5, chunk }) }, reject: e => { inFlight--; reject(e) } })
    }),
  }
  return ctl
}

test('预取: 按序交付, 并发受限, 缓冲够了就停', async () => {
  const sentences = book(60)
  const ctl = controlled()
  const pf = new ChunkPrefetcher({
    source: new SentenceSource(makeFeed(sentences, 1)), profile: CHUNK_PROFILES.edge,
    concurrency: 2, lookaheadSeconds: 12, maxChunks: 8, rate: 1,
    synth: ctl.synth, seconds: r => r.seconds,
  })
  pf.start()
  await tick(60)
  assert.equal(ctl.calls.length, 2, '并发 2')
  // 后一块先完成: 仍按顺序交付
  ctl.calls[1].resolve()
  const first = pf.take()
  await tick(5)
  ctl.calls[0].resolve()
  const a = await first
  const b = await pf.take()
  assert.equal(a.chunk, ctl.calls[0].chunk)
  assert.equal(b.chunk, ctl.calls[1].chunk)
  assert.ok(ctl.maxInFlight <= 2)
  // 缓冲 (估算 + 实际) 达到 12 秒后不再开新块
  await tick(60)
  for (const c of ctl.calls.slice(2)) c.resolve()
  await tick(60)
  assert.ok(pf.bufferedSeconds() >= 12)
  const started = pf.started
  await tick(60)
  assert.equal(pf.started, started)
  // 全部取完, 句子不丢不重
  const got = [...a.chunk.keys, ...b.chunk.keys]
  const pump = setInterval(() => ctl.calls.forEach(c => c.resolve()), 2)
  for (let item = await pf.take(); item; item = await pf.take()) got.push(...item.chunk.keys)
  clearInterval(pump)
  assert.deepEqual(got, sentences.map(s => s.key))
})

test('预取: drain 收回未交付的句子并按序退回, 迟到的结果被丢弃', async () => {
  const sentences = book(40)
  const source = new SentenceSource(makeFeed(sentences, 1))
  const ctl = controlled()
  const pf = new ChunkPrefetcher({
    source, profile: CHUNK_PROFILES.local, concurrency: 1, lookaheadSeconds: 30, maxChunks: 4, rate: 1,
    synth: ctl.synth, seconds: r => r.seconds,
  })
  pf.start()
  await tick(40)
  ctl.calls[0].resolve()
  const first = await pf.take()
  await tick(20)
  const back = pf.drain()
  ctl.calls.forEach(c => c.resolve())
  assert.equal(await pf.take(), null)
  source.unshift(back)
  // 新的读者从第一块之后接着读, 顺序完整
  const rest = []
  for (let s = await source.next(() => false); s; s = await source.next(() => false)) rest.push(s.key)
  assert.deepEqual([...first.chunk.keys, ...rest], sentences.map(s => s.key))
})

// 2026-12-12 用户: 离线可设置提前缓存 (最多 1 小时), 缓存太久内存顶不住, 要放到硬盘上
test('预取 (提前缓存): 远处的块只合成进缓存不占内存, 播到附近再取回 (不占引擎), 内存里的块有上限', async () => {
  const sentences = book(400)
  const engine = [] // 占引擎的调用: 合成留内存 / 只进缓存
  const loads = [] // 从缓存取回
  const cached = new Set()
  let engineBusy = 0, maxBusy = 0
  const busy = async (ms, fn) => { engineBusy++; maxBusy = Math.max(maxBusy, engineBusy); await tick(ms); engineBusy--; return fn() }
  const pf = new ChunkPrefetcher({
    source: new SentenceSource(makeFeed(sentences, 1)), profile: CHUNK_PROFILES.qwenPhone,
    concurrency: 1, lookaheadSeconds: 40, maxChunks: 6, rate: 1, cacheSeconds: 300,
    seconds: r => r.seconds,
    synth: async chunk => {
      if (cached.has(chunk)) { loads.push(chunk); await tick(1); return { seconds: chunkWeight(chunk) / 4.5, chunk } }
      engine.push({ chunk, keep: true })
      return busy(2, () => ({ seconds: chunkWeight(chunk) / 4.5, chunk }))
    },
    warm: async chunk => {
      engine.push({ chunk, keep: false })
      return busy(2, () => { cached.add(chunk); return chunkWeight(chunk) / 4.5 })
    },
  })
  pf.start()
  for (let i = 0; i < 400 && pf.growing; i++) await tick(3)
  // 攒到 300 秒左右停下; 40 秒以内的留在内存, 之后的只进缓存
  const total = pf.bufferedSeconds()
  assert.ok(total >= 300 && total < 340, `攒了 ${total.toFixed(0)} 秒`)
  assert.ok(engine.some(c => c.keep) && engine.some(c => !c.keep), '近处合成进内存、远处只进缓存')
  assert.ok(pf.readySeconds() <= 40 + 40, `内存里 ${pf.readySeconds().toFixed(0)} 秒`)
  assert.equal(maxBusy, 1, '引擎上一次一块')
  // 往后播: 远处的块进入 40 秒以内时从缓存取回, 不再占引擎合成
  const before = engine.length
  const order = []
  for (let i = 0; i < 12; i++) {
    const item = await pf.take()
    order.push(...item.chunk.keys)
  }
  assert.ok(loads.length >= 3, `取回 ${loads.length} 块`)
  for (const c of loads) assert.equal(engine.filter(e => e.chunk === c).length, 1, '取回的块只合成过一次 (进缓存)')
  await tick(20)
  assert.ok(engine.length > before, `取走后接着往后缓存 ${before} -> ${engine.length}, 剩 ${pf.bufferedSeconds().toFixed(0)} 秒`)
  assert.deepEqual(order, sentences.slice(0, order.length).map(s => s.key), '按顺序交付')
  pf.cancel()
})

test('句子源: 读取串行; 作废的读者读到的句子留给下一个读者', async () => {
  const sentences = book(5)
  const feed = makeFeed(sentences, 5)
  const source = new SentenceSource(feed)
  let stale = false
  const old = source.next(() => stale)
  const fresh = source.next(() => false)
  stale = true
  assert.equal(await old, undefined)
  assert.equal((await fresh).key, 's0')
  assert.equal(feed.maxConcurrent, 1)
  source.unshift([S('x', 'x')])
  assert.equal((await source.next(() => false)).key, 'x')
  assert.equal((await source.next(() => false)).key, 's1')
})

test('预取: feed 出错时先交付之前的块, 再抛 FeedError', async () => {
  let i = 0
  const feed = { async next() { if (i < 3) return S(`s${i++}`, zh(10), { paragraphEnd: true }); throw new Error('chapter broken') } }
  const pf = new ChunkPrefetcher({
    source: new SentenceSource(feed), profile: CHUNK_PROFILES.edge, concurrency: 2, lookaheadSeconds: 60, maxChunks: 8, rate: 1,
    synth: async chunk => ({ seconds: 1, chunk }), seconds: r => r.seconds,
  })
  const keys = []
  await assert.rejects(async () => {
    for (let item = await pf.take(); item; item = await pf.take()) keys.push(...item.chunk.keys)
  }, e => e instanceof FeedError && e.cause.message === 'chapter broken')
  assert.deepEqual(keys, ['s0', 's1', 's2'])
})

test('MarkTicker: 按时钟依次触发, 时钟停住不触发, 撤销某块', async () => {
  let now = 0
  const fired = []
  const ticker = new MarkTicker(k => fired.push(k))
  const clock = () => now
  ticker.add([{ at: 0, key: 'a', clip: 1 }, { at: 0.05, key: 'b', clip: 1 }, { at: 0.1, key: 'c', clip: 2 }], clock)
  assert.deepEqual(fired, ['a'])
  await tick(30)
  assert.deepEqual(fired, ['a'])
  now = 0.06
  await tick(60)
  assert.deepEqual(fired, ['a', 'b'])
  ticker.dropClip(2)
  now = 1
  await tick(30)
  assert.deepEqual(fired, ['a', 'b'])
  ticker.clear()
})

// ================= ListenPlayer (假环境) =================

const SPEED = 50 // 时钟加速: 1 秒音频 = 20ms
const SR = 1000

const env = {
  settings: { ttsEngine: 'edge', ttsRate: 1, edgeVoice: '', ttsVoice: '', qwenVoice: 'female', offlineCacheMinutes: 30 },
  voiceModel: undefined,
  voiceCalls: [],
  voiceCancels: [],
  voiceSeq: 0,
  synth: async text => new Blob([text]),
  notices: [],
  synthCalls: [],
  inFlight: 0,
  maxInFlight: 0,
  decodeFails: false,
  sources: [],
  spoken: [],
  speechQueue: [],
  maxSpeechQueue: 0,
  elementsPlayed: 0,
}
globalThis.__listenEnv = env

class FakeBuffer {
  constructor(channels, length, sampleRate) {
    this.numberOfChannels = channels
    this.length = length
    this.sampleRate = sampleRate
    this.duration = length / sampleRate
    this.data = Array.from({ length: channels }, () => new Float32Array(length))
  }
  getChannelData(c) { return this.data[c] }
}

class FakeAudioContext {
  constructor() {
    this.state = 'running'
    this.base = 0
    this.since = performance.now()
    this.destination = {}
    this.sources = []
    this.timer = setInterval(() => this.poll(), 3)
    this.timer.unref?.()
    env.ctx = this
  }
  get currentTime() {
    return this.base + (this.state === 'running' ? (performance.now() - this.since) / 1000 * SPEED : 0)
  }
  async suspend() { if (this.state === 'running') { this.base = this.currentTime; this.state = 'suspended' } }
  async resume() { if (this.state !== 'running') { this.since = performance.now(); this.state = 'running' } }
  createBuffer(ch, len, sr) { return new FakeBuffer(ch, len, sr) }
  createGain() {
    // 记录自动化: 定时关闭的淡出在总音量上做线性渐弱
    const param = {
      value: 1, ramps: [],
      cancelScheduledValues() { this.ramps.length = 0 },
      setValueAtTime(v) { this.value = v },
      linearRampToValueAtTime(v, at) { this.ramps.push([v, at]) },
    }
    const g = { gain: param, to: null, connect: n => { g.to = n; return n }, disconnect() {} }
    ;(this.gains ??= []).push(g)
    return g
  }
  createBufferSource() {
    const src = {
      buffer: null, onended: null, stopped: false, at: null,
      connect: n => n, disconnect() {},
      start: at => { src.at = at; env.sources.push(src); this.sources.push(src) },
      stop() { src.stopped = true },
    }
    return src
  }
  poll() {
    for (const s of this.sources) {
      if (s.ended || s.stopped || s.at === null) continue
      if (this.currentTime >= s.at + s.buffer.duration) { s.ended = true; s.onended?.() }
    }
  }
  /** 合成的「音频」: 两端各 0.3 秒静音, 中间有声时长 = 朗读量 / 4.5 */
  decodeAudioData(data) {
    const text = new TextDecoder().decode(data)
    if (env.decodeFails) return Promise.reject(new Error('cannot decode'))
    const voiced = Math.round(speechWeight(text) / 4.5 * SR)
    const pad = Math.round(0.3 * SR)
    const buf = new FakeBuffer(1, voiced + 2 * pad, SR)
    const ch = buf.getChannelData(0)
    for (let i = pad; i < pad + voiced; i++) ch[i] = i % 2 ? 0.2 : -0.2
    return Promise.resolve(buf)
  }
}
globalThis.AudioContext = FakeAudioContext

class FakeUtterance {
  constructor(text) { this.text = text; this.rate = 1 }
}
globalThis.SpeechSynthesisUtterance = FakeUtterance
globalThis.speechSynthesis = {
  getVoices: () => [{ name: 'sys', lang: 'zh-CN' }],
  addEventListener() {},
  speak(u) {
    env.speechQueue.push(u)
    env.maxSpeechQueue = Math.max(env.maxSpeechQueue, env.speechQueue.length)
    if (env.speechQueue.length === 1) this.run()
  },
  run() {
    const u = env.speechQueue[0]
    if (!u) return
    setTimeout(() => {
      if (env.speechQueue[0] !== u) return
      u.onstart?.()
      setTimeout(() => {
        if (env.speechQueue[0] !== u) return
        env.speechQueue.shift()
        env.spoken.push(u.text)
        u.onend?.()
        this.run()
      }, 8)
    }, 1)
  },
  cancel() {
    const q = env.speechQueue.splice(0)
    for (const u of q) u.onerror?.({ error: 'canceled' })
  },
  pause() {}, resume() {},
}

class FakeAudio {
  constructor(url) { this.url = url; this.currentTime = 0; this.duration = NaN; this.error = null }
  play() {
    env.elementsPlayed++
    setTimeout(() => { this.onloadedmetadata?.(); this.onplaying?.() }, 1)
    setTimeout(() => { this.currentTime = 1e9; this.onended?.() }, 15)
    return Promise.resolve()
  }
  pause() {}
}
globalThis.Audio = FakeAudio

const fakeSynth = `(text) => {
  const env = globalThis.__listenEnv
  env.synthCalls.push(text)
  env.inFlight++
  env.maxInFlight = Math.max(env.maxInFlight, env.inFlight)
  return Promise.resolve().then(() => env.synth(text)).finally(() => { env.inFlight-- })
}`
const mocks = {
  '../stores/settings': 'export const useSettings = () => globalThis.__listenEnv.settings',
  './toast': 'export const toast = (...args) => { globalThis.__listenEnv.notices.push(args); return () => {} }',
  '../i18n': 'export const t = key => key',
  './edgeTts': `export const edgeAvailable = () => true;
    export const edgePause = () => {}; export const edgeResume = () => {}; export const edgeStop = () => {};
    export const edgeSynthesize = ${fakeSynth};
    export const playAudio = async () => 'end'`,
  // 本机语音模型 (Qwen3-TTS): 状态与合成都走替身, 记录每次请求的参数与取消
  './localLlm.ts': `export const localModel = () => globalThis.__listenEnv.voiceModel;
    export const localVoiceModelId = () => globalThis.__listenEnv.voiceModelId ?? 'qwen3-tts-1.7b-q4';
    export const localVoiceOffered = () => !!globalThis.__listenEnv.voiceModel;
    export const localSpeak = (text, opts) => {
      const env = globalThis.__listenEnv
      const id = ++env.voiceSeq
      opts.onRequest?.(id)
      env.voiceCalls.push({ id, text, model: opts.model, lang: opts.lang, voice: opts.voice, rate: opts.rate })
      return (${fakeSynth})(text)
    };
    // 提前缓存: 同样占引擎, 只回时长
    export const localWarm = (text, opts) => {
      const env = globalThis.__listenEnv
      const id = ++env.voiceSeq
      opts.onRequest?.(id)
      env.voiceCalls.push({ id, text, model: opts.model, lang: opts.lang, voice: opts.voice, rate: opts.rate, warm: true })
      return (${fakeSynth})(text).then(() => text.length / 4.5)
    };
    export const cancelLocalSpeech = id => { globalThis.__listenEnv.voiceCancels.push(id) };
    export const refreshLocalLlm = () => Promise.resolve();
    export const isLocalLlmCrash = () => false`,
}
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (mocks[specifier] && context.parentURL?.includes('/src/services/')) {
      return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}` }
    }
    return nextResolve(specifier, context)
  },
})
const { AheadCache, ListenPlayer } = await import('../src/services/listenPlayer.ts')
const { resetEdgeFailure } = await import('../src/services/tts.ts')
hook.deregister()

function resetEnv(engine = 'edge') {
  resetEdgeFailure()
  Object.assign(env.settings, { ttsEngine: engine, ttsRate: 1 })
  env.synth = async text => new Blob([text])
  env.voiceModel = undefined
  env.voiceCalls.length = 0
  env.voiceCancels.length = 0
  env.notices.length = 0
  env.synthCalls.length = 0
  env.inFlight = 0
  env.maxInFlight = 0
  env.decodeFails = false
  env.sources.length = 0
  env.spoken.length = 0
  env.speechQueue.length = 0
  env.maxSpeechQueue = 0
  env.elementsPlayed = 0
}

function makePlayer(options = {}) {
  const log = { keys: [], ends: [], buffering: [] }
  let resolveEnd
  log.done = new Promise(resolve => { resolveEnd = resolve })
  const player = new ListenPlayer({
    ...options,
    onSentenceStart: k => log.keys.push(k),
    onEnd: (reason, error) => { log.ends.push(reason); resolveEnd({ reason, error }) },
    onBuffering: w => log.buffering.push(w),
  })
  return { player, log }
}

const until = async (cond, ms = 5000) => {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition')
    await tick(5)
  }
}

/** 实际排上时间线的块 (未被撤下) */
const played = () => env.sources.filter(s => !s.stopped)

test('播放器: 全部句子按序出声, 块首尾相接 + 停顿, 读完触发 finished', async () => {
  resetEnv('edge')
  const sentences = book(40, { section: 20 })
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences, 1))
  assert.equal(player.state, 'buffering')
  const end = await log.done
  assert.equal(end.reason, 'finished')
  assert.deepEqual(log.keys, sentences.map(s => s.key))
  assert.equal(player.state, 'idle')
  assert.ok(env.maxInFlight <= 2, `edge 并发 ${env.maxInFlight}`)
  // 合成很快, 不应出现中途缓冲: 只有开头的一次
  assert.deepEqual(log.buffering, [true, false])
  // 每块紧接上一块 + 对应停顿, 块内已裁掉 0.3s 的首尾静音
  const srcs = played()
  for (let i = 1; i < srcs.length; i++) {
    const gap = srcs[i].at - (srcs[i - 1].at + srcs[i - 1].buffer.duration)
    assert.ok(gap > 0.07 && gap < 0.8, `gap ${i}: ${gap}`)
  }
  for (const s of srcs) assert.ok(s.buffer.getChannelData(0)[0] === 0, '淡入从 0 开始')
  // 合成文本覆盖全部句子, 每句恰好一次
  assert.equal(env.synthCalls.join(''), sentences.map(s => s.text).join(''))
})

test('播放器: 合成跟不上时缓冲, 不丢句', async () => {
  resetEnv('edge')
  const sentences = book(20)
  let n = 0
  env.synth = async text => {
    if (++n === 3) await tick(800) // 第 3 块很慢 (≈ 40 秒音频时间)
    return new Blob([text])
  }
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences))
  const end = await log.done
  assert.equal(end.reason, 'finished')
  assert.deepEqual(log.keys, sentences.map(s => s.key))
  assert.ok(log.buffering.length >= 4, `buffering ${log.buffering}`)
  assert.deepEqual(log.buffering.slice(0, 4), [true, false, true, false])
})

// 桌面去掉 Kokoro (2026-12-11): 设置里还存着它时, 有本机语音就用本机语音, 没有就用在线
test('播放器: 设置里还是 Kokoro 时用本机语音串行合成; 这台电脑不提供本机语音时用在线语音', async () => {
  resetEnv('local')
  env.voiceModel = { installed: true, supported: true, crashed: false, speed: 1.9 }
  const sentences = book(30)
  env.synth = async text => { await tick(3); return new Blob([text]) }
  let { player, log } = makePlayer()
  player.play(makeFeed(sentences))
  await log.done
  assert.deepEqual(log.keys, sentences.map(s => s.key))
  assert.equal(env.maxInFlight, 1)
  assert.equal(env.voiceCalls.length, env.synthCalls.length)
  // 首块按分块规则 (一两句, 不足 20 字再带一句)
  assert.equal(env.synthCalls[0], chunkText(planChunks(sentences, CHUNK_PROFILES.qwen)[0].sentences))

  resetEnv('local')
  ;({ player, log } = makePlayer())
  player.play(makeFeed(sentences))
  await log.done
  assert.deepEqual(log.keys, sentences.map(s => s.key))
  assert.equal(env.voiceCalls.length, 0)
  assert.ok(env.synthCalls.length > 0)
})

test('播放器: 本机语音模型逐块串行合成, 带上语言 / 音色 / 语速; 读完后收尾取消不影响已完成的块', async () => {
  resetEnv('qwen')
  env.voiceModel = { installed: true, supported: true, crashed: false, speed: 1.9 }
  Object.assign(env.settings, { qwenVoice: 'male', ttsRate: 1.25 })
  const sentences = book(20)
  env.synth = async text => { await tick(3); return new Blob([text]) }
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences))
  await log.done
  assert.deepEqual(log.keys, sentences.map(s => s.key))
  assert.equal(env.maxInFlight, 1)
  assert.ok(env.voiceCalls.length >= 2)
  // 首块按分块规则 (一两句, 不足 20 字再带一句)
  assert.equal(env.voiceCalls[0].text, chunkText(planChunks(sentences, CHUNK_PROFILES.qwen)[0].sentences))
  for (const call of env.voiceCalls) {
    assert.deepEqual({ model: call.model, lang: call.lang, voice: call.voice, rate: call.rate }, { model: 'qwen3-tts-1.7b-q4', lang: 'zh', voice: 'male', rate: 1.25 })
  }
  // 都合成完了: 收尾时没有还在路上的请求, 什么都不取消
  assert.deepEqual(env.voiceCancels, [])
})

// 2026-12-11 K30: 用本机语音朗读时换音色, 上一轮收尾按「不大于最后一个编号」取消, 把新一轮已排上的段落也取消了, 朗读报失败停下
test('播放器: 本机语音朗读中换设置, 只取消上一轮还没合成完的请求, 新一轮的请求不受影响', async () => {
  resetEnv('qwen')
  env.voiceModel = { installed: true, supported: true, crashed: false, speed: 1.9 }
  const sentences = book(40)
  env.synth = async text => { await tick(6); return new Blob([text]) }
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences))
  while (env.voiceCalls.length < 2) await tick(1)
  const before = env.voiceCalls.map(c => c.id)
  env.settings.qwenVoice = 'male'
  player.invalidate()
  // 换设置的当下就取消, 不等正在合成的那块返回
  assert.ok(env.voiceCancels.length >= 1)
  await log.done
  assert.equal(log.ends.at(-1), 'finished')
  assert.ok(env.voiceCalls.some(c => c.voice === 'male'))
  for (const id of env.voiceCancels) assert.ok(before.includes(id), `取消了新一轮的请求 ${id}`)
})

test('播放器: 电脑上用 0.6B (本机语音引擎库) 时按 4 组同步的分块: 请求带 0.6B 的模型, 稳定后一块至少 4 句', async () => {
  resetEnv('qwen')
  env.voiceModel = { installed: true, supported: true, crashed: false, speed: 1.6 }
  env.voiceModelId = 'qwen3-tts-0.6b-q4'
  const sentences = book(60)
  env.synth = async text => { await tick(3); return new Blob([text]) }
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences))
  await log.done
  delete env.voiceModelId
  assert.deepEqual(log.keys, sentences.map(s => s.key))
  assert.ok(env.voiceCalls.every(c => c.model === 'qwen3-tts-0.6b-q4'))
  // 首块按分块规则 (一两句, 不足 20 字再带一句)
  assert.equal(env.voiceCalls[0].text, chunkText(planChunks(sentences, CHUNK_PROFILES.qwenPhone)[0].sentences))
  // 1.7B 的分块一块最多 110 字; 0.6B 放大后的块要比它长, 库才凑得满 4 组
  assert.ok(env.voiceCalls.some(c => c.text.length > CHUNK_PROFILES.qwen.max), env.voiceCalls.map(c => c.text.length).join(','))
})

// 2026-12-12 用户: 离线合成跟不上时像在线视频那样缓冲 —— 边播边攒, 播空了先攒够一段再放, 不要合成好一块放一块
test('播放器: 本机语音比播放慢时, 播空后先攒够一段再放 (10 秒起, 每次乘 3, 最多 2 分钟), 停顿次数少而不是每块都停', async () => {
  resetEnv('qwen')
  env.voiceModel = { installed: true, supported: true, crashed: false, speed: 0.9 }
  env.voiceModelId = 'qwen3-tts-0.6b-q4'
  const sentences = book(240)
  // 合成速度 = 播放速度的 0.85 倍 (手机发热后): 1 秒音频在假时钟上是 1000 / SPEED 毫秒
  env.synth = async text => { await tick((speechWeight(text) / 4.5 + 0.6) * 1000 / SPEED / 0.85); return new Blob([text]) }
  const stalls = []
  let resolveEnd
  const done = new Promise(resolve => { resolveEnd = resolve })
  const keys = []
  const player = new ListenPlayer({
    onSentenceStart: k => keys.push(k),
    onEnd: reason => resolveEnd(reason),
    onBuffering: w => { if (w) stalls.push({ from: env.ctx.currentTime }); else if (stalls.length) stalls.at(-1).to = env.ctx.currentTime },
  })
  // 缓冲时报出已攒 / 要攒的秒数 (听书面板「正在缓冲 8 / 30 秒」), 播放中报出已提前准备的秒数
  const seen = { rebuffering: null, ahead: 0 }
  const probe = setInterval(() => {
    if (player.rebuffering && !seen.rebuffering) seen.rebuffering = { ...player.rebuffering }
    seen.ahead = Math.max(seen.ahead, player.aheadSeconds)
  }, 2)
  player.play(makeFeed(sentences))
  assert.equal(await done, 'finished')
  clearInterval(probe)
  delete env.voiceModelId
  assert.ok(seen.rebuffering && seen.rebuffering.have < seen.rebuffering.need, JSON.stringify(seen.rebuffering))
  assert.ok(seen.ahead > 0)
  assert.equal(player.rebuffering, null, '缓冲结束后清空')
  assert.deepEqual(keys, sentences.map(s => s.key), '不丢句、不乱序')
  // 起播一次, 之后每次播空都攒够再放: 整本只停几次
  const later = stalls.slice(1)
  assert.ok(later.length >= 1 && later.length <= 4, `停了 ${stalls.length} 次`)
  // 越往后一次攒得越多: 第二次起至少攒 30 秒 (合成 0.85 倍时等待约 30 × 0.15 ÷ 0.85 秒以上, 按假时钟的秒)
  const waits = later.filter(s => s.to !== undefined).map(s => s.to - s.from)
  for (const w of waits.slice(1)) assert.ok(w >= 30 / 0.85 - 30 - 1, `只等了 ${w.toFixed(1)} 秒`)
  assert.ok(waits.every((w, i) => i === 0 || w >= waits[i - 1] - 1), `等待没有逐次变长: ${waits.map(w => w.toFixed(1))}`)
})

test('播放器: 本机语音模型不能用 (没下载 / 实测太慢 / 停用) 时自动走在线语音', async () => {
  for (const model of [undefined, { installed: false, supported: true, crashed: false, speed: null }, { installed: true, supported: true, crashed: false, speed: 0.5 }, { installed: true, supported: true, crashed: true, speed: 2 }]) {
    resetEnv('qwen')
    env.voiceModel = model
    const sentences = book(6)
    const { player, log } = makePlayer()
    player.play(makeFeed(sentences))
    await log.done
    assert.deepEqual(log.keys, sentences.map(s => s.key))
    assert.equal(env.voiceCalls.length, 0, 'on-device voice not used')
    assert.ok(env.synthCalls.length >= 1, 'online voice used instead')
    assert.equal(env.notices.length, 0, 'the fallback is silent')
  }
})

test('播放器: 暂停冻结时间线, 继续后接着读', async () => {
  resetEnv('edge')
  const sentences = book(12)
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences))
  await until(() => log.keys.length >= 2)
  player.pause()
  assert.equal(player.state, 'paused')
  await tick(20)
  assert.equal(env.ctx.state, 'suspended')
  const count = log.keys.length
  await tick(300)
  assert.equal(log.keys.length, count, '暂停期间不再出声')
  player.resume()
  assert.equal(player.state, 'playing')
  await log.done
  assert.deepEqual(log.keys, sentences.map(s => s.key))
})

test('播放器: stop 触发 stopped, 迟到的合成不再排期', async () => {
  resetEnv('edge')
  const gates = []
  env.synth = text => new Promise(resolve => gates.push(() => resolve(new Blob([text]))))
  const sentences = book(20)
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences))
  await until(() => gates.length >= 1)
  gates.shift()()
  await until(() => env.sources.length === 1)
  player.stop()
  assert.deepEqual(log.ends, ['stopped'])
  assert.equal(player.state, 'idle')
  gates.forEach(g => g())
  await tick(100)
  assert.equal(env.sources.length, 1)
  assert.ok(env.sources[0].stopped)
  player.stop()
  assert.deepEqual(log.ends, ['stopped'], '空闲时 stop 不重复触发')
})

test('播放器: play 重新开始时旧会话静默作废', async () => {
  resetEnv('edge')
  const { player, log } = makePlayer()
  player.play(makeFeed(book(10)))
  await until(() => log.keys.length >= 1)
  const second = book(6).map(s => ({ ...s, key: `n-${s.key}` }))
  player.play(makeFeed(second))
  await log.done
  assert.deepEqual(log.ends, ['finished'])
  const tail = log.keys.slice(log.keys.indexOf('n-s0'))
  assert.deepEqual(tail, second.map(s => s.key))
})

test('播放器: invalidate 后当前块读完, 余下按新设置重新合成, 不丢不重', async () => {
  resetEnv('edge')
  const sentences = book(40)
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences, 1))
  await until(() => log.keys.length >= 2)
  const callsBefore = env.synthCalls.length
  env.settings.ttsRate = 1.5
  player.invalidate()
  await log.done
  assert.deepEqual(log.keys, sentences.map(s => s.key))
  assert.ok(env.synthCalls.length > callsBefore)
  // 重新合成的第一块紧接正在播放的块, 之后的合成覆盖到书末
  const resynth = env.synthCalls.slice(callsBefore).join('')
  const all = sentences.map(s => s.text).join('')
  assert.ok(all.endsWith(resynth), '重新合成的内容是书的后半部分, 顺序连续')
  assert.ok(env.sources.some(s => s.stopped), '已排期未开始的块被撤下')
})

test('播放器: 神经引擎失败 → 已排上的播完, 余下改用系统语音, 只提示一次', async () => {
  resetEnv('edge')
  const sentences = book(15)
  let n = 0
  env.synth = async text => {
    if (++n >= 2) throw new Error('network down')
    return new Blob([text])
  }
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences))
  const end = await log.done
  assert.equal(end.reason, 'finished')
  assert.deepEqual(log.keys, sentences.map(s => s.key))
  assert.equal(env.notices.filter(n => n[0] === 'tts.neuralUnavailable').length, 1)
  const first = env.synthCalls[0]
  assert.equal(first + env.spoken.join(''), sentences.map(s => s.text).join(''))
  assert.ok(env.maxSpeechQueue <= 3)
})

test('播放器: host without system speech preserves the service error and finishes scheduled audio', async () => {
  resetEnv('edge')
  const originalSpeech = globalThis.speechSynthesis
  const originalUtterance = globalThis.SpeechSynthesisUtterance
  const failure = new Error('online service unavailable')
  let calls = 0
  env.synth = async text => {
    if (++calls >= 2) throw failure
    return new Blob([text])
  }
  const { player, log } = makePlayer({ canUseSystemSpeech: () => false })
  try {
    delete globalThis.speechSynthesis
    delete globalThis.SpeechSynthesisUtterance
    player.play(makeFeed(book(15)))
    const end = await log.done
    assert.equal(end.reason, 'error')
    assert.equal(end.error, failure)
    assert.ok(log.keys.length > 0, 'already scheduled audio finishes')
    assert.equal(env.spoken.length, 0)
    assert.equal(player.state, 'idle')
    assert.doesNotThrow(() => player.stop())
  } finally {
    player.stop()
    globalThis.speechSynthesis = originalSpeech
    globalThis.SpeechSynthesisUtterance = originalUtterance
  }
})

test('播放器: host can reject an unsupported system engine before constructing an utterance', async () => {
  resetEnv('system')
  const { player, log } = makePlayer({ canUseSystemSpeech: () => false })
  player.play(makeFeed(book(3)))
  const end = await log.done
  assert.equal(end.reason, 'error')
  assert.match(end.error.message, /System speech is unavailable/)
  assert.equal(env.spoken.length, 0)
  assert.equal(player.state, 'idle')
})

test('播放器: 解码失败退回 <audio> 逐块播放', async () => {
  resetEnv('edge')
  env.decodeFails = true
  const sentences = book(12)
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences))
  const end = await log.done
  assert.equal(end.reason, 'finished')
  assert.deepEqual(log.keys, sentences.map(s => s.key))
  assert.ok(env.elementsPlayed >= 2)
  assert.equal(env.sources.length, 0)
})

test('播放器: 系统语音逐句排队, invalidate 时当前句读完再换', async () => {
  resetEnv('system')
  const sentences = book(16, { section: 8 })
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences, 1))
  await until(() => log.keys.length >= 3)
  env.settings.ttsRate = 2
  player.invalidate()
  const end = await log.done
  assert.equal(end.reason, 'finished')
  assert.deepEqual(log.keys, sentences.map(s => s.key))
  assert.deepEqual(env.spoken, sentences.map(s => s.text))
  assert.ok(env.maxSpeechQueue <= 3)
})

test('播放器: feed 出错 → onEnd(error), 之前的句子照常读完', async () => {
  resetEnv('edge')
  let i = 0
  const feed = { async next() { if (i < 4) return S(`s${i++}`, zh(12)); throw new Error('bad chapter') } }
  const { player, log } = makePlayer()
  player.play(feed)
  const end = await log.done
  assert.equal(end.reason, 'error')
  assert.equal(end.error.message, 'bad chapter')
  assert.deepEqual(log.keys, ['s0', 's1', 's2', 's3'])
})

test('播放器: 定时关闭淡出 → 总音量线性渐弱到 0 后暂停, 继续时音量复原并读完', async () => {
  resetEnv('edge')
  const sentences = book(12)
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences))
  await until(() => log.keys.length >= 2)
  const ctx = env.ctx
  const master = ctx.gains.find(g => g.to === ctx.destination)
  assert.ok(master, '有一个接到输出的总音量节点')
  assert.ok(ctx.gains.filter(g => g !== master).every(g => g.to === master), '各块经过总音量')
  const fading = player.fadeOut(0.06)
  assert.equal(master.gain.ramps.length, 1)
  assert.equal(master.gain.ramps[0][0], 0, '渐弱到 0')
  assert.equal(await fading, 'done')
  assert.equal(player.state, 'paused')
  player.resume()
  assert.equal(master.gain.value, 1)
  assert.equal(master.gain.ramps.length, 0, '复原后没有残留的渐弱')
  await log.done
  assert.deepEqual(log.keys, sentences.map(s => s.key))
})

test('播放器: 淡出途中读者自己暂停 → 不再自动暂停, 音量复原', async () => {
  resetEnv('edge')
  const { player, log } = makePlayer()
  player.play(makeFeed(book(12)))
  await until(() => log.keys.length >= 1)
  const fading = player.fadeOut(0.08)
  player.pause()
  assert.equal(await fading, 'cancelled')
  const master = env.ctx.gains.find(g => g.to === env.ctx.destination)
  assert.equal(master.gain.value, 1)
  player.stop()
})

test('播放器: 系统语音没法调音量 → fadeOut 返回 unsupported, 继续读', async () => {
  resetEnv('system')
  const sentences = book(8)
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences))
  await until(() => log.keys.length >= 1)
  assert.equal(await player.fadeOut(0.05), 'unsupported')
  assert.notEqual(player.state, 'paused')
  await log.done
  assert.deepEqual(log.keys, sentences.map(s => s.key))
})

// ---- 后台听书: 定时器被系统压低频率时, 由原生层推进 ----
test('pumpListenTimers releases due sleeps and sentence marks without waiting for timers', async () => {
  const { sleep, pumpListenTimers, MarkTicker: Ticker } = await import('../src/services/audioQueue.ts')
  const realSetTimeout = globalThis.setTimeout
  const realNow = performance.now.bind(performance)
  let now = 1000
  // 模拟隐藏页面: 定时器登记了但迟迟不触发
  globalThis.setTimeout = () => 0
  performance.now = () => now
  try {
    let woke = 0
    void sleep(200).then(() => { woke++ })
    void sleep(5000).then(() => { woke += 10 })
    pumpListenTimers()
    await Promise.resolve()
    assert.equal(woke, 0, 'nothing is due yet')
    now += 250
    pumpListenTimers()
    await Promise.resolve()
    assert.equal(woke, 1, 'only the due sleep resolves')

    let clock = 0
    const fired = []
    const ticker = new Ticker(key => fired.push(key))
    ticker.add([{ at: 1, key: 'a', clip: 1 }, { at: 2, key: 'b', clip: 1 }], () => clock)
    clock = 1.2
    pumpListenTimers()
    assert.deepEqual(fired, ['a'])
    clock = 2.5
    pumpListenTimers()
    assert.deepEqual(fired, ['a', 'b'])
    ticker.clear()
    now += 10000
    pumpListenTimers()
    await Promise.resolve()
    assert.equal(woke, 11)
  } finally {
    globalThis.setTimeout = realSetTimeout
    performance.now = realNow
  }
})

// 2026-12-12 用户: 提前缓存也能在不听书时、在后台运行
test('提前缓存 (不播放): 只合成进缓存到设定时长, 之后从同一位置播放每块都直接读缓存; 停止时取消正在合成的请求', async () => {
  resetEnv('qwen')
  env.voiceModel = { installed: true, supported: true, crashed: false, speed: 1.4 }
  env.voiceModelId = 'qwen3-tts-0.6b-q4'
  env.settings.offlineCacheMinutes = 2
  const sentences = book(200)
  env.synth = async text => { await tick(2); return new Blob([text]) }
  let changes = 0
  const cache = new AheadCache(() => { changes++ })
  assert.equal(cache.start(makeFeed(sentences)), true)
  assert.equal(cache.running, true)
  while (cache.running) await tick(20)
  const warmed = env.voiceCalls.filter(c => c.warm)
  assert.equal(warmed.length, env.voiceCalls.length, '只合成进缓存, 不把音频传回网页')
  const { cached, target } = cache.progress
  assert.equal(target, 120)
  assert.ok(cached >= 120 && cached < 160, `缓存了 ${cached.toFixed(0)} 秒`)
  assert.ok(changes >= 2, '报过进度')
  // 从同一位置播放: 播放器分出的块与缓存的一模一样 (文字相同, 原生层按文字找缓存文件)
  const texts = new Set(warmed.map(c => c.text))
  env.voiceCalls.length = 0
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences.slice(0, 40)))
  while (env.voiceCalls.length < 4) await tick(5)
  player.stop()
  await log.done
  for (const c of env.voiceCalls.slice(0, 4)) assert.ok(texts.has(c.text), `第一段之后的块没对上缓存: ${c.text.length} 字`)
  // 停止: 正在合成的请求交给原生层取消
  env.voiceCalls.length = 0
  env.voiceCancels.length = 0
  env.synth = async text => { await tick(200); return new Blob([text]) }
  assert.equal(cache.start(makeFeed(sentences)), true)
  while (!env.voiceCalls.length) await tick(2)
  cache.stop()
  assert.equal(cache.running, false)
  assert.deepEqual(env.voiceCancels, [env.voiceCalls[0].id])
  delete env.voiceModelId
  env.settings.offlineCacheMinutes = 30
})

test('提前缓存: 在线语音没有这一步, 不开始', () => {
  resetEnv('edge')
  const cache = new AheadCache(() => {})
  assert.equal(cache.start(makeFeed(book(5))), false)
  assert.equal(cache.running, false)
})

test('reportListenState tells the native shell once per change and survives a missing bridge', async () => {
  const { reportListenState, resetListenKeepAliveForTest } = await import('../src/mobile/services/listenKeepAlive.ts')
  resetListenKeepAliveForTest()
  delete globalThis.LightReadListen
  reportListenState('playing', '书', '第一章')
  const calls = []
  globalThis.LightReadListen = { setState: (...args) => { calls.push(args); return 'ok' } }
  try {
    reportListenState('playing', '书', '第一章')
    reportListenState('playing', '书', '第一章')
    reportListenState('playing', '书', '第二章')
    reportListenState('paused', '书', '第二章')
    reportListenState('stopped', '书', '第二章')
    reportListenState('stopped')
    assert.deepEqual(calls, [
      ['playing', '书', '第一章'], ['playing', '书', '第二章'], ['paused', '书', '第二章'], ['stopped', '书', '第二章'],
    ])
    assert.equal(typeof globalThis.__lightreadListenPump, 'function')
    globalThis.LightReadListen = { setState: () => { throw new Error('old shell') } }
    resetListenKeepAliveForTest()
    reportListenState('playing', '书', '')
  } finally {
    delete globalThis.LightReadListen
    delete globalThis.__lightreadListenPump
  }
})

test('9a2b7e92 断网重试保持同一音色，恢复后每句只读一次', async () => {
  resetEnv('edge')
  env.settings.ttsWaitForNetwork = true
  const sentences = book(6)
  const transitions = []
  const { player, log } = makePlayer({ onNetworkWait: value => transitions.push(value) })
  let first, failures = 0
  env.synth = async text => {
    first ??= text
    if (text === first && failures++ < 2) throw new Error('network down')
    return new Blob([text])
  }
  try {
    player.play(makeFeed(sentences))
    await until(() => transitions.includes(true))
    player.pause()
    await tick(700)
    assert.deepEqual(log.keys, [])
    player.resume()
    assert.equal((await log.done).reason, 'finished')
    assert.deepEqual(log.keys, sentences.map(s => s.key))
    assert.equal(transitions.at(-1), false)
    assert.deepEqual(env.spoken, [])
    assert.equal(env.synthCalls.filter(text => text === first).length, 3)
  } finally {
    player.stop()
    delete env.settings.ttsWaitForNetwork
  }
})

test('系统语音报错时停止，不能跳过失败句或误报读完', async () => {
  resetEnv('system')
  const { player, log } = makePlayer()
  const original = speechSynthesis.speak
  speechSynthesis.speak = u => queueMicrotask(() => u.onerror({ error: 'synthesis-failed' }))
  try {
    player.play(makeFeed(book(1)))
    await until(() => log.ends.length)
    assert.deepEqual(log.ends, ['error'])
    assert.deepEqual(log.keys, [])
  } finally {
    player.stop()
    speechSynthesis.speak = original
  }
})

test('Android background ticks recover a missed suspension event without skipping speech or overriding pause', async () => {
  resetEnv('edge')
  const sentences = book(12, { section: 4 })
  const { player, log } = makePlayer()
  player.play(makeFeed(sentences))
  try {
    await until(() => log.keys.length && player.aheadSeconds > 15)
    const ctx = env.ctx
    await ctx.suspend()
    const resume = ctx.resume.bind(ctx)
    let attempts = 0
    ctx.resume = async () => {
      if (++attempts === 1) throw new Error('temporarily unavailable')
      return resume()
    }
    player.recoverBackgroundAudio()
    await tick()
    assert.equal(ctx.state, 'suspended')
    player.recoverBackgroundAudio()
    await tick()
    assert.equal(ctx.state, 'running')
    player.pause()
    player.recoverBackgroundAudio()
    assert.equal(ctx.state, 'suspended')
    assert.equal(attempts, 2)
    player.resume()
    await until(() => log.ends.length)
    assert.deepEqual(log.ends, ['finished'])
    assert.deepEqual(log.keys, sentences.map(s => s.key))
    player.recoverBackgroundAudio()
    assert.equal(ctx.state, 'suspended')
  } finally {
    player.stop()
  }
})

test('6e04f6b4 熄屏时自动恢复被系统挂起的音频时钟，用户暂停后不恢复', async () => {
  resetEnv('edge')
  const { player, log } = makePlayer()
  player.play(makeFeed(book(30)))
  try {
    await until(() => log.keys.length && player.aheadSeconds > 15)
    await env.ctx.suspend()
    env.ctx.onstatechange?.()
    await until(() => env.ctx.state === 'running', 1000)
    player.pause()
    env.ctx.onstatechange?.()
    await tick(100)
    assert.equal(env.ctx.state, 'suspended')
    assert.equal(player.state, 'paused')
  } finally {
    player.stop()
  }
})

test('3708d6bf 暂停或换音色时取消旧预取，避免同时生成两份语音', async () => {
  resetEnv('qwen')
  env.voiceModel = { installed: true, supported: true, crashed: false, speed: 1.4 }
  env.synth = async text => { await tick(500); return new Blob([text]) }
  const { player, log } = makePlayer()
  player.play(makeFeed(book(20)))
  try {
    await until(() => env.voiceCalls.length > 0)
    const before = env.voiceCalls[0].id
    player.prepareRestart()
    assert.deepEqual(env.voiceCancels, [before])
    assert.equal(env.voiceCalls.length, 1)
    assert.deepEqual(log.ends, [])
    assert.deepEqual(log.keys, [])
  } finally {
    player.stop()
  }
})

test('手机发热时只准备近期播放内容，降温后恢复远处缓存', async () => {
  let hot = true, cached = 0
  const queue = new ChunkPrefetcher({
    source: new SentenceSource(makeFeed(book(60))), profile: CHUNK_PROFILES.qwenPhone,
    concurrency: 1, lookaheadSeconds: 15, maxChunks: 2, rate: 1, cacheSeconds: 120,
    synth: async () => 15, seconds: value => value, warm: async () => { cached++; return 15 },
    allowWarm: () => !hot,
  })
  queue.start()
  try {
    await until(() => !queue.growing)
    assert.equal(cached, 0)
    assert.equal(queue.readySeconds(), 15)
    hot = false
    assert.ok((await queue.take()).chunk.sentences.length)
    await until(() => cached > 0)
  } finally {
    queue.cancel()
  }
})

test('提前缓存时手机发热先歇着，降温后不用等播放也能接着缓存', async () => {
  let hot = true, cached = 0
  const queue = new ChunkPrefetcher({
    source: new SentenceSource(makeFeed(book(60))), profile: CHUNK_PROFILES.qwenPhone,
    concurrency: 1, lookaheadSeconds: 0, maxChunks: 0, rate: 1, cacheSeconds: 120,
    synth: () => Promise.reject(new Error('cache only')), seconds: () => 0, warm: async () => { cached++; return 15 },
    allowWarm: () => !hot,
  })
  queue.start()
  try {
    await until(() => !queue.growing)
    assert.equal(cached, 0)
    hot = false
    queue.start()
    await until(() => cached > 0)
  } finally {
    queue.cancel()
  }
})
