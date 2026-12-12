// 离线朗读缓存的占用与清除 (src/services/localLlm.ts 的 speechCacheBytes, 设置页与音色面板共用)。
// 2026-12-12 手机上发现: 启动后第一次打开「设置 → AI 助手」, 离线语音一栏不显示缓存占用和「清除缓存」。
// 页面一打开就问缓存多大, 这时原生层的模型状态还没读回来, 被当成「这台设备没有本机语音」答了 0。
// 用 esbuild 把服务打成一个模块, 换掉原生调用 (状态晚一点才返回) 与界面依赖。
// 同一套还测升级后在后台补引擎库: 原生层报告「在下载」时接上它, 下完自己刷新状态。
import test from 'node:test'
import assert from 'node:assert/strict'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SRC = resolve(ROOT, 'src')

const STUBS = {
  'storage/types': 'export const isTauri = () => true',
  'stores/settings': `export const useSettings = () => ({ language: 'zh' })`,
  'services/diagnostics': 'export const logEvent = () => {}',
  'services/confirm': 'export const askConfirm = async () => true',
  i18n: 'export const t = key => key',
  // 原生层: 模型状态过一会儿才返回; 缓存按请求清空
  'tauri-core': `
    export const native = { available: true, bytes: 0, cacheCalls: 0, models: [], download: null }
    export async function invoke(cmd, args) {
      if (cmd === 'local_llm_status') {
        await new Promise(r => setTimeout(r, 20))
        return { available: native.available, models: structuredClone(native.models) }
      }
      if (cmd === 'local_llm_download') return native.download
      if (cmd === 'local_llm_speech_cache') {
        native.cacheCalls++
        if (args.clear) native.bytes = 0
        return native.bytes
      }
      throw new Error('没有模拟的原生命令: ' + cmd)
    }
    export class Channel {}`,
  'tauri-event': 'export const listen = async () => () => {}',
}

const bundle = await build({
  stdin: {
    contents: `export { speechCacheBytes, refreshLocalLlm, localVoiceReady } from './src/services/localLlm.ts'
      export { native } from '@tauri-apps/api/core'`,
    resolveDir: ROOT,
    loader: 'ts',
  },
  plugins: [{
    name: 'stubs',
    setup(b) {
      b.onResolve({ filter: /^@tauri-apps\/api\/(core|event)$/ }, args => ({ path: args.path.endsWith('core') ? 'tauri-core' : 'tauri-event', namespace: 'stub' }))
      b.onResolve({ filter: /^\.\.?\// }, args => {
        if (!args.importer.startsWith(SRC)) return undefined
        const key = relative(SRC, resolve(dirname(args.importer), args.path)).replace(/\.ts$/, '')
        return key in STUBS ? { path: key, namespace: 'stub' } : undefined
      })
      b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: STUBS[args.path], loader: 'js', resolveDir: ROOT }))
    },
  }],
  bundle: true, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'], write: false, logLevel: 'silent',
  define: { __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false', 'process.env.NODE_ENV': '"production"', __APP_PLATFORM__: '"android"' },
})

/** 每次拿一份新的模块 (模型状态从「还没读」开始), 就像刚启动的应用 */
let launches = 0
async function launchApp() {
  const code = `${bundle.outputFiles[0].text}\n// launch ${++launches}`
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}

test('刚启动就问缓存多大: 等模型状态读回来再回答, 不当成没有本机语音', async () => {
  const app = await launchApp()
  app.native.bytes = 124_614_272
  assert.equal(await app.speechCacheBytes(), 124_614_272)
})

test('清除缓存: 刚启动就点也能清掉, 之后占用为 0', async () => {
  const app = await launchApp()
  app.native.bytes = 5_000_000
  assert.equal(await app.speechCacheBytes(true), 0)
  assert.equal(app.native.bytes, 0)
  assert.equal(await app.speechCacheBytes(), 0)
})

test('设备没有本机语音: 不去问原生层, 占用为 0', async () => {
  const app = await launchApp()
  app.native.available = false
  app.native.bytes = 1_000
  assert.equal(await app.speechCacheBytes(), 0)
  assert.equal(app.native.cacheCalls, 0)
})

/** 等到条件成立 (最多 1 秒) */
async function until(cond) {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise(r => setTimeout(r, 10))
  return cond()
}

// 2026-12-12: 安装包不再带语音引擎库, 升级前就有语音模型的读者在后台补下它。补完之前朗读用在线语音;
// 补完后不用打开设置、音色面板或重启, 阅读页 (看着 localVoiceReady) 下一句就用离线语音
test('升级后在后台补引擎库: 接上原生层的下载, 下完自己刷新, 离线语音随即可用', async () => {
  const app = await launchApp()
  const voice = { id: 'qwen3-tts-0.6b-q4', kind: 'tts', size: 766, installed: false, downloaded: 760, running: true, supported: true, reasons: [], crashed: false, speed: 1.6, gpu: false }
  app.native.models = [voice]
  let finish
  app.native.download = new Promise(resolve => { finish = resolve })
  await app.refreshLocalLlm()
  assert.equal(app.localVoiceReady(), false, '还在补, 先用在线语音')
  app.native.models = [{ ...voice, installed: true, running: false, downloaded: 766 }]
  finish()
  assert.equal(await until(() => app.localVoiceReady()), true, '补完后没有任何界面操作也用上离线语音')
})
