// 对移动构建运行。用本地响应检查请求内容，不消耗 AI 额度。
import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright'

const base = process.env.E2E_BASE || 'http://localhost:4173'
const browser = await (process.env.WEBKIT ? webkit : chromium).launch()
try {
  for (const [language, width] of [['zh', 390], ['en', 320]]) {
    const page = await browser.newPage({
      viewport: { width, height: 740 }, hasTouch: true, isMobile: true, serviceWorkers: 'block',
    })
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/LightRead/releases?*', route => route.fulfill({ json: [] }))
    await page.addInitScript(language => {
      localStorage.setItem('lightread-settings', JSON.stringify({ version: 18, language, dailyGoalMinutes: 120 }))
    }, language)
    const requests = []
    await page.route('**/chat/completions', route => {
      requests.push(route.request().postDataJSON().messages)
      if (requests.length === 3) return route.fulfill({ status: 429, json: { error: { code: 'rate' } } })
      return route.fulfill({ json: { choices: [{ message: { content: 'test reply' } }] } })
    })
    const shot = async name => {
      if (process.env.E2E_OUT) await page.screenshot({ path: `${process.env.E2E_OUT}/${language}-${name}.png` })
    }
    await page.goto(base + '/#/library')
    const nav = page.locator('.sidebar .nav-item:visible')
    const tabs = page.locator('.library-tabs a')
    await tabs.first().waitFor()
    assert.equal(await nav.count(), 5)
    assert.equal(await nav.nth(1).innerText(), 'AI')
    await page.locator('.shelf-filters').waitFor()
    await shot('books')
    assert.ok(await tabs.last().evaluate(link => link.getBoundingClientRect().right <= document.querySelector('.today-link').getBoundingClientRect().left))
    await tabs.last().click()
    await page.locator('.library-tabs a[aria-current=page][href$="/papers"]').waitFor()
    assert.equal(await nav.first().getAttribute('aria-current'), 'page')
    await page.locator('input[type=file][multiple]').setInputFiles({
      name: 'private-paper.txt', mimeType: 'text/plain', buffer: Buffer.from('private paper content '.repeat(80)),
    })
    await page.locator('.paper-row').waitFor()
    await page.locator('.toast').first().waitFor({ state: 'hidden' })
    await shot('papers')
    await tabs.first().click()
    await page.locator('.shelf-filters').waitFor()
    assert.equal(await page.locator('.book-card').count(), 0)
    await nav.nth(1).click()
    await page.locator('.access .btn:not(.btn-primary)').click()
    const suggestions = page.locator('.aichat-suggest button')
    await suggestions.first().waitFor()
    await page.locator('.toast').first().waitFor({ state: 'hidden' })
    await shot('help')
    assert.equal(await suggestions.count(), 4)
    await suggestions.first().click()
    await page.locator('.aichat-answer.done').waitFor()
    assert.match(requests[0][0].content, /藏书与论文/)
    assert.doesNotMatch(JSON.stringify(requests[0]), /private-paper|private paper content/)
    await page.locator('.aichat-composer textarea').fill(language === 'zh' ? '听书怎么定时关闭？' : 'How do I set a sleep timer?')
    await page.locator('.aichat-send').click()
    await page.locator('.aichat-answer.done').nth(1).waitFor()
    assert.match(requests[1][0].content, /15 . 30 . 60 . 90/)
    assert.equal(requests[1][1].content, requests[0][1].content)
    await page.locator('.manual-link').click()
    await page.waitForURL('**/#/manual')
    await page.goBack()
    await page.locator('.aichat-answer.done').nth(1).waitFor()
    await page.locator('.aichat-composer textarea').fill(language === 'zh' ? '怎么同步阅读进度？' : 'How do I sync my reading progress?')
    await page.locator('.aichat-send').click()
    await page.locator('.aichat-error').waitFor()
    assert.match(requests[2][0].content, /设置 → 账号与同步/)
    assert.match(requests[2][0].content, /登录同一个邮箱/)
    await page.locator('.reference').click()
    await page.locator('.manual h2', { hasText: '多端同步' }).waitFor()
    assert.match(decodeURIComponent(page.url()), /#8-多端同步$/)
    await nav.first().click()
    await tabs.last().click()
    await page.locator('.paper-row').waitFor()
    if (language === 'zh') {
      await page.locator('.paper-row').click()
      await page.waitForFunction(() => document.querySelector('foliate-view')?.renderer?.getContents?.().length)
      const showToolbar = async () => {
        if (await page.locator('.bar.top.hidden').count()) {
          await page.touchscreen.tap(width / 2, 365)
          await page.touchscreen.tap(width / 2, 365)
        }
      }
      await showToolbar()
      await page.locator('.bar.top button[title="AI 助手"]').click()
      await page.getByText('关于这本书，想问点什么？').waitFor()
      assert.equal(await page.locator('.aichat-user').count(), 0)
      await page.locator('.reader-panel-close').click()
      await showToolbar()
      await page.locator('.bar.top button[title="返回论文"]').click()
      await page.locator('.paper-row').waitFor()
    }
    assert.deepEqual(errors, [])
    await page.close()
    console.log(language, width, 'OK')
  }
} finally {
  await browser.close()
}
