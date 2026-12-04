/**
 * 翻页动画基准 (issue #30: 安卓翻页模式翻页卡顿)。App 界面, 手机视口, 主线程降速, 逐次记录每次翻页的帧。
 *
 *   LIGHTREAD_UI=mobile npx vite build && npx vite preview --port 4190 --strictPort &
 *   E2E_BASE=http://localhost:4190 node scripts/perf-page-turn.mjs
 *
 * 环境变量:
 *   BOOKS      逗号分隔的书 (默认取格式语料缓存里的 紅樓夢.epub, 再从 西遊記.txt 派生一本去掉回目的长 TXT)
 *   TURNS      每本书每种手势翻几次 (默认 20, 先往后再往回各一半)
 *   CPU        CDP CPU 降速倍数 (默认 4, 只降渲染进程主线程)
 *   GESTURES   tap,swipe (默认两种); zone = 关掉单手翻页、工具栏开着时轻点上下分区 (翻页同时收起磨砂工具栏)
 *   GAP        两次翻页之间等多久 (毫秒, 默认 600; 轻点下一页另加 260ms 双击间隔)
 *   OUT        结果 JSON (默认 /tmp/lightread-perf-page-turn.json)
 *   ONLY       只跑书名含这段文字的书;  TRACE_OUT  另存原始 Chrome 跟踪 (<前缀>-<序号>.json)
 *   PROFILE_OUT  另存 JS CPU 剖析 (<前缀>-<序号>.cpuprofile); 剖析会拖慢运行, 带它跑出的数字不报
 *
 * 每次翻页记录 (都在页面时钟上):
 *   latency   手指抬起 (轻点) / 按下 (滑动) 到正文第一次移动的那一帧
 *   frames    动画窗口内 (第一次移动 → 停稳) 的帧间隔: dropped (>33ms)、worst、p95
 *   after     停稳后 300ms 内的最长帧 (翻页后的同步工作, 挡住下一次输入)
 *   landed    停稳后正文是否正好落在整页上, 页码是否按方向变了一页
 * 位置取当前章节 iframe 的 getBoundingClientRect().left: 滚动和 transform 都算进去, 与实现无关。
 * 帧来自 requestAnimationFrame: 它量的是主线程出帧; 合成线程自己跑的动画在主线程忙时仍可能流畅,
 * 所以另记 Chrome 跟踪里合成器实际提交的帧 (compositorFrames / compositorGaps)。
 */
import { chromium } from 'playwright'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

const base = process.env.E2E_BASE ?? 'http://localhost:4190'
const corpus = join(homedir(), '.cache/lightread-format-corpus')
const TURNS = Number(process.env.TURNS ?? 20)
const GAP = Number(process.env.GAP ?? 600)
const CPU = Number(process.env.CPU ?? 4)
const GESTURES = (process.env.GESTURES ?? 'tap,swipe').split(',')
const OUT = process.env.OUT ?? '/tmp/lightread-perf-page-turn.json'
const sleep = ms => new Promise(r => setTimeout(r, ms))

function books() {
  if (process.env.BOOKS) return process.env.BOOKS.split(',').map(path => ({ name: basename(path), buffer: readFileSync(path) }))
  const list = []
  // 羅生門.epub 等 Gutenberg 短书的正文页满是链接, 轻点落在链接上不翻页, 不适合量翻页
  for (const file of ['epub/紅樓夢.epub']) {
    const path = join(corpus, file)
    if (existsSync(path)) list.push({ name: basename(path), buffer: readFileSync(path) })
  }
  const big = join(corpus, 'txt/西遊記.txt')
  if (existsSync(big)) {
    // 一整章的超长 TXT: 去掉回目行, 分章规则找不到章节
    const text = readFileSync(big, 'utf8').split(/\r?\n/).filter(line => !/^\s*第[〇零一二三四五六七八九十百千0-9]+[回章]/.test(line)).join('\n')
    list.push({ name: '西遊記-一整章.txt', buffer: Buffer.from(text.slice(0, 400_000)) })
  }
  if (process.env.ONLY) return list.filter(book => book.name.includes(process.env.ONLY))
  if (!list.length) throw new Error(`没有可用的书: 先 npm run corpus:fetch, 或用 BOOKS 指定`)
  return list
}

const pct = (list, p) => {
  if (!list.length) return 0
  const sorted = [...list].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]
}
const round = n => Math.round(n * 10) / 10

/** 页面里: 每帧记下时间和正文位置, 输入时间由各章节文档的捕获监听记下 */
function instrument() {
  const view = document.querySelector('foliate-view')
  const r = view.renderer
  window.__turn = { samples: [], inputs: [] }
  const frameOf = () => r.getContents?.()[0]?.doc?.defaultView?.frameElement
  const clock = doc => doc.defaultView.performance.timeOrigin - performance.timeOrigin
  const hook = doc => {
    if (!doc || doc.__perfHooked) return
    doc.__perfHooked = true
    // 窗口捕获阶段早于阅读页挂在文档上的捕获监听 (轻点时它会 stopImmediatePropagation)
    for (const type of ['touchstart', 'touchend']) doc.defaultView.addEventListener(type, e => {
      window.__turn.inputs.push({ type, t: e.timeStamp + clock(doc) })
    }, { capture: true })
  }
  for (const c of r.getContents()) hook(c.doc)
  r.addEventListener('load', e => hook(e.detail.doc))
  const tick = now => {
    const frame = frameOf()
    const rect = frame?.getBoundingClientRect()
    window.__turn.samples.push([now, rect ? rect.left : NaN, rect ? rect.top : NaN, r.getContents?.()[0]?.index ?? -1])
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

async function openBook(page, book) {
  await page.goto(base + '/#/library', { waitUntil: 'networkidle' })
  await page.locator('input[type=file][multiple]').setInputFiles({ name: book.name, mimeType: 'application/octet-stream', buffer: book.buffer })
  const card = page.locator('.book-card').first()
  await card.waitFor({ timeout: 120_000 })
  await card.click()
  await page.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.body, null, { timeout: 120_000 })
  // 竖屏默认是滚动; 读者在翻页模式下翻页卡顿, 所以显式选翻页
  await page.evaluate(() => {
    const s = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings')
    s.setReaderPreference('portraitScroll', false)
    s.setReaderPreference('flow', 'paginated')
  })
  await page.waitForFunction(() => document.querySelector('foliate-view').renderer.getAttribute('flow') === 'paginated')
  // 从中间的长章节开始, 翻页不碰到章节边界 (章节边界另外数)
  const info = await page.evaluate(async () => {
    const view = document.querySelector('foliate-view')
    const sections = view.book.sections
    const sizes = sections.map(s => s.size ?? 0)
    let index = 0
    for (let i = 0; i < sizes.length; i++) if (sizes[i] > sizes[index] && i > 0) index = i
    if (sections.length === 1) index = 0
    await view.goTo(index)
    return { sections: sections.length, index }
  })
  await sleep(1500)
  info.pages = await page.evaluate(() => document.querySelector('foliate-view').renderer.pages)
  info.dir = await page.evaluate(() => document.querySelector('foliate-view').book.dir ?? 'ltr')
  return info
}

/** 工具栏开着时单击只收起工具栏: 先收起, 翻页都在沉浸状态下量 */
async function hideBars(page, cdp, viewport) {
  await page.evaluate(() => localStorage.setItem('lightread.oneHandTip', '1'))
  for (let i = 0; i < 3 && await page.locator('.reader.bars-on').count(); i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: viewport.width / 2, y: viewport.height / 2, id: 1 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await sleep(1200)
  }
}

async function gesture(cdp, kind, forward, viewport) {
  const y = Math.round(viewport.height * 0.62)
  if (kind === 'zone') {
    const zoneY = Math.round(viewport.height * (forward ? 0.85 : 0.15))
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 180, y: zoneY, id: 1 }] })
    await sleep(40)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    return
  }
  if (kind === 'tap') {
    // App 默认单手翻页: 整屏单击下一页 (等一个双击间隔); 往回翻用下滑
    if (forward) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y, id: 1 }] })
      await sleep(40)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else {
      const y0 = Math.round(viewport.height * 0.35)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 180, y: y0, id: 1 }] })
      for (let k = 1; k <= 6; k++) {
        await sleep(16)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 180, y: y0 + 30 * k, id: 1 }] })
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    return
  }
  // 横滑: 8 步 × 16ms, 共 200px; 左滑下一页 (横排从左到右的书)
  const x0 = forward ? 290 : 70, step = forward ? -25 : 25
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y, id: 1 }] })
  for (let k = 1; k <= 8; k++) {
    await sleep(16)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + step * k, y, id: 1 }] })
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** 一次翻页的指标: 输入后的样本里找第一次移动与停稳 */
function analyse(samples, input, kind) {
  const after = samples.filter(s => s[0] >= input - 1)
  if (after.length < 3) return { error: 'no frames' }
  // 横排翻页动 left, 竖排 (vertical-rl) 翻页动 top; 两者只会动一个
  const pos = s => s[1] + s[2]
  const x0 = pos(after[0]), sec0 = after[0][3]
  let first = -1, last = -1
  for (let i = 1; i < after.length; i++) {
    if (Math.abs(pos(after[i]) - pos(after[i - 1])) > 0.5 || after[i][3] !== after[i - 1][3]) {
      if (first < 0) first = i
      last = i
    }
  }
  if (first < 0) return { error: 'did not move', x0 }
  const anim = after.slice(Math.max(0, first - 1), last + 2)
  const gaps = anim.slice(1).map((s, i) => s[0] - anim[i][0])
  const settledAt = after[last][0]
  const tail = after.filter(s => s[0] > settledAt && s[0] <= settledAt + 300)
  const tailGaps = tail.slice(1).map((s, i) => s[0] - tail[i][0])
  return {
    latency: round(after[first][0] - input),
    duration: round(settledAt - after[first][0]),
    frames: gaps.length,
    dropped: gaps.filter(g => g > 33).length,
    worst: round(Math.max(0, ...gaps)),
    p95: round(pct(gaps, 0.95)),
    afterWorst: round(Math.max(0, ...tailGaps)),
    moved: round(pos(after[last]) - x0),
    crossedSection: after[last][3] !== sec0,
    gaps: gaps.map(g => Math.round(g)),
    kind,
  }
}

/**
 * Chrome 跟踪里的帧报告 (PipelineReporter, 与 Chrome 自己的流畅度指标同源): 动画窗口内
 * 实际显示的帧 (presented)、该出却没出的帧 (dropped, 只数影响流畅度的), 以及显示帧之间的最长间隔。
 */
function compositorFrames(events, windows) {
  const reports = events
    .filter(e => e.name === 'PipelineReporter' && e.ph === 'b' && e.args?.frame_reporter)
    .map(e => ({ t: e.ts / 1000, state: e.args.frame_reporter.state, smooth: e.args.frame_reporter.affects_smoothness }))
    .sort((a, b) => a.t - b.t)
  const main = new Set(events.filter(e => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map(e => `${e.pid}:${e.tid}`))
  const mainTasks = events
    .filter(e => e.ph === 'X' && e.name === 'ThreadControllerImpl::RunTask' && main.has(`${e.pid}:${e.tid}`))
    .map(e => ({ start: e.ts / 1000, end: (e.ts + e.dur) / 1000 }))
  return windows.map(([from, to]) => {
    const inside = reports.filter(r => r.t >= from && r.t <= to)
    const shown = inside.filter(r => r.state === 'STATE_PRESENTED_ALL' || r.state === 'STATE_PRESENTED_PARTIAL').map(r => r.t)
    const gaps = shown.slice(1).map((t, i) => t - shown[i])
    // 渲染进程主线程在窗口内的忙碌时间 (顶层任务之和): 主线程驱动的动画每帧都要它
    const busy = mainTasks.filter(t => t.end > from && t.start < to).reduce((sum, t) => sum + Math.min(to, t.end) - Math.max(from, t.start), 0)
    const longest = Math.max(0, ...mainTasks.filter(t => t.end > from && t.start < to).map(t => t.end - t.start))
    return {
      mainBusy: round(busy / Math.max(1, to - from) * 100),
      mainLongest: round(longest),
      presented: shown.length,
      dropped: inside.filter(r => r.state === 'STATE_DROPPED' && r.smooth).length,
      worst: round(Math.max(0, ...gaps)),
    }
  })
}

const summary = list => {
  const ok = list.filter(r => !r.error)
  const all = key => ok.map(r => r[key])
  return {
    turns: list.length,
    errors: list.filter(r => r.error).length,
    landingErrors: ok.filter(r => r.landed === false).length,
    latencyP50: round(pct(all('latency'), 0.5)),
    latencyP95: round(pct(all('latency'), 0.95)),
    turnsWithDrop: ok.filter(r => r.dropped > 0).length,
    droppedFrames: all('dropped').reduce((a, b) => a + b, 0),
    worstFrameP50: round(pct(all('worst'), 0.5)),
    worstFrameMax: round(Math.max(0, ...all('worst'))),
    frameP95Median: round(pct(all('p95'), 0.5)),
    afterWorstP50: round(pct(all('afterWorst'), 0.5)),
    compositorWorstP50: round(pct(ok.map(r => r.compositor?.worst ?? 0), 0.5)),
    compositorDropped: ok.reduce((a, r) => a + (r.compositor?.dropped ?? 0), 0),
    mainBusyP50: round(pct(ok.map(r => r.compositor?.mainBusy ?? 0), 0.5)),
    mainLongestP50: round(pct(ok.map(r => r.compositor?.mainLongest ?? 0), 0.5)),
  }
}

const browser = await chromium.launch({ args: ['--enable-gpu-benchmarking'] })
const results = []
try {
  for (const book of books()) {
    const viewport = { width: 360, height: 780 }
    const context = await browser.newContext({ viewport, deviceScaleFactor: 3, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'zh-CN' })
    await context.route('https://api.github.com/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tag_name: 'v0.0.0', body: '', published_at: '2026-01-01', assets: [] }) }))
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    const cdp = await context.newCDPSession(page)
    const info = await openBook(page, book)
    const rtl = info.dir === 'rtl'
    console.log(`\n# ${book.name}: ${info.sections} 节, 从第 ${info.index} 节开始, 本节 ${info.pages} 页, 方向 ${info.dir}`)
    await page.evaluate(instrument)
    for (const kind of GESTURES) {
      await cdp.send('Tracing.start', { categories: process.env.TRACE_CATS ?? 'toplevel,devtools.timeline,disabled-by-default-devtools.timeline.frame,cc,viz', transferMode: 'ReturnAsStream' })
      // 跟踪时钟与页面 performance.now() 只差起点: 打一个时间戳对齐
      const alignAt = await page.evaluate(() => { console.timeStamp('perf-page-turn-align'); return performance.now() })
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU })
      if (process.env.PROFILE_OUT) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start') }
      const turns = []
      await hideBars(page, cdp, viewport)
      // zone: 关掉单手翻页, 工具栏开着时轻点上 / 下分区翻页 (翻页同时收起工具栏, 磨砂工具栏盖在翻动的正文上)
      await page.evaluate(oneHand => { document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').oneHandTurn = oneHand }, kind !== 'zone')
      for (let i = 0; i < TURNS; i++) {
        const forward = i < TURNS / 2
        if (kind === 'zone') {
          for (let k = 0; k < 3 && !(await page.locator('.reader.bars-on').count()); k++) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: viewport.width / 2, y: viewport.height / 2, id: 1 }] })
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
            await sleep(500)
          }
        }
        const before = await page.evaluate(() => {
          const r = document.querySelector('foliate-view').renderer
          window.__turn.samples.length = 0
          window.__turn.inputs.length = 0
          return { page: r.page, index: r.getContents()[0]?.index }
        })
        if (kind !== 'zone' && await page.locator('.reader.bars-on').count()) await hideBars(page, cdp, viewport)
        // 滑动方向按书的排版方向: 从右往左的书, 右滑是下一页
        await gesture(cdp, kind, kind === 'swipe' && rtl ? !forward : forward, viewport)
        // 两次翻页的间隔 (从这次输入结束算起); 轻点要多等一个双击间隔 (260ms) 才开始翻
        await sleep(GAP + (kind === 'tap' && forward ? 260 : 0))
        const data = await page.evaluate(() => {
          const r = document.querySelector('foliate-view').renderer
          const frame = r.getContents()[0]?.doc?.defaultView?.frameElement
          const rest = r.start % r.size
          return { ...window.__turn, page: r.page, index: r.getContents()[0]?.index, aligned: rest < 0.5 || r.size - rest < 0.5, left: frame?.getBoundingClientRect().left }
        })
        const input = ((kind === 'tap' && forward) || kind === 'zone' ? data.inputs.find(e => e.type === 'touchend') : data.inputs.find(e => e.type === 'touchstart'))?.t
        const result = input == null ? { error: 'no input' } : analyse(data.samples, input, kind)
        if (!result.error) {
          const step = forward ? 1 : -1
          result.landed = data.aligned && (data.index === before.index ? data.page === before.page + step : data.index === before.index + step)
          result.from = before
          result.to = { page: data.page, index: data.index }
          result.window = [input, input + (result.latency ?? 0) + (result.duration ?? 0) + 50]
        }
        turns.push(result)
      }
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
      if (process.env.PROFILE_OUT) writeFileSync(`${process.env.PROFILE_OUT}-${results.length}.cpuprofile`, JSON.stringify((await cdp.send('Profiler.stop')).profile))
      const { stream } = await new Promise(resolve => {
        cdp.once('Tracing.tracingComplete', resolve)
        cdp.send('Tracing.end')
      })
      let raw = ''
      for (;;) {
        const chunk = await cdp.send('IO.read', { handle: stream })
        raw += chunk.base64Encoded ? Buffer.from(chunk.data, 'base64').toString() : chunk.data
        if (chunk.eof) break
      }
      await cdp.send('IO.close', { handle: stream })
      const events = JSON.parse(raw).traceEvents ?? JSON.parse(raw)
      if (process.env.TRACE_OUT) writeFileSync(`${process.env.TRACE_OUT}-${results.length}.json`, raw)
      const align = events.find(e => e.name === 'TimeStamp' && e.args?.data?.message === 'perf-page-turn-align')
      const shift = align ? align.ts / 1000 - alignAt : NaN
      const comp = compositorFrames(events, turns.map(t => t.window ? [t.window[0] + shift, t.window[1] + shift] : [NaN, NaN]))
      turns.forEach((t, i) => { if (!t.error) t.compositor = comp[i] })
      const s = summary(turns)
      results.push({ book: book.name, gesture: kind, cpu: CPU, info, summary: s, turns, errors: [...errors] })
      console.log(`${kind.padEnd(5)} ${JSON.stringify(s)}`)
    }
    await context.close()
  }
} finally {
  await browser.close()
}
writeFileSync(OUT, JSON.stringify({ base, cpu: CPU, turns: TURNS, at: new Date().toISOString(), results }, null, 2))
console.log('\n结果:', OUT)

