// 本机语音 (Qwen3-TTS) 的纯函数: 朗读语言判定 / 用不用本机的规则 / 分块上限与模型上下文的关系
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { LOCAL_VOICE_MIN_SPEED, LOCAL_VOICE_MODEL, QWEN_VOICES, pickVoiceModel, speechLang, voiceModelFor, voiceModelTooSlow, voiceModelUsable } from '../src/services/localVoiceCore.ts'
import { CHUNK_PROFILES, WEIGHT_PER_SECOND } from '../src/services/listenPlan.ts'

test('朗读语言: 按文字种类, 日文有假名就算日语, 拉丁字母按英语', () => {
  assert.equal(speechLang('满纸荒唐言，一把辛酸泪。'), 'zh')
  assert.equal(speechLang('“Polis” 一词指城邦'), 'zh')
  assert.equal(speechLang('I went down yesterday to the Piraeus.'), 'en')
  assert.equal(speechLang('吾輩は猫である。名前はまだ無い。'), 'ja')
  assert.equal(speechLang('나는 고양이로소이다.'), 'ko')
  assert.equal(speechLang('Все счастливые семьи похожи друг на друга.'), 'ru')
  assert.equal(speechLang('La justice est la première vertu.'), 'en')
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
  // 与播放速度持平不够: 预取攒不住
  assert.equal(voiceModelUsable({ ...ok, speed: 1.0 }), false)
  assert.equal(voiceModelTooSlow({ ...ok, speed: 1.0 }), true)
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
  assert.deepEqual([...QWEN_VOICES], ['female', 'male'], '与 src-tauri/voices/*.wav 一一对应')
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

test('手机分块: 稳定后一块不超过 40 秒, 首块一两句', () => {
  const p = CHUNK_PROFILES.qwenPhone
  assert.ok(p.firstMax / WEIGHT_PER_SECOND <= 8)
  assert.ok(p.target / WEIGHT_PER_SECOND >= 25 && p.max / WEIGHT_PER_SECOND <= 40)
  assert.ok((p.minSentences ?? 1) >= 4, '库按句分 4 组同步生成')
})
