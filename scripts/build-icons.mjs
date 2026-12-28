#!/usr/bin/env node
// Makes every app icon from the three drawings in src-tauri/icons/source:
//   node scripts/build-icons.mjs            (needs Playwright's Chromium, or E2E_CHROME=<path>)
// Use this instead of `npx tauri icon`, which scales one drawing to all sizes. The thin pages need their own drawing when small:
//   app-icon.svg above 72 px, app-icon-small.svg for 27-72 px, app-icon-tiny.svg up to 26 px (sizes as seen, before the pixel ratio).
// Android: adaptive layers are 108dp, of which the launcher shows the middle 72dp. iOS: square and without an alpha channel.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { chromium } from 'playwright'
import { iconPixels, pngHasAlpha } from './build-ios-icons.mjs'

const ICONS = 'src-tauri/icons'
const PLATE = '<rect width="1024" height="1024" rx="230"/>'
const drawing = Object.fromEntries(['', '-small', '-tiny'].map(n => [n, readFileSync(`${ICONS}/source/app-icon${n}.svg`, 'utf8')]))
const glyph = Object.fromEntries(Object.entries(drawing).map(([n, svg]) => {
  if (!svg.includes(PLATE)) throw new Error(`app-icon${n}.svg: background plate not found`)
  return [n, svg.replace(PLATE, '').replace(/^<svg[^>]*>|<\/svg>\s*$/g, '')]
}))
const pick = seen => (seen > 72 ? '' : seen > 26 ? '-small' : '-tiny')
const svg = (inner, px, box = '0 0 1024 1024') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" width="${px}" height="${px}">${inner}</svg>`

const browser = await chromium.launch({ executablePath: process.env.E2E_CHROME || undefined })
const page = await browser.newPage()
/** RGBA pixels of an SVG */
const pixels = async (source, px) => Buffer.from(await page.evaluate(async ([source, px]) => {
  const img = new Image()
  img.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(source)
  await img.decode()
  const ctx = Object.assign(document.createElement('canvas'), { width: px, height: px }).getContext('2d')
  ctx.drawImage(img, 0, 0, px, px)
  return btoa(Array.from(ctx.getImageData(0, 0, px, px).data, c => String.fromCharCode(c)).join(''))
}, [source, px]), 'base64')

function png(rgba, px, opaque = false) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const n = opaque ? 3 : 4, stride = px * n, raw = Buffer.alloc(px * (stride + 1))
  for (let y = 0; y < px; y++) {
    raw[y * (stride + 1)] = 2 // "up" filter: small files for flat drawings
    for (let x = 0; x < px; x++) for (let c = 0; c < n; c++) {
      raw[y * (stride + 1) + 1 + x * n + c] = rgba[(y * px + x) * 4 + c] - (y ? rgba[((y - 1) * px + x) * 4 + c] : 0)
    }
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(px); head.writeUInt32BE(px, 4); head[8] = 8; head[9] = opaque ? 2 : 6
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

/** Icon with the rounded plate, `px` pixels, seen at `seen` */
const plated = (px, seen = px) => pixels(svg(drawing[pick(seen)].replace(/^<svg[^>]*>|<\/svg>\s*$/g, ''), px), px)
const save = (file, data) => { writeFileSync(file, data); console.log(file, data.length) }

// Windows store tiles, Linux and shared PNGs
for (const file of readdirSync(ICONS).filter(f => f.endsWith('.png'))) {
  const px = file === 'icon.png' ? 512 : file === 'StoreLogo.png' ? 50 : Number(file.match(/\d+/)[0]) * (file.includes('@2x') ? 2 : 1)
  save(join(ICONS, file), png(await plated(px), px))
}

// Windows .ico
{
  const sizes = [32, 16, 24, 48, 64, 256], images = []
  for (const px of sizes) images.push(png(await plated(px), px))
  const head = Buffer.alloc(6 + 16 * sizes.length)
  head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4)
  let at = head.length
  sizes.forEach((px, i) => {
    const e = 6 + 16 * i
    head[e] = head[e + 1] = px % 256; head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6)
    head.writeUInt32LE(images[i].length, e + 8); head.writeUInt32LE(at, e + 12); at += images[i].length
  })
  save(`${ICONS}/icon.ico`, Buffer.concat([head, ...images]))
}

// macOS .icns: PNG entries, plus the old packed format for 16 and 32 px
{
  const pack = plane => {
    const out = []
    for (let i = 0; i < plane.length;) {
      let run = 1
      while (run < 130 && plane[i + run] === plane[i]) run++
      if (run >= 3) { out.push(run + 125, plane[i]); i += run; continue }
      const from = i
      while (i < plane.length && i - from < 128 && !(plane[i] === plane[i + 1] && plane[i] === plane[i + 2])) i++
      out.push(i - from - 1, ...plane.subarray(from, i))
    }
    return Buffer.from(out)
  }
  const entries = []
  for (const [type, px, seen] of [['ic07', 128, 128], ['ic08', 256, 256], ['ic09', 512, 512], ['ic10', 1024, 512], ['ic11', 32, 16], ['ic12', 64, 32], ['ic13', 256, 128], ['ic14', 512, 256]]) entries.push([type, png(await plated(px, seen), px)])
  for (const [type, mask, px] of [['is32', 's8mk', 16], ['il32', 'l8mk', 32]]) {
    const rgba = await plated(px), plane = c => Uint8Array.from({ length: px * px }, (_, i) => rgba[i * 4 + c])
    entries.push([type, Buffer.concat([0, 1, 2].map(c => pack(plane(c))))], [mask, Buffer.from(plane(3))])
  }
  const body = entries.map(([type, data]) => { const h = Buffer.alloc(8); h.write(type); h.writeUInt32BE(data.length + 8, 4); return Buffer.concat([h, data]) })
  const head = Buffer.alloc(8); head.write('icns'); head.writeUInt32BE(body.reduce((n, b) => n + b.length, 8), 4)
  save(`${ICONS}/icon.icns`, Buffer.concat([head, ...body]))
}

// Android: seen at 48-60dp, so always the small drawing
{
  const g = glyph['-small'], layer = '-256 -256 1536 1536', black = '<rect x="-256" y="-256" width="1536" height="1536"/>'
  for (const [density, scale] of [['mdpi', 1], ['hdpi', 1.5], ['xhdpi', 2], ['xxhdpi', 3], ['xxxhdpi', 4]]) {
    const dir = `${ICONS}/android/mipmap-${density}`, legacy = 48 * scale, full = 108 * scale
    save(`${dir}/ic_launcher.png`, png(await plated(legacy, 48), legacy))
    save(`${dir}/ic_launcher_round.png`, png(await pixels(svg(`<circle cx="512" cy="512" r="512"/><g transform="translate(61 61) scale(.88)">${g}</g>`, legacy), legacy), legacy))
    save(`${dir}/ic_launcher_background.png`, png(await pixels(svg(black, full, layer), full), full))
    save(`${dir}/ic_launcher_foreground.png`, png(await pixels(svg(g, full, layer), full), full))
    // Themed icons only use the alpha channel: brightness becomes opacity
    const mono = await pixels(svg(black + g, full, layer), full)
    for (let i = 0; i < mono.length; i += 4) { mono[i + 3] = mono[i]; mono[i] = mono[i + 1] = mono[i + 2] = 255 }
    save(`${dir}/ic_launcher_monochrome.png`, png(mono, full))
  }
}

// iOS
for (const file of readdirSync(`${ICONS}/ios`).filter(f => f.endsWith('.png'))) {
  const px = iconPixels(file), seen = px / Number(file.match(/@(\d)x/)[1])
  const data = png(await pixels(svg(`<rect width="1024" height="1024"/>${glyph[pick(seen)]}`, px), px), px, true)
  if (pngHasAlpha(data)) throw new Error(`${file} has an alpha channel`)
  save(`${ICONS}/ios/${file}`, data)
}

// Web version and website. A maskable icon keeps the drawing inside the middle 80%
save('public/icon-192.png', png(await plated(192, 60), 192))
save('public/icon-512.png', png(await plated(512), 512))
save('public/icon-maskable-512.png', png(await pixels(svg(`<rect width="1024" height="1024"/><g transform="translate(77 77) scale(.85)">${glyph['-small']}</g>`, 512), 512), 512))
for (const dir of ['public', 'site']) save(`${dir}/favicon.svg`, drawing['-small'])
await browser.close()
