import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { offeredTtsEngine } from '../src/services/retiredKokoro.ts'

// Exercise the real scheduler with controllable native synthesis and playback.
// 桌面的离线朗读只有本机语音 QwenTTS (2026-12-11 去掉 Kokoro): 调度测试都经它出声。
const READY_VOICE = { installed: true, supported: true, crashed: false, speed: 1.9 }
const state = {
  settings: { ttsEngine: 'qwen', qwenVoice: 'female', edgeVoice: 'zh-CN-XiaoxiaoNeural', ttsRate: 1, ttsVoice: '' },
  synthesize: () => Promise.resolve(new Blob(['wav'])),
  /** 本机语音模型在原生层的状态; undefined = 这台电脑不提供 */
  voiceModel: READY_VOICE,
  edgeTexts: [],
  edge: async text => { state.edgeTexts.push(text); return new Blob([text]) },
  play: () => Promise.resolve('end'),
  played: [],
  spoken: [],
  notices: [],
}
globalThis.__ttsTest = state
globalThis.speechSynthesis = {
  cancel() {}, pause() {}, resume() {},
  getVoices: () => [{ name: 'system', lang: 'zh-CN' }],
  speak(utterance) { state.spoken.push(utterance.text); utterance.onend() },
}
globalThis.SpeechSynthesisUtterance = class {
  constructor(text) { this.text = text }
}

const ttsUrl = new URL('../src/services/tts.ts', import.meta.url).href
const modules = {
  '../stores/settings': 'export const useSettings = () => globalThis.__ttsTest.settings',
  './toast': `export const toast = (...args) => {
    globalThis.__ttsTest.notices.push(args)
    return () => {}
  }`,
  '../i18n': 'export const t = key => key',
  './localLlm.ts': `export const localModel = () => globalThis.__ttsTest.voiceModel;
    export const localVoiceModelId = () => 'qwen3-tts-1.7b-q4';
    export const localVoiceOffered = () => !!globalThis.__ttsTest.voiceModel;
    export const localSpeak = text => globalThis.__ttsTest.synthesize(text);
    export const localWarm = text => globalThis.__ttsTest.synthesize(text).then(() => 1);
    export const cancelLocalSpeech = () => {};
    export const refreshLocalLlm = () => Promise.resolve();
    export const isLocalLlmCrash = () => false`,
  './edgeTts': `export const edgeAvailable = () => true;
    export const edgePause = () => {};
    export const edgeResume = () => {};
    export const edgeStop = () => {};
    export const edgeSynthesize = text => globalThis.__ttsTest.edge(text);
    export const playAudio = async blob => { globalThis.__ttsTest.played.push(blob); return globalThis.__ttsTest.play(blob) }`,
}
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ttsUrl && modules[specifier]) {
      return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(modules[specifier])}` }
    }
    return nextResolve(specifier, context)
  },
})
const {
  speakText, stopSpeech, resetEdgeFailure, prefetchSpeech, pauseSpeech, resumeSpeech,
  splitSpeechText, neuralEngine,
} = await import(ttsUrl)
hook.deregister()

function reset() {
  stopSpeech()
  resetEdgeFailure()
  state.played.length = 0
  state.spoken.length = 0
  state.notices.length = 0
  state.edgeTexts.length = 0
  state.settings.ttsEngine = 'qwen'
  state.voiceModel = READY_VOICE
  state.play = () => Promise.resolve('end')
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

/** 可控合成: 记录调用顺序, 每次调用需手动 resolve; 同时统计最大并发 */
function controlledSynth() {
  const calls = []
  let inFlight = 0
  const ctl = { calls, maxInFlight: 0 }
  state.synthesize = text => {
    const d = Promise.withResolvers()
    inFlight++
    ctl.maxInFlight = Math.max(ctl.maxInFlight, inFlight)
    calls.push({ text, resolve: () => { inFlight--; d.resolve(new Blob([text])) }, reject: e => { inFlight--; d.reject(e) } })
    return d.promise
  }
  return ctl
}

test('plays a completed offline synthesis', async () => {
  reset()
  state.synthesize = async () => new Blob(['wav'])
  assert.equal(await speakText('hello'), 'end')
  assert.equal(state.played.length, 1)
})

test('stop during offline synthesis prevents late playback', async () => {
  reset()
  const pending = Promise.withResolvers()
  state.synthesize = () => pending.promise
  const speech = speakText('old paragraph')
  stopSpeech()
  pending.resolve(new Blob(['old']))
  assert.equal(await speech, 'cancelled')
  assert.equal(state.played.length, 0)
  assert.equal(state.spoken.length, 0)
})

test('a stopped failure does not fall back or poison a new session', async () => {
  reset()
  const pending = Promise.withResolvers()
  state.synthesize = () => pending.promise
  const old = speakText('old paragraph')
  stopSpeech()
  // 停止发生在合成真正开始之前时, 队列直接丢弃该请求, 这个 promise 可能无人等待
  pending.promise.catch(() => {})
  pending.reject(new Error('cancelled session failed'))
  assert.equal(await old, 'cancelled')
  assert.equal(state.notices.length, 0)
  assert.equal(state.spoken.length, 0)
  state.synthesize = async () => new Blob(['new'])
  assert.equal(await speakText('new paragraph'), 'end')
  assert.equal(state.played.length, 1)
})

test('new playback survives completion of an older cancelled synthesis', async () => {
  reset()
  const pending = Promise.withResolvers()
  state.synthesize = () => pending.promise
  const old = speakText('old paragraph')
  stopSpeech()
  state.synthesize = async () => new Blob(['new'])
  assert.equal(await speakText('new paragraph'), 'end')
  pending.resolve(new Blob(['old']))
  assert.equal(await old, 'cancelled')
  assert.equal(state.played.length, 1)
  assert.equal(await state.played[0].text(), 'new')
})

test('splitSpeechText keeps all text, splits on sentences and caps chunk length', () => {
  const text = '夜色像一块浸了水的墨布，慢慢压下来。她推开门！风很大？' +
    '这是一个非常非常长的句子，'.repeat(12) + '结束。Pi is 3.14 here. Next one.'
  const chunks = splitSpeechText(text, 40)
  assert.ok(chunks.length > 3)
  const squash = x => x.replace(/\s+/g, '')
  assert.equal(squash(chunks.join('')), squash(text), 'no text lost (whitespace aside)')
  for (const c of chunks) assert.ok(c.length <= 40, `chunk too long: ${c.length}`)
  assert.ok(chunks[0].length <= 20, 'first chunk is short so audio starts quickly')
  assert.ok(chunks.some(c => c.includes('3.14')), 'decimal point is not a sentence break')
  assert.deepEqual(splitSpeechText('短句。'), ['短句。'])
  assert.deepEqual(splitSpeechText('……'), [])
})

test('long paragraph is synthesized sentence by sentence and played while the rest synthesizes', async () => {
  reset()
  const ctl = controlledSynth()
  const plays = []
  state.play = blob => { const d = Promise.withResolvers(); plays.push(d); return d.promise }
  const para = '第一句话在这里。第二句话也在这里，而且稍微长一点点。第三句话。' +
    '第四句话会比较长一些，用来确认切块之后依然按顺序播放。'
  const speech = speakText(para)
  await tick()
  assert.equal(ctl.calls.length, 1, 'only one synthesis runs at a time')
  ctl.calls[0].resolve()
  await tick()
  assert.equal(plays.length, 1, 'first chunk plays as soon as it is ready')
  assert.equal(ctl.calls.length, 2, 'next chunk synthesizes during playback')
  // 后续块在第一块播放期间就合成完成
  while (ctl.calls.some(c => !c.done)) {
    for (const c of ctl.calls) if (!c.done) { c.done = true; c.resolve() }
    await tick()
  }
  while (plays.some(p => !p.settled)) {
    for (const p of plays) if (!p.settled) { p.settled = true; p.resolve('end') }
    await tick()
  }
  assert.equal(await speech, 'end')
  assert.equal(ctl.maxInFlight, 1)
  const playedText = (await Promise.all(state.played.map(b => b.text()))).join('')
  assert.equal(playedText, para)
})

test('current paragraph is synthesized before prefetched upcoming paragraphs', async () => {
  reset()
  const ctl = controlledSynth()
  // 预取在当前段之前调用也不影响顺序
  prefetchSpeech('下一段。', 1)
  prefetchSpeech('再下一段。', 2)
  const current = '当前第一句。当前第二句，稍微长一些的内容在这里，再多写一些字凑够长度吧。' +
    '当前第三句也比较长，再多写几个字，让它和上一句分开成为单独的一块内容。'
  const parts = splitSpeechText(current)
  assert.ok(parts.length >= 2)
  const speech = speakText(current)
  for (let i = 0; i < 20 && ctl.calls.length < parts.length + 2; i++) {
    await tick()
    ctl.calls.at(-1).resolve()
  }
  await tick()
  ctl.calls.at(-1).resolve()
  await speech
  assert.deepEqual(ctl.calls.map(c => c.text), [...parts, '下一段。', '再下一段。'])
  assert.equal(ctl.maxInFlight, 1)
})

test('a prefetched paragraph is reused without a second synthesis', async () => {
  reset()
  const ctl = controlledSynth()
  prefetchSpeech('预取的一段。')
  await tick()
  ctl.calls[0].resolve()
  await tick()
  const speech = speakText('预取的一段。')
  assert.equal(await speech, 'end')
  assert.equal(ctl.calls.length, 1)
  assert.equal(state.played.length, 1)
})

test('stop drops queued prefetches so a new session does not wait behind them', async () => {
  reset()
  const ctl = controlledSynth()
  prefetchSpeech('旧的一段。', 1)
  prefetchSpeech('旧的二段。', 2)
  prefetchSpeech('旧的三段。', 3)
  await tick()
  assert.equal(ctl.calls.length, 1)
  stopSpeech()
  const speech = speakText('新的段落。')
  await tick()
  assert.deepEqual(ctl.calls.map(c => c.text), ['旧的一段。', '新的段落。'],
    'queued stale work never reaches the engine; new session starts immediately')
  ctl.calls[1].resolve()
  assert.equal(await speech, 'end')
  ctl.calls[0].resolve()
  await tick()
  assert.equal(ctl.calls.length, 2)
  assert.equal(state.played.length, 1)
})

test('pause between chunks holds the next chunk until resume', async () => {
  reset()
  state.synthesize = async text => new Blob([text])
  const first = Promise.withResolvers()
  let calls = 0
  state.play = () => (++calls === 1 ? first.promise : Promise.resolve('end'))
  const para = '第一句内容在这里，写长一点让它单独成块，再多写一些字凑够长度，超过首块的上限吧。' +
    '第二句内容也写长一点让它单独成块，同样再多写一些字凑够长度。'
  assert.equal(splitSpeechText(para).length, 2)
  const speech = speakText(para)
  await tick()
  pauseSpeech()
  first.resolve('end')
  await tick(); await tick()
  assert.equal(state.played.length, 1, 'second chunk must not start while paused')
  resumeSpeech()
  assert.equal(await speech, 'end')
  assert.equal(state.played.length, 2)
})

// ---- 桌面不再有 Kokoro (2026-12-11 用户决定: 桌面离线只用 QwenTTS) ----
test('saved Kokoro engine maps to QwenTTS where this machine offers it, otherwise to online', () => {
  assert.equal(offeredTtsEngine('local', true), 'qwen')
  assert.equal(offeredTtsEngine('local', false), 'edge')
  for (const engine of ['edge', 'system', 'cloud', 'sapi', 'qwen']) {
    for (const offered of [true, false]) assert.equal(offeredTtsEngine(engine, offered), engine)
  }
})

test('a setting that still says Kokoro reads with QwenTTS, never with Kokoro', async () => {
  reset()
  state.settings.ttsEngine = 'local'
  const texts = []
  state.synthesize = async text => { texts.push(text); return new Blob([text]) }
  assert.equal(neuralEngine().kind, 'qwen')
  assert.equal(await speakText('旧设置。'), 'end')
  assert.deepEqual(texts, ['旧设置。'])
  assert.deepEqual(state.edgeTexts, [])
})

test('Kokoro setting on a machine without QwenTTS, or before its model is ready, reads online', async () => {
  for (const voiceModel of [undefined, { ...READY_VOICE, installed: false }]) {
    reset()
    state.settings.ttsEngine = 'local'
    state.voiceModel = voiceModel
    state.synthesize = () => { throw new Error('unexpected on-device voice call') }
    assert.equal(neuralEngine().kind, 'edge')
    assert.equal(await speakText('在线朗读。'), 'end')
    assert.deepEqual(state.edgeTexts, ['在线朗读。'])
  }
})

// ---- Mac App Store 版没有 Edge 在线朗读 (2026-12-18 用户决定) ----
test('Mac App Store builds never pick Edge: saved Edge or Kokoro reads with the system voice', () => {
  for (const offered of [true, false]) assert.equal(offeredTtsEngine('edge', offered, false), 'system')
  assert.equal(offeredTtsEngine('local', false, false), 'system')
  assert.equal(offeredTtsEngine('local', true, false), 'qwen')
  for (const engine of ['system', 'cloud', 'qwen']) assert.equal(offeredTtsEngine(engine, true, false), engine)
})

test('Mac App Store builds: Edge setting, or a QwenTTS model that is not ready, uses the system voice', async () => {
  globalThis.__APP_DISTRIBUTION__ = 'mas'
  try {
    for (const [engine, voiceModel] of [['edge', READY_VOICE], ['qwen', { ...READY_VOICE, installed: false }], ['local', undefined]]) {
      reset()
      state.settings.ttsEngine = engine
      state.voiceModel = voiceModel
      assert.equal(neuralEngine(), null, `${engine} must not reach Edge`)
    }
    reset()
    state.settings.ttsEngine = 'qwen'
    assert.equal(neuralEngine().kind, 'qwen', 'a ready QwenTTS model still reads on device')
  } finally {
    delete globalThis.__APP_DISTRIBUTION__
  }
  assert.deepEqual(state.edgeTexts, [])
})

test('online failure falls back to the system voice, not to an offline pack', async () => {
  reset()
  state.settings.ttsEngine = 'edge'
  const online = state.edge
  state.edge = async () => { throw new Error('network down') }
  try {
    assert.equal(await speakText('断网了。'), 'end')
  } finally {
    state.edge = online
  }
  assert.deepEqual(state.spoken, ['断网了。'])
  assert.equal(neuralEngine(), null, 'the rest of the session uses the system voice')
  assert.ok(state.notices.some(n => n[0] === 'tts.neuralUnavailable'))
})

test('desktop and App listening code has no Kokoro engine, voice list or pack download left', () => {
  const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  for (const file of ['services/tts.ts', 'views/ReaderView.vue', 'views/PaperReaderView.vue', 'App.vue', 'mobile/services/tts.ts', 'mobile/views/ReaderView.vue', 'mobile/views/PaperReaderView.vue', 'mobile/App.vue', 'mobile/components/VoicePickerSheet.vue']) {
    assert.doesNotMatch(read(file), /services\/localTts|LocalTtsPack|kokoroVoices|local_tts_|ttsEngine = 'local'/, file)
  }
})

test('PDF 断网后用原音色续读，预取失败不会污染下一次朗读', async () => {
  reset()
  const original = state.edge
  state.settings.ttsEngine = 'edge'
  state.settings.ttsWaitForNetwork = true
  let attempts = 0
  state.edge = async text => {
    if (++attempts <= 2) throw new Error('network down')
    return original(text)
  }
  try {
    prefetchSpeech('重连后的第一页')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(await speakText('重连后的第一页'), 'end')
    assert.equal(attempts, 3)
    assert.equal(state.played.length, 1)
    assert.deepEqual(state.spoken, [])
  } finally {
    state.edge = original
    delete state.settings.ttsWaitForNetwork
  }
})

test('PDF 系统语音无法合成时报告错误，不能读完失败的段落', async () => {
  reset()
  state.settings.ttsEngine = 'system'
  const original = speechSynthesis.speak
  try {
    speechSynthesis.speak = u => u.onerror({ error: 'synthesis-failed' })
    await assert.rejects(speakText('这一段没有播完。'))
    speechSynthesis.speak = u => u.onerror({ error: 'canceled' })
    assert.equal(await speakText('主动停止。'), 'cancelled')
  } finally {
    speechSynthesis.speak = original
  }
})
