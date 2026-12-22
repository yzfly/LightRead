// Against Vite dev on Node 22.13+. Real IndexedDB and SQLite, Tauri file IPC backed by a sandbox.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { chromium } from 'playwright'

const browser = await chromium.launch()
const root = mkdtempSync(join(tmpdir(), 'lightread-detach-'))
const dbPath = join(root, 'lightread.db')
let sql = new DatabaseSync(dbPath)
const hash = data => createHash('sha256').update(data).digest('hex')
const digest = hash('local text')
let locked = false

function invoke(cmd, { query, values, path, rel, bytes }) {
  if (cmd === 'plugin:sql|load') return 'sqlite:lightread.db'
  if (cmd === 'plugin:sql|execute' || cmd === 'plugin:sql|select') {
    const args = Object.fromEntries(values.map((v, i) => ['$' + (i + 1), v]))
    if (cmd === 'plugin:sql|select') return sql.prepare(query).all(args)
    if (!values.length) { sql.exec(query); return [0, 0] }
    return [sql.prepare(query).run(args).changes, 0]
  }
  assert.match(path ?? rel, /^(books|covers)(\/[\w-]+\.\w+)?$/)
  const file = join(root, path ?? rel)
  switch (cmd) {
    case 'plugin:fs|exists': return existsSync(file)
    case 'plugin:fs|mkdir': return mkdirSync(file)
    case 'plugin:fs|write_file': return writeFileSync(file, Buffer.from(bytes))
    case 'plugin:fs|read_file': return Array.from(readFileSync(file))
    case 'library_file_sha256': return hash(readFileSync(file))
    case 'library_file_remove_derived': return rmSync(file + '.v3.epub', { force: true })
    case 'library_file_remove':
      if (locked) throw new Error('locked')
      return rmSync(file)
    default: throw new Error(cmd)
  }
}

try {
  for (const native of [true, false]) {
    const page = await browser.newPage()
    await page.exposeFunction('ipc', invoke)
    async function start() {
      await page.goto((process.env.E2E_BASE ?? 'http://localhost:5173') + '/#/library')
      await page.locator('.library').waitFor()
      await page.evaluate(async native => {
        if (native) {
          const { TauriStorage } = await import('/src/storage/tauri.ts')
          window.__TAURI_INTERNALS__ = {
            invoke: (cmd, args, opts) => window.ipc(cmd, cmd === 'plugin:fs|write_file'
              ? { path: decodeURIComponent(opts.headers.path), bytes: Array.from(args) } : args),
          }
          window.storage = new TauriStorage()
          await window.storage.init()
        } else window.storage = await (await import('/src/storage/index.ts')).getStorage()
      }, native)
    }
    async function restart() {
      await page.goto('about:blank')
      if (native) {
        sql.close()
        sql = new DatabaseSync(dbPath)
      }
      await start()
    }
    await start()
    const { id, list } = await page.evaluate(async () => {
      const id = await storage.addBook({
        title: 'Test', author: '', tags: ['keep'], format: 'txt', fileName: 'Test.txt', addedAt: 12,
        progress: 0.55, location: 'chapter-5', readingSeconds: 135,
      }, new Blob(['local text']), new Blob([new Uint8Array([255, 216, 255, 1])]))
      await storage.addAnnotation({ bookId: id, cfi: 'p', text: 'local', note: 'keep', color: 'yellow', createdAt: 1 })
      const list = await storage.createBooklist('keep')
      await storage.addBooksToBooklist(list, [id])
      return { id, list }
    })
    const file = join(root, 'books', id + '.txt')
    if (native) writeFileSync(file + '.v3.epub', 'cache')
    const read = () => page.evaluate(async ({ id, list }) => ({
      book: await storage.getBook(id), notes: await storage.listAnnotations(id),
      members: await storage.listBooklistBookIds(list), cover: !!await storage.getCoverUrl(id),
    }), { id, list })
    const before = await read()
    const detach = hash => page.evaluate(([id, hash]) => storage.detachBookFile(id, hash), [id, hash])
    if (native) {
      sql.exec('ALTER TABLE books DROP COLUMN local_file_removed')
      await restart()
      assert.deepEqual(await read(), before, 'existing library migrated')
      sql.exec('CREATE TRIGGER blocked BEFORE UPDATE OF cloud_hash ON books BEGIN SELECT RAISE(IGNORE); END')
      await assert.rejects(detach(digest))
      assert.equal(readFileSync(file, 'utf8'), 'local text')
      sql.exec('DROP TRIGGER blocked')
    }
    await assert.rejects(detach(hash('other')))
    await page.evaluate(id => storage.updateBook(id, { noSync: true }), id)
    await assert.rejects(detach(digest))
    await page.evaluate(id => storage.updateBook(id, { noSync: undefined }), id)
    if (native) {
      locked = true
      await assert.rejects(detach(digest), /locked/)
      locked = false
      assert.deepEqual(await read(), before)
      assert.equal(readFileSync(file, 'utf8'), 'local text')
    }
    await detach(digest)
    if (native) {
      assert.equal(existsSync(file), false)
      assert.equal(existsSync(file + '.v3.epub'), false)
    }
    await restart()
    assert.deepEqual(await read(), { ...before, book: { ...before.book, cloudHash: digest, localFileRemoved: true } })
    await assert.rejects(page.evaluate(id => storage.getBookFile(id), id))
    await page.evaluate(id => storage.attachBookFile(id, new Blob(['local text'])), id)
    assert.deepEqual(await read(), before)
    assert.equal(await page.evaluate(async id => (await storage.getBookFile(id)).text(), id), 'local text')
    await page.close()
    console.log('PASS', native ? 'SQLite + file IPC' : 'IndexedDB', 'detach, reopen and restore')
  }
} finally {
  await browser.close()
  sql.close()
  rmSync(root, { recursive: true, force: true })
}
