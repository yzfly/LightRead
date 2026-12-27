/**
 * 音色选择面板 (App 听书, src/mobile/components/VoicePickerSheet.vue) 的列表数据: 纯函数。
 * 各引擎的音色目录写法不同 (Edge 的 label 带括注, API 只有名字),
 * 这里统一成「名字 + 特点 + 头像字」的行, 并按面板里的分组排好。契约见 scripts/test-voice-picker.mjs。
 */
import type { EdgeVoice } from './edgeTts'
import type { CloudVoice } from './cloudTts'

export interface VoiceRow {
  id: string
  name: string
  /** 第二行的特点, 界面用「 · 」连起来 */
  traits: string[]
  /** 头像里的一个字 */
  avatar: string
  tag?: 'default' | 'recommended'
  gender?: 'female' | 'male'
}

/** 名字的第一个字; 拉丁字母转大写 */
export function avatarOf(name: string): string {
  const first = [...name.trim()][0] ?? '?'
  return first.toLocaleUpperCase()
}

export type EdgeGroup = 'mandarin' | 'dialect' | 'foreign'

/** Edge 音色: label「晓晓 · 女声温暖（推荐）」拆成名字「晓晓」、特点「女声温暖」与标记 */
export function edgeVoiceRows(voices: EdgeVoice[], defaultId: string): Record<EdgeGroup, VoiceRow[]> {
  const out: Record<EdgeGroup, VoiceRow[]> = { mandarin: [], dialect: [], foreign: [] }
  for (const v of voices) {
    const [name, ...rest] = v.label.split(' · ')
    const marked = rest.join(' · ')
    const tagged = /（(默认|推荐)）$/.exec(marked)
    const trait = marked.replace(/（[^（）]*）$/, '').trim()
    const traits = [trait, ...(v.style ? [v.style] : [])].filter(Boolean)
    const tag = v.id === defaultId || tagged?.[1] === '默认' ? 'default' : v.recommended || tagged?.[1] === '推荐' ? 'recommended' : undefined
    out[v.group ?? 'mandarin'].push({ id: v.id, name: name.trim(), traits, avatar: avatarOf(name), ...(v.gender ? { gender: v.gender } : {}), ...(tag ? { tag } : {}) })
  }
  return out
}

export function cloudVoiceRows(voices: CloudVoice[], defaultId: string): Record<'female' | 'male', VoiceRow[]> {
  const out: Record<'female' | 'male', VoiceRow[]> = { female: [], male: [] }
  for (const v of voices) {
    out[v.gender].push({ id: v.id, name: v.label, traits: [], avatar: avatarOf(v.label), gender: v.gender, ...(v.id === defaultId ? { tag: 'default' as const } : {}) })
  }
  return out
}

export type PickerEngine = 'edge' | 'qwen' | 'system' | 'cloud'
/** 'local' 是「离线」这一页: 里面只有本机语音 QwenTTS */
export type PickerTab = 'edge' | 'local' | 'system' | 'cloud'

/** 面板顶部的分页 (网页版只有系统语音) */
export function pickerTabs(native: boolean): PickerTab[] {
  return native ? ['edge', 'local', 'system', 'cloud'] : ['system']
}

/** 某个朗读来源属于哪一页 (圆点标在这一页上) */
export function tabOfEngine(engine: PickerEngine): PickerTab {
  return engine === 'qwen' ? 'local' : engine
}

// ---- 每个来源每种性别最多 6 个 (2026-12-11 用户要求): 人工挑的短名单, 不是截断目录 ----
export const SHORTLIST_MAX = 6

/**
 * 短名单: 默认 / 推荐在前, 普通话优先, 再各留一两个粤语 / 英语; 想换名字改这里。
 * 都用音色 id。
 */
export const SHORTLISTS = {
  edge: {
    female: ['zh-TW-HsiaoChenNeural', 'zh-CN-XiaoxiaoNeural', 'zh-CN-XiaoyiNeural', 'zh-TW-HsiaoYuNeural', 'zh-HK-HiuMaanNeural', 'en-US-AriaNeural'],
    male: ['zh-CN-YunxiNeural', 'zh-CN-YunjianNeural', 'zh-CN-YunyangNeural', 'zh-TW-YunJheNeural', 'zh-HK-WanLungNeural', 'en-US-AndrewNeural'],
  },
  minimax: {
    female: ['female-chengshu', 'Chinese (Mandarin)_Gentle_Senior', 'Chinese (Mandarin)_Wise_Women', 'Chinese (Mandarin)_News_Anchor', 'Chinese (Mandarin)_Warm_Girl', 'Chinese (Mandarin)_Sweet_Lady'],
    male: ['Chinese (Mandarin)_Gentleman', 'Chinese (Mandarin)_Radio_Host', 'Chinese (Mandarin)_Male_Announcer', 'Chinese (Mandarin)_Lyrical_Voice', 'Chinese (Mandarin)_Gentle_Youth', 'Chinese (Mandarin)_Reliable_Executive'],
  },
  doubao: {
    female: ['zh_female_wenroushunv_uranus_bigtts', 'zh_female_zhixingnv_uranus_bigtts', 'zh_female_liuchangnv_uranus_bigtts', 'zh_female_wenrouxiaoya_uranus_bigtts', 'zh_female_xiaohe_uranus_bigtts', 'zh_female_wanwanxiaohe_moon_bigtts'],
    male: ['zh_male_ruyaqingnian_uranus_bigtts', 'zh_male_ruyayichen_uranus_bigtts', 'zh_male_yuanboxiaoshu_uranus_bigtts', 'zh_male_shenyeboke_uranus_bigtts', 'zh_male_cixingjieshuonan_uranus_bigtts', 'zh_male_xuanyijieshuo_uranus_bigtts'],
  },
  mimo: { female: ['冰糖', '茉莉', 'Mia', 'Chloe'], male: ['苏打', '白桦', 'Milo', 'Dean'] },
  openai: { female: ['marin', 'coral', 'sage', 'shimmer', 'alloy'], male: ['cedar', 'ash', 'ballad', 'echo', 'verse'] },
  custom: { female: [], male: [] },
  bailian: {
    female: ['Cherry', 'Serena', 'Maia', 'Elias', 'Seren', 'Bellona'],
    male: ['Ethan', 'Andre', 'Kai', 'Neil', 'Eldric Sage', 'Arthur'],
  },
} as const

/**
 * 按短名单取女声 / 男声两节。当前在用的音色不在短名单里时, 作为多出的一行放在它那一节最上面,
 * 这样已保存的选择始终看得见、点得到。目录里没有的 id (自定义音色) 不处理。
 */
export function shortlistRows(rows: VoiceRow[], picks: { female: readonly string[]; male: readonly string[] }, currentId?: string): Record<'female' | 'male', VoiceRow[]> {
  const byId = new Map(rows.map(r => [r.id, r]))
  const out: Record<'female' | 'male', VoiceRow[]> = { female: [], male: [] }
  for (const g of ['female', 'male'] as const) {
    out[g] = picks[g].map(id => byId.get(id)).filter((r): r is VoiceRow => !!r).slice(0, SHORTLIST_MAX)
  }
  const cur = currentId === undefined ? undefined : byId.get(currentId)
  if (cur?.gender && !out[cur.gender].some(r => r.id === cur.id)) out[cur.gender].unshift(cur)
  return out
}

/** 系统语音由设备给出, 没有性别: 最多 12 个, 当前选中的一定留着 */
export const SYSTEM_VOICE_MAX = 12
export function capSystemRows(rows: VoiceRow[], currentId: string): VoiceRow[] {
  const kept = rows.slice(0, SYSTEM_VOICE_MAX)
  const cur = rows.find(r => r.id === currentId)
  return cur && !kept.includes(cur) ? [...kept.slice(0, SYSTEM_VOICE_MAX - 1), cur] : kept
}
