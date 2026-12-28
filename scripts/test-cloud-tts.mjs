// API 语音 (MiniMax / 豆包 / 阿里云百炼): 音色目录、设置 → 请求映射、错误分类
// 运行: npm run test:cloud-tts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  moveOpenAiSpeech,
  BAILIAN_MODEL, BAILIAN_VOICES, CLOUD_SERVICES, CloudTtsError, DEFAULT_BAILIAN_VOICE, DEFAULT_DOUBAO_VOICE, DEFAULT_MINIMAX_VOICE,
  DOUBAO_VOICES, MINIMAX_MODELS, MINIMAX_VOICES,
  applyCloudService, cloudSynthesize, customServiceUnproven, buildCloudRequest, cloudChunkProfile, cloudErrorCode, cloudErrorTextKey, cloudKeyField, cloudServiceOf, cloudSignature, cloudVoiceField,
  defaultCloudVoice, doubaoResourceId, isTransientCloudError, voicesOf,
} from '../src/services/cloudTts.ts'
import { onlineRetryPolicy } from '../src/services/listenRecovery.ts'
import { CHUNK_PROFILES } from '../src/services/listenPlan.ts'

const base = {
  cloudTtsProvider: 'minimax', minimaxRegion: 'cn', minimaxModel: 'speech-2.8-hd', minimaxVoice: 'female-chengshu',
  minimaxApiKey: ' mm-key ', doubaoVoice: DEFAULT_DOUBAO_VOICE, doubaoApiKey: ' db-key ', doubaoAppId: '',
  bailianRegion: 'cn', bailianVoice: DEFAULT_BAILIAN_VOICE, bailianApiKey: ' bl-key ', httpProxy: '',
}

test('目录: id 唯一, 默认音色在目录里, 男女声都有', () => {
  for (const [voices, fallback] of [[MINIMAX_VOICES, DEFAULT_MINIMAX_VOICE], [DOUBAO_VOICES, DEFAULT_DOUBAO_VOICE], [BAILIAN_VOICES, DEFAULT_BAILIAN_VOICE]]) {
    assert.equal(new Set(voices.map(v => v.id)).size, voices.length)
    assert.ok(voices.some(v => v.id === fallback))
    assert.ok(voices.some(v => v.gender === 'male') && voices.some(v => v.gender === 'female'))
  }
  assert.ok(MINIMAX_MODELS.includes('speech-2.8-turbo'))
})

test('豆包 Resource Id 跟随音色版本', () => {
  assert.equal(doubaoResourceId('zh_female_wenroushunv_uranus_bigtts'), 'seed-tts-2.0')
  assert.equal(doubaoResourceId('ICL_uranus_zh_male_fengfashaonian_tob'), 'seed-tts-2.0')
  assert.equal(doubaoResourceId('zh_female_wanwanxiaohe_moon_bigtts'), 'seed-tts-1.0')
  assert.equal(doubaoResourceId('S_abc123'), 'seed-icl-2.0')
  for (const v of DOUBAO_VOICES) assert.match(doubaoResourceId(v.id), /^seed-tts-/)
})

test('MiniMax 请求: Key 去空白, 语速限制在 0.5–2, 带模型与站点', () => {
  const req = buildCloudRequest({ ...base, minimaxRegion: 'global' }, '正文', 3)
  assert.deepEqual(req, {
    provider: 'minimax', apiKey: 'mm-key', text: '正文', rate: 2, proxy: undefined,
    voice: 'female-chengshu', model: 'speech-2.8-hd', region: 'global',
  })
  assert.equal(buildCloudRequest(base, '正文', 0.1).rate, 0.5)
})

test('豆包请求: 只取豆包的 Key, 空音色回退默认, 旧版控制台带 App ID', () => {
  const doubao = { ...base, cloudTtsProvider: 'doubao', doubaoVoice: ' ' }
  const req = buildCloudRequest(doubao, '正文', 1)
  assert.equal(req.apiKey, 'db-key')
  assert.equal(req.voice, DEFAULT_DOUBAO_VOICE)
  assert.equal(req.resourceId, 'seed-tts-2.0')
  assert.equal(req.appId, undefined)
  assert.equal(buildCloudRequest({ ...doubao, doubaoAppId: ' 123 ' }, '正文', 1).appId, '123')
})

test('百炼请求: 只取百炼的 Key, 带地域与模型, 空音色回退默认', () => {
  const bailian = { ...base, cloudTtsProvider: 'bailian', bailianRegion: 'intl', bailianVoice: 'Eldric Sage' }
  assert.deepEqual(buildCloudRequest(bailian, '正文', 3), {
    provider: 'bailian', apiKey: 'bl-key', text: '正文', rate: 2, proxy: undefined,
    voice: 'Eldric Sage', model: BAILIAN_MODEL, region: 'intl',
  })
  assert.equal(buildCloudRequest({ ...bailian, bailianVoice: ' ' }, '正文', 1).voice, DEFAULT_BAILIAN_VOICE)
  assert.throws(() => buildCloudRequest({ ...bailian, bailianApiKey: ' ' }, '正文', 1), e => e.code === 'missing_key')
})

test('百炼目录: 男女声各不超过 6 个', () => {
  for (const gender of ['female', 'male']) assert.ok(BAILIAN_VOICES.filter(v => v.gender === gender).length <= 6, gender)
})

test('服务商一项: 每个站点一项, 选中后写回服务商与地域, 读出来是同一项', () => {
  assert.equal(new Set(CLOUD_SERVICES.map(s => s.value)).size, CLOUD_SERVICES.length)
  for (const service of CLOUD_SERVICES) {
    const s = { cloudTtsProvider: 'minimax', minimaxRegion: 'cn', bailianRegion: 'cn' }
    applyCloudService(s, service.value)
    assert.equal(s.cloudTtsProvider, service.provider)
    assert.equal(cloudServiceOf(s), service.value)
  }
  const s = { cloudTtsProvider: 'minimax', minimaxRegion: 'global', bailianRegion: 'cn', bailianApiKey: '', cloudTtsKeys: {} }
  applyCloudService(s, 'bailian-intl')
  assert.deepEqual(s, { cloudTtsProvider: 'bailian', minimaxRegion: 'global', bailianRegion: 'intl', bailianApiKey: '', cloudTtsKeys: {} }, '换服务商不动别家的站点')
})

test('每家的 Key 与音色各有字段, 默认音色在自己的目录里', () => {
  for (const { provider } of CLOUD_SERVICES) {
    assert.equal(cloudKeyField(provider), `${provider}ApiKey`)
    assert.equal(cloudVoiceField(provider), `${provider}Voice`)
    assert.ok(voicesOf(provider).some(v => v.id === defaultCloudVoice(provider)), provider)
  }
})

test('百炼分块: 一块的汉字按计费口径不超过单次 600 字符; 其他服务商用通用尺寸', () => {
  const profile = cloudChunkProfile({ cloudTtsProvider: 'bailian' })
  assert.ok(profile.max * 2 <= 600 && profile.target < profile.max && profile.firstMax <= profile.target)
  assert.ok(profile.max < CHUNK_PROFILES.cloud.max)
  assert.equal(cloudChunkProfile({ cloudTtsProvider: 'minimax' }), undefined)
  assert.equal(cloudChunkProfile({ cloudTtsProvider: 'doubao' }), undefined)
})

test('没填 Key: 不发请求, 抛 missing_key', () => {
  assert.throws(() => buildCloudRequest({ ...base, minimaxApiKey: '  ' }, '正文', 1), e => e instanceof CloudTtsError && e.code === 'missing_key')
  assert.throws(() => buildCloudRequest({ ...base, cloudTtsProvider: 'doubao', doubaoApiKey: '' }, '正文', 1), e => e.code === 'missing_key')
})

test('错误分类: 只认 cloud_tts 前缀; 只有临时错误才重试', () => {
  assert.equal(cloudErrorCode('cloud_tts:auth:invalid'), 'auth')
  // 分地域的服务商报 Key 无效时, 文案同时提醒地域可能选错 (北京和新加坡的 Key 不通用)
  assert.equal(cloudErrorTextKey('auth', 'bailian'), 'tts.cloudError.authRegion')
  assert.equal(cloudErrorTextKey('auth', 'minimax'), 'tts.cloudError.authRegion')
  assert.equal(cloudErrorTextKey('auth', 'doubao'), 'tts.cloudError.auth')
  assert.equal(cloudErrorTextKey('quota', 'bailian'), 'tts.cloudError.quota')
  assert.equal(cloudErrorCode(new Error('cloud_tts:quota:')), 'quota')
  assert.equal(cloudErrorCode('cloud_tts:unknown:x'), null)
  assert.equal(cloudErrorCode('连接语音服务失败'), null)
  for (const code of ['network', 'server', 'rate']) assert.ok(isTransientCloudError(`cloud_tts:${code}:x`), code)
  for (const code of ['auth', 'quota', 'voice', 'text', 'missing_key', 'bad_response']) assert.ok(!isTransientCloudError(`cloud_tts:${code}:x`), code)
})

test('配置签名: 换音色或模型会变, 换 Key 不进缓存键', () => {
  const sig = cloudSignature(base)
  assert.notEqual(cloudSignature({ ...base, minimaxVoice: 'x' }), sig)
  assert.notEqual(cloudSignature({ ...base, minimaxModel: 'x' }), sig)
  assert.equal(cloudSignature({ ...base, minimaxApiKey: 'other' }), sig)
  assert.ok(!sig.includes('mm-key'))
  const bailian = { ...base, cloudTtsProvider: 'bailian' }
  assert.notEqual(cloudSignature(bailian), sig)
  assert.notEqual(cloudSignature({ ...bailian, bailianVoice: 'Ethan' }), cloudSignature(bailian))
  assert.notEqual(cloudSignature({ ...bailian, bailianRegion: 'intl' }), cloudSignature(bailian))
  assert.equal(cloudSignature({ ...bailian, bailianApiKey: 'other' }), cloudSignature(bailian))
  assert.ok(!cloudSignature(bailian).includes('bl-key'))
})


test('OpenAI: realtime model and voice from the settings, defaults when empty, own cache key', () => {
  const openai = { ...base, cloudTtsProvider: 'openai', openaiApiKey: ' oa-key ', openaiVoice: 'cedar', openaiModel: 'gpt-realtime-2.1' }
  assert.deepEqual(buildCloudRequest(openai, 'Bonjour', 1.5), { provider: 'openai', apiKey: 'oa-key', voice: 'cedar', text: 'Bonjour', rate: 1.5, model: 'gpt-realtime-2.1', proxy: undefined })
  const plain = buildCloudRequest({ ...openai, openaiVoice: ' ', openaiModel: '' }, 'x', 1)
  assert.equal(plain.voice, 'marin')
  assert.equal(plain.model, 'gpt-realtime-2.1-mini')
  assert.throws(() => buildCloudRequest({ ...openai, openaiApiKey: '' }, 'x', 1), e => e.code === 'missing_key')
  assert.notEqual(cloudSignature(openai), cloudSignature({ ...openai, openaiVoice: 'marin' }))
  assert.notEqual(cloudSignature(openai), cloudSignature({ ...openai, openaiModel: 'gpt-realtime-2.1-mini' }))
  assert.ok(!cloudSignature(openai).includes('oa-key'))
})

test('OpenAI entered as a custom service moves to the built-in one; every other address stays', () => {
  const custom = { ...base, cloudTtsProvider: 'custom', customUrl: 'https://api.openai.com/v1', customApiKey: 'oa-key', customVoice: 'coral', customModel: 'tts-1', openaiApiKey: '', openaiVoice: 'marin' }
  const moved = { ...custom }
  moveOpenAiSpeech(moved)
  assert.deepEqual([moved.cloudTtsProvider, moved.openaiApiKey, moved.openaiVoice], ['openai', 'oa-key', 'coral'])
  const nova = { ...custom, customVoice: 'nova' }
  moveOpenAiSpeech(nova)
  assert.equal(nova.openaiVoice, 'marin', 'a voice the new models do not have')
  const inactive = { ...custom, cloudTtsProvider: 'mimo' }
  moveOpenAiSpeech(inactive)
  assert.equal(inactive.cloudTtsProvider, 'mimo')
  for (const customUrl of ['https://api.openai.com.example.org/v1', 'https://tts.example.org/v1', '', 'not an address']) {
    const other = { ...custom, customUrl }
    moveOpenAiSpeech(other)
    assert.deepEqual(other, { ...custom, customUrl })
  }
})

test('MiMo 请求: 使用官方音色、模型和本机 Key', () => {
  const mimo = { ...base, cloudTtsProvider: 'mimo', mimoApiKey: ' mi-key ', mimoVoice: 'Chloe' }
  const req = buildCloudRequest(mimo, '正文', 1.5)
  assert.deepEqual(req, { provider: 'mimo', apiKey: 'mi-key', voice: 'Chloe', text: '正文', rate: 1.5, model: 'mimo-v2.5-tts', region: 'api', proxy: undefined })
  for (const region of ['api', 'cn', 'sgp', 'ams']) assert.equal(buildCloudRequest({ ...mimo, mimoRegion: region }, '正文', 1).region, region)
  assert.notEqual(cloudSignature({ ...mimo, mimoRegion: 'sgp' }), cloudSignature(mimo), 'another address: read the sentence again')
  assert.equal(cloudErrorTextKey('auth', 'mimo'), 'tts.cloudError.authMimo')
})

test('更换自定义语音服务地址时清除旧站点的凭据，同一站点的路径调整不受影响', async () => {
  const { updateSpeechUrl } = await import('../src/services/cloudTts.ts')
  const settings = { customUrl: 'https://one.test/v1', customApiKey: 'local-test' }
  updateSpeechUrl(settings, 'https://one.test/v1/audio/speech')
  assert.equal(settings.customApiKey, 'local-test')
  updateSpeechUrl(settings, 'https://two.test/v1')
  assert.equal(settings.customApiKey, '')
  assert.equal(settings.customUrl, 'https://two.test/v1')
  settings.customApiKey = 'second'
  updateSpeechUrl(settings, '')
  assert.equal(settings.customApiKey, '')
})

test('自填地址没成功过时连不上就报错，成功过一次后断网才一直等', async () => {
  const s = { ...base, cloudTtsProvider: 'custom', customUrl: 'https://voice.test/v1', customModel: 'tts-1', customVoice: 'alloy', customApiKey: 'k' }
  const policy = onlineRetryPolicy({ kind: 'cloud', retryable: isTransientCloudError, unproven: () => customServiceUnproven(s) })
  const offline = new Error('cloud_tts:network: refused')
  assert.equal(policy.retryable(offline), true)
  assert.equal(policy.recoverable(offline), false)
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async () => new Uint8Array([1]).buffer } }
  try {
    await cloudSynthesize(s, '一句话', 1)
  } finally {
    delete globalThis.window
  }
  assert.equal(policy.recoverable(offline), true)
  assert.equal(customServiceUnproven({ ...s, customUrl: 'https://other.test' }), true)
  assert.equal(customServiceUnproven(base), false)
})
