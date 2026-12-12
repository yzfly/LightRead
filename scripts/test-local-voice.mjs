// 本机语音 (Qwen3-TTS) 的纯函数: 朗读语言判定 / 用不用本机的规则 / 分块上限与模型上下文的关系
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { LOCAL_VOICE_MIN_SPEED, LOCAL_VOICE_MODEL, QWEN_VOICES, QWEN_VOICE_CATALOG, pickVoiceModel, speechLang, voiceModelFor, voiceModelTooSlow, voiceModelUsable, qwenVoiceFor, VOICE_SAMPLES } from '../src/services/localVoiceCore.ts'
import { CHUNK_PROFILES, WEIGHT_PER_SECOND } from '../src/services/listenPlan.ts'

test('朗读语言: 按文字种类, 日文有假名就算日语, 拉丁字母再分语言', () => {
  assert.equal(speechLang('满纸荒唐言，一把辛酸泪。'), 'zh')
  assert.equal(speechLang('“Polis” 一词指城邦'), 'zh')
  assert.equal(speechLang('I went down yesterday to the Piraeus.'), 'en')
  assert.equal(speechLang('吾輩は猫である。名前はまだ無い。'), 'ja')
  assert.equal(speechLang('나는 고양이로소이다.'), 'ko')
  assert.equal(speechLang('Все счастливые семьи похожи друг на друга.'), 'ru')
  assert.equal(speechLang('La justice est la première vertu.'), 'fr')
  assert.equal(speechLang('1984 ……'), 'zh', '没有字母时用默认')
})

test('用不用本机语音: 装好、带得动、没停用, 且实测跟得上朗读 (没测过先用)', () => {
  const ok = { installed: true, supported: true, crashed: false, speed: 1.9 }
  assert.equal(voiceModelUsable(ok), true)
  assert.equal(voiceModelUsable({ ...ok, speed: null }), true)
  assert.equal(voiceModelUsable(undefined), false)
  assert.equal(voiceModelUsable({ ...ok, installed: false }), false)
  assert.equal(voiceModelUsable({ ...ok, supported: false }), false)
  assert.equal(voiceModelUsable({ ...ok, crashed: true }), false)
  // 2026-12-12 用户: 跟不上也先缓冲着用 (像在线视频); 只有慢得太多才不用
  assert.equal(voiceModelUsable({ ...ok, speed: 1.0 }), true)
  assert.equal(voiceModelUsable({ ...ok, speed: 0.5 }), false)
  // 比播放慢一些照样用 (边播边攒), 太慢才改用在线
  assert.equal(voiceModelTooSlow({ ...ok, speed: 0.9 }), false)
  assert.equal(voiceModelTooSlow({ ...ok, speed: 0.5 }), true)
  assert.equal(voiceModelTooSlow({ ...ok, speed: LOCAL_VOICE_MIN_SPEED }), false)
  assert.equal(voiceModelTooSlow({ ...ok, speed: null }), false)
  assert.equal(voiceModelTooSlow(undefined), false)
})

test('分块: 一块装得进语音模型的上下文, 首块更短', () => {
  const p = CHUNK_PROFILES.qwen
  assert.ok(p.firstMax < p.target && p.target < p.max)
  // 原生层: 上下文 2048, 每秒 12 帧, 文本与参考音色留 600; 中文约 4 字/秒
  const seconds = p.max / 4
  assert.ok(seconds * 12 < 2048 - 600, `${seconds}s per chunk`)
})

test('音色目录: 官方预置音色 + CC0 社区音色, 每种性别一个默认, 与原生层的表一一对应', () => {
  const registry = readFileSync(new URL('../src-tauri/src/local_llm/mod.rs', import.meta.url), 'utf8')
  const native = [...registry.slice(registry.indexOf('const VOICES'), registry.indexOf('];', registry.indexOf('const VOICES'))).matchAll(/\("(\w+)", "(\w+)"\)/g)]
  assert.deepEqual(native.map(m => m[1]), [...QWEN_VOICES], '次序就是向量表里各行的次序')
  assert.deepEqual(native.map(m => m[2]), QWEN_VOICE_CATALOG.map(v => v.speaker.toLowerCase()))
  // 向量表与 1.7B 用的参考录音都在
  const rows = readFileSync(new URL('../src-tauri/voices/qwen3-tts-0.6b-speakers.f32', import.meta.url))
  assert.equal(rows.length, QWEN_VOICE_CATALOG.length * 1024 * 4)
  for (const v of QWEN_VOICE_CATALOG) assert.ok(readFileSync(new URL(`../src-tauri/voices/${v.speaker.toLowerCase()}.wav`, import.meta.url)).length > 100_000, v.id)
  for (const gender of ['female', 'male']) {
    const voices = QWEN_VOICE_CATALOG.filter(v => v.gender === gender)
    assert.ok(voices.length > 3, gender)
    assert.equal(voices.filter(v => v.default).length, 1, gender)
    // 2026-12-12 用户: 默认用普通话女声 / 普通话男声; 早先的「女声」「男声」留在原来的 id 上
    assert.equal(voices.find(v => v.default).id, `zh_${gender}`)
    assert.equal(voices.find(v => v.id === gender).source, 'original')
  }
  assert.equal(new Set(QWEN_VOICES).size, QWEN_VOICES.length)
  for (const v of QWEN_VOICE_CATALOG) assert.ok(v.reads.includes(v.native), v.id)
  // 读不好中文的音色 (Sohee: 评测集拼音错误率 18%) 遇到中文换成同性别里第一个读得好的 (默认音色); 其余照用
  assert.equal(qwenVoiceFor('sohee', 'zh'), 'zh_female')
  assert.equal(qwenVoiceFor('sohee', 'ko'), 'sohee')
  assert.equal(qwenVoiceFor('dylan', 'zh'), 'dylan')
  assert.equal(qwenVoiceFor('someone-else', 'zh'), 'zh_female')
  // 社区音色只读自己的语言; 德文书用德语女声, 中文段落换成默认女声
  assert.equal(qwenVoiceFor('de_female', 'de'), 'de_female')
  assert.equal(qwenVoiceFor('de_female', 'zh'), 'zh_female')
  // 默认的普通话音色只读中文: 英文换成早先的「女声」「男声」, 日文换成会读日文的 Ono Anna
  assert.equal(qwenVoiceFor('zh_female', 'en'), 'female')
  assert.equal(qwenVoiceFor('zh_male', 'en'), 'male')
  assert.equal(qwenVoiceFor('someone-else', 'en'), 'female')
  assert.equal(qwenVoiceFor('zh_female', 'ja'), 'ono_anna')
  assert.equal(qwenVoiceFor('zh_male', 'zh'), 'zh_male')
  assert.equal(QWEN_VOICE_CATALOG.filter(v => v.source === 'community').length, 20)
  assert.deepEqual(QWEN_VOICE_CATALOG.filter(v => v.source === 'original').map(v => v.id), ['female', 'male'])
})

test('模型按平台分: 电脑 1.7B (显卡), 手机 0.6B (libqtts.so); 两个都在原生登记表里', () => {
  assert.equal(voiceModelFor('macos'), 'qwen3-tts-1.7b-q4')
  assert.equal(voiceModelFor('windows'), 'qwen3-tts-1.7b-q4')
  assert.equal(voiceModelFor('web'), 'qwen3-tts-1.7b-q4')
  assert.equal(voiceModelFor('android'), 'qwen3-tts-0.6b-q4')
  assert.equal(LOCAL_VOICE_MODEL, 'qwen3-tts-1.7b-q4', '没有构建常量 (node 测试) 时按电脑')
  const registry = readFileSync(new URL('../src-tauri/src/local_llm/mod.rs', import.meta.url), 'utf8')
  for (const platform of ['macos', 'android']) assert.ok(registry.includes(`id: "${voiceModelFor(platform)}"`), platform)
})

test('电脑上按设备选模型: 带得动 1.7B (显卡) 用它, 否则用处理器就能跑的 0.6B (issue: Windows / 没有显卡加速的电脑)', () => {
  const big = { id: 'qwen3-tts-1.7b-q4', supported: false, installed: false }
  const small = { id: 'qwen3-tts-0.6b-q4', supported: false, installed: false }
  // 12 GB 以上的 Apple 芯片 Mac: 大的带得动
  assert.equal(pickVoiceModel('macos', [{ ...big, supported: true }, small]), big.id)
  // Windows 笔记本: 大的要显卡加速, 小的处理器够快
  assert.equal(pickVoiceModel('windows', [big, { ...small, supported: true }]), small.id)
  // 两个都带得动时用大的 (音质更好); 大的已经下载过也继续用它
  assert.equal(pickVoiceModel('macos', [{ ...big, supported: true }, { ...small, supported: true }]), big.id)
  assert.equal(pickVoiceModel('windows', [{ ...big, installed: true }, { ...small, supported: true }]), big.id)
  // 都带不动 / 状态还没读到: 按平台的默认
  assert.equal(pickVoiceModel('windows', [big, small]), big.id)
  assert.equal(pickVoiceModel('windows', []), big.id)
  // 手机只有小的
  assert.equal(pickVoiceModel('android', [{ ...big, supported: true }, { ...small, supported: true }]), small.id)
})

test('手机分块: 稳定后一块不超过 40 秒, 首块约 60 字 (够分 3 组 20 字以上的句子组, 第一声约 12 秒)', () => {
  const p = CHUNK_PROFILES.qwenPhone
  assert.ok(p.firstMax >= 60 && p.firstMax / WEIGHT_PER_SECOND <= 15)
  assert.ok(p.target / WEIGHT_PER_SECOND >= 25 && p.max / WEIGHT_PER_SECOND <= 40)
  assert.ok((p.minSentences ?? 1) >= 4, '库按句分 4 组同步生成')
})

test('朗读语言: 拉丁字母的德 / 法 / 西 / 意 / 葡按虚词与特有字母认出, 分不清时按英语', () => {
  const cases = {
    de: 'Guten Morgen. Die Sonne scheint durch das Fenster, und draußen ist es noch ruhig.',
    fr: 'Bonjour. Ce matin, la lumière traverse doucement la fenêtre. Je prépare mon café.',
    es: 'Buenos días. La luz del sol entra por la ventana y la calle todavía está tranquila.',
    it: 'Buongiorno. La luce del sole entra dalla finestra e la strada è ancora tranquilla.',
    pt: 'Bom dia. A luz do sol entra pela janela, e a rua ainda está tranquila.',
    en: 'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.',
  }
  for (const [lang, text] of Object.entries(cases)) assert.equal(speechLang(text), lang, text)
  assert.equal(speechLang('Chapter 1'), 'en')
  assert.equal(speechLang('Mr. Darcy was dancing with Elizabeth at the ball.'), 'en')
  for (const [lang, text] of Object.entries(VOICE_SAMPLES)) assert.equal(speechLang(text), lang, `试听句 ${lang}`)
})
