/**
 * One voice conversation: microphone and voice over WebRTC, captions and control over its data channel.
 * The request that opens it goes through fetchRemote like every AI request (native HTTP and the reader's proxy in the
 * apps), with the reader's own key; the sound then runs directly between the device and OpenAI.
 */
import { reactive } from 'vue'
import { fetchRemote } from './net'
import { logFeature } from './featureLog.ts'
import { isMasBuild } from './distribution.ts'
import { addCaption, liveErrorOf, LIVE_URL, micErrorOf, spokenTurns, type Caption, type SpokenTurn, type VoiceChatError } from './voiceChatCore.ts'

const CONNECT_MS = 20_000
/** Gathering network addresses can hang on one dead interface; the addresses found by then are enough */
const GATHER_MS = 3_000
const CLOSE_MS = 4_000

/** Linux web views have no WebRTC; the Mac App Store build has no microphone permission */
export const voiceChatOffered = (): boolean =>
  !isMasBuild() && typeof RTCPeerConnection !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

class Failure extends Error {
  readonly code: VoiceChatError
  constructor(code: VoiceChatError) {
    super(code)
    this.code = code
  }
}

export interface VoiceChat {
  state: { phase: 'idle' | 'connecting' | 'live' | 'ended'; muted: boolean; captions: Caption[]; error: VoiceChatError | null; since: number }
  start(key: string, session: unknown): Promise<void>
  toggleMute(): void
  /** Ends it and returns what was said */
  stop(): SpokenTurn[]
}

export function createVoiceChat(): VoiceChat {
  const state = reactive<VoiceChat['state']>({ phase: 'idle', muted: false, captions: [], error: null, since: 0 })
  let release: (() => void) | null = null
  let channel: RTCDataChannel | null = null
  let mic: MediaStream | null = null
  let run = 0

  function finish(error: VoiceChatError | null) {
    if (state.phase === 'ended') return
    logFeature('ai', 'voice', { seconds: state.since ? Math.round((Date.now() - state.since) / 1000) : 0, error: error ?? undefined }, error ? 'warn' : 'info')
    state.phase = 'ended'
    state.error = error
    release?.()
    release = null
  }

  async function start(key: string, session: unknown) {
    const own = ++run
    release?.()
    Object.assign(state, { phase: 'connecting', muted: false, captions: [], error: null, since: 0 })
    const peer = new RTCPeerConnection()
    const sound = new Audio()
    sound.autoplay = true
    const abort = new AbortController()
    let asking = false
    let stream: MediaStream | null = null
    const events = peer.createDataChannel('oai-events')
    channel = events
    let timer = 0
    release = () => {
      clearTimeout(timer)
      // Cancelling a finished request is an error in the native HTTP client
      if (asking) abort.abort()
      stream?.getTracks().forEach(track => track.stop())
      mic = null
      channel = null
      // Tell the service first, or it keeps charging until it notices; the sound stops at once either way
      sound.srcObject = null
      if (events.readyState === 'open') {
        events.send(JSON.stringify({ type: 'session.close' }))
        setTimeout(() => peer.close(), CLOSE_MS)
      } else peer.close()
    }
    const current = () => own === run && state.phase !== 'ended'
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        .catch(e => { throw new Failure(micErrorOf(e)) })
      // Closed while the permission question was open
      if (!current()) return stream.getTracks().forEach(track => track.stop())
      mic = stream
      timer = window.setTimeout(() => { if (current()) finish('network') }, CONNECT_MS)
      stream.getAudioTracks().forEach(track => {
        peer.addTrack(track, stream!)
        track.addEventListener('ended', () => { if (current()) finish('noMic') })
      })
      peer.addEventListener('track', e => { sound.srcObject = new MediaStream([e.track]); void sound.play().catch(() => {}) })
      peer.addEventListener('connectionstatechange', () => { if (peer.connectionState === 'failed' && current()) finish('network') })
      events.addEventListener('close', () => { if (current()) finish('network') })
      events.addEventListener('message', ({ data }) => {
        if (!current()) return
        const event = JSON.parse(String(data))
        if (event.type === 'session.started') {
          clearTimeout(timer)
          state.phase = 'live'
          state.since = Date.now()
        } else if (event.type === 'session.input_transcript.delta') addCaption(state.captions, 'user', event)
        else if (event.type === 'session.output_transcript.delta') addCaption(state.captions, 'assistant', event)
        else if (event.type === 'session.closed') finish(null)
        else if (event.type === 'error') logFeature('ai', 'voice-error', { error: String(event.error?.code ?? event.error?.type ?? '') }, 'warn')
      })
      await peer.setLocalDescription(await peer.createOffer())
      await gathered(peer)
      asking = true
      const res = await fetchRemote(LIVE_URL, undefined, {
        method: 'POST', raw: true, signal: abort.signal,
        headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ session, transport: { type: 'webrtc', sdp: peer.localDescription!.sdp } }),
      }).catch(() => { throw new Failure('network') })
      const text = await res.text()
      asking = false
      if (!res.ok) throw new Failure(liveErrorOf(res.status, text))
      if (!current()) return
      await peer.setRemoteDescription({ type: 'answer', sdp: JSON.parse(text).transport.sdp })
    } catch (e) {
      if (current()) finish(e instanceof Failure ? e.code : 'server')
    }
  }

  return {
    state,
    start,
    toggleMute() {
      state.muted = !state.muted
      mic?.getAudioTracks().forEach(track => { track.enabled = !state.muted })
      if (channel?.readyState === 'open') channel.send(JSON.stringify({ type: state.muted ? 'session.input_audio.mute' : 'session.input_audio.unmute' }))
    },
    stop() {
      if (state.phase === 'connecting' || state.phase === 'live') finish(null)
      run++
      return spokenTurns(state.captions)
    },
  }
}

function gathered(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(done, GATHER_MS)
    peer.addEventListener('icegatheringstatechange', () => { if (peer.iceGatheringState === 'complete') done() })
  })
}
