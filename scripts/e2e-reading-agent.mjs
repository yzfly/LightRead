// Run against an App build. Use only synthetic records and the public format corpus.
// LIVE_AGENT=1 asks the trial service a real multi-step question about the test library.
import { chromium, webkit } from 'playwright'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
const corpus = process.env.LIGHTREAD_CORPUS_DIR || join(homedir(), '.cache/lightread-format-corpus')
const base = process.env.E2E_BASE || 'http://localhost:4173'
const live = process.env.LIVE_AGENT === '1'
const browser = await (process.env.WEBKIT ? webkit : chromium).launch()
try {
  const p = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })
  p.setDefaultTimeout(live ? 90000 : 15000)
  const errors = []
  p.on('pageerror', e => errors.push(e.message))
  // The native update check is unrelated to AI and the mirror blocks browser CORS.
  await p.route('**/LightRead/releases?*', route => route.fulfill({ json: [] }))
  const shot = name => process.env.E2E_OUT ? p.screenshot({path: join(process.env.E2E_OUT, name + '.png')}) : undefined
  await p.goto(base + '/#/library')
  await p.locator('input[type=file][multiple]').setInputFiles([
    'epub/Alice-epub3.epub', 'pdf/Attention-Is-All-You-Need.pdf', 'txt/西遊記-GBK.txt', 'pdf/pdfjs-cmyk-jpeg.pdf',
  ].map(f => join(corpus, f)))
  await p.waitForFunction(() => document.querySelectorAll('.book-card').length === 4)
  await p.evaluate(async () => {
    const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
    const library = pinia._s.get('library')
    const db = await new Promise(resolve => {
      const req = indexedDB.open('lightread')
      req.onsuccess = () => resolve(req.result)
    })
    const tx = db.transaction(['books', 'annotations', 'sources', 'booklists', 'booklistItems'], 'readwrite')
    const store = name => tx.objectStore(name)
    const now = Date.now()
    const alice = library.books.find(b => b.format === 'epub')
    for (const b of library.books) {
      const req = store('books').get(b.id)
      req.onsuccess = () => {
        const data = req.result
        if (b.id === alice.id) Object.assign(data, { title: '爱丽丝漫游奇境', lastReadAt: now, progress: 0.37 })
        else if (b.format === 'txt') Object.assign(data, { title: '私密西游', noSync: true })
        else Object.assign(data, { title: b.fileName.includes('Attention') ? 'Attention' : 'Scan', kind: 'paper' })
        store('books').put(data)
      }
    }
    store('annotations').put({id:'n', bookId:alice.id, text:'Down the rabbit-hole', note:'好奇心让她推开门', cfi:'x', color:'yellow', createdAt:now})
    store('booklists').put({id:'l', name:'童话书单', createdAt:now, updatedAt:now})
    store('booklistItems').put({booklistId:'l', bookId:alice.id, addedAt:now})
    store('sources').put({id:'q',title:'测试书源',kind:'opds',url:'https://invalid.test/private-url',password:'do-not-send',addedAt:now})
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error) })
    db.close()
    await library.addReadingTime(alice.id, 1260)
    await library.addReadingTime(library.books.find(b => b.format === 'txt').id, 3000)
  })
  const requests = []
  if (live) p.on('response', async r => { if (r.url().includes('chat/completions')) console.log('model', r.status(), r.ok() ? '' : (await r.json().catch(() => ({}))).error?.code) })
  const plans = []
  await p.route('**/chat/completions', async route => {
    const messages = route.request().postDataJSON().messages
    requests.push(messages)
    if (live) return route.continue()
    const text = messages[0].content.includes('调度器') ? JSON.stringify({ calls: plans.shift() ?? [] }) : '已查阅 [1]'
    return route.fulfill({ json: { choices: [{ message: { content: text } }] } })
  })
  await p.locator('.nav-item[href$="/ai"]').click()
  await p.locator('.access').waitFor()
  await p.locator('.toast').first().waitFor({state:'hidden'})
  await shot('agent-access')
  assert.equal(requests.length, 0)
  await p.locator('.access .btn-primary').click()
  await shot('agent-welcome')
  const send = async (question, ...steps) => {
    plans.push(...steps, [])
    const index = await p.locator('.aichat-answer').count()
    await p.locator('.aichat-composer textarea').fill(question)
    await p.locator('.aichat-send').click()
    await p.locator('.aichat-answer.done,.aichat-answer.error').nth(index).waitFor()
    const reply = p.locator('.aichat-answer').nth(index)
    if (live) console.log(await reply.innerText())
    assert.equal(await reply.locator('.aichat-error').count(), 0)
    plans.length = 0
    return requests.at(-1).at(-1).content
  }
  const context = await send('我今天读得最久的是哪本书，读了几分钟？查它的书摘和我的想法，再去原文里搜 rabbit，引用一句英文。',
    [{tool:'reading'}], [{tool:'notes',book:'#1'},{tool:'text',book:'#1',query:'rabbit'}])
  await shot('agent-result')
  assert.match(context, /1260/)
  assert.match(context, /好奇心让她推开门/)
  assert.match(context, /"passages":\[\{.*rabbit/i)
  assert.doesNotMatch(JSON.stringify(requests), /私密西游|do-not-send|private-url|3000/)
  if (live) {
    assert.match(await p.locator('.aichat-answer').innerText(), /21|二十一/)
    console.log('live multi-step OK')
  } else {
    await p.locator('.sources summary').click()
    assert.match(await p.locator('.sources').innerText(), /好奇心/)
    assert.match(await send('论文第一页', [{tool:'text',book:'Attention',start:1}]), /"unit":"page".*attention/i)
    assert.match(await send('扫描件', [{tool:'text',book:'Scan'}]), /"passages":\[\]/)
    const lists = await send('书单和书源', [{tool:'lists'},{tool:'sources'},{tool:'preferences'},{tool:'books'}])
    for (const expected of ['童话书单','测试书源','fontSize','progressPercent']) assert.ok(lists.includes(expected), expected)
    assert.doesNotMatch(JSON.stringify(requests), /私密西游|do-not-send|private-url/)
    await p.locator('.scope').click()
    assert.equal(await p.locator('.aichat-user').count(), 0)
    await p.locator('.access input').check()
    await p.locator('.access .btn-primary').click()
    assert.match(await send('西游开头', [{tool:'text',book:'私密西游',query:'悟空'}]), /"passages":\[\{.*悟空/)
    assert.equal(await p.locator('.aichat-user').count(), 1)
    await p.evaluate(() => { document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('settings').aiModel = 'changed' })
    await p.locator('.access').waitFor()
    assert.equal(await p.locator('.aichat-user').count(), 0)
    console.log('agent tools, source navigation, privacy and model switch OK')
  }
  assert.deepEqual(errors, [])
} finally { await browser.close() }
