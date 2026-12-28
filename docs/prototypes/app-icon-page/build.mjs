#!/usr/bin/env node
// "Page alone", refined: three versions, each drawn for large, small (32-64 px) and tiny (16-24 px) sizes.
//   node docs/prototypes/app-icon-page/build.mjs   writes index.html and svg/*.svg
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const g = v => `rgb(${v},${v},${v})`
let uid = 0
const f = n => n.toFixed(1)
const paint = (tone, x1, y1, x2, y2) => { // a grey, or a gradient from one grey to another
  if (!Array.isArray(tone)) return ['', g(tone)]
  const id = `p${uid++}`
  return [`<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}">${tone.map((v, i) => `<stop offset="${i / (tone.length - 1)}" stop-color="${g(v)}"/>`).join('')}</linearGradient></defs>`, `url(#${id})`]
}
// A lying page. x: outer edge, y: front of the fold, d: depth, gap: at the fold. Tone runs from the outer edge to the fold.
const lying = ({ x, y, d, gap }, tone, right) => {
  const a = 512 - gap / 2, k = (a - x) / 357, X = v => f(a - (507 - v) * k), [defs, c] = paint(tone, x, 0, a, 0)
  const art = `<path d="M${a} ${y}C${X(450)} ${y - 54} ${X(310)} ${y - 68} ${x} ${y - 38}L${f(x + d * 1.14)} ${y - 38 - d}C${X(340)} ${y - 60 - d} ${X(456)} ${y - 46 - d} ${a} ${f(y - d * 1.14)}Z" fill="${c}"/>`
  return defs + (right ? `<g transform="matrix(-1 0 0 1 1024 0)">${art}</g>` : art)
}
// A page in mid-turn, joined to the whole depth of the fold. [tx, ty]: near corner; e, r: how far the far corner sits left and up.
const turning = ({ y, d, gap }, [tx, ty, e, r], tone, rim = gap) => {
  const s = tx - 512, h = y - ty, b = y - d * 1.14, H = b - (ty - r), S = s - e, [defs, c] = paint(tone, 512, y, tx, ty)
  return `${defs}<path d="M512 ${y}C${f(512 + s * .16)} ${f(y - h * .46)} ${f(512 + s * .52)} ${f(ty + h * .2)} ${tx} ${ty}L${tx - e} ${ty - r}C${f(512 + S * .3)} ${f(ty - r + H * .16)} ${f(512 + S * .02)} ${f(b - H * .42)} 512 ${f(b)}Z" fill="${c}"${rim ? ` stroke="#000" stroke-width="${rim}" stroke-linejoin="round" paint-order="stroke"` : ''}/>`
}

const L = { x: 138, y: 770, d: 66, gap: 10 }, M = { x: 104, y: 796, d: 92, gap: 26 }, T = { x: 60, y: 826, d: 136, gap: 56 }
const versions = [
  ['grey', 'Grey page', 'White book, silver page. The page starts in shadow at the fold and turns into the light.', [
    b => lying(b, [226, 255, 255]) + lying(b, [226, 255, 255], 1), (b, t) => turning(b, t, [84, 150, 214])],
    [[-12, -26, [738, 334, 104, 58]], [-12, -30, [744, 318, 132, 74]], [-10, -30, [756, 306, 188, 98]]]],
  ['white', 'White page', 'The other way round: the book rests in grey, and the page you are turning is the only white.', [
    b => { const u = [0, 26, 52][b.gap < 20 ? 0 : b.gap < 50 ? 1 : 2]; return lying(b, [156 + u, 134 + u, 88 + u]) + lying(b, [112 + u, 98 + u, 64 + u], 1) }, (b, t) => turning(b, t, [205, 255, 255])],
    [[-10, -26, [712, 310, 110, 58]], [-10, -30, [716, 298, 140, 74]], [-8, -30, [728, 288, 200, 96]]]],
  ['fan', 'Two pages', 'Flat tones only. A second page follows the first, one shade darker, like a movement caught twice.', [
    b => lying(b, 255) + lying(b, 255, 1), (b, t) => (b.gap < 50 ? turning(b, [t[0] + (b.gap < 20 ? 104 : 112), t[1] + (b.gap < 20 ? 116 : 128), t[2], t[3]], 92) : '') + turning(b, t, 176)],
    [[-20, -22, [656, 298, 92, 46]], [-20, -26, [662, 286, 116, 58]], [-6, -30, [716, 290, 190, 94]]]],
]
const icon = ([, name, , [base, leaf], levels], px) => {
  const n = !px || px > 72 ? 0 : px > 26 ? 1 : 2, b = [L, M, T][n], [dx, dy, t] = levels[n]
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" role="img" aria-label="${name}"${px ? ` style="width:${px}px;height:${px}px"` : ''}><rect width="1024" height="1024" rx="230"/><g transform="translate(${dx} ${dy})">${base(b)}${leaf(b, t)}</g></svg>`
}
mkdirSync(join(here, 'svg'), { recursive: true })
versions.forEach((d, i) => { for (const [n, px] of [['large', 0], ['small', 48], ['tiny', 16]]) writeFileSync(join(here, 'svg', `${i + 1}-${d[0]}-${n}.svg`), icon(d, px).replace(/ style="[^"]*"/, '') + '\n') })
const row = (d, c) => `<div class="row ${c}">${[128, 64, 48, 32, 24, 16].map(px => icon(d, px)).join('')}</div>`
writeFileSync(join(here, 'index.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>LightRead page icon, three versions</title>
<style>
*{box-sizing:border-box;min-width:0}
body{margin:0;background:#e9e9e9;color:#000;font:17px/1.45 "Helvetica Neue",Helvetica,Arial,sans-serif}
main{max-width:1320px;margin:auto;padding:64px max(4vw,16px) 80px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:56px}
svg{display:block;width:100%;height:auto}h2{font-size:26px;font-weight:500;letter-spacing:-.01em;margin:26px 0 4px}p{margin:0;color:#333;min-height:4.4em}
.row{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:18px;margin-top:14px;background:#fff}.row.dark{background:#3a3a3c}.row svg{flex:none}
@media(max-width:900px){main{grid-template-columns:minmax(0,1fr)}p{min-height:0}}
</style></head><body><main>
${versions.map((d, n) => `<article>${icon(d)}<h2>${n + 1}. ${d[1]}</h2><p>${d[2]}</p>${row(d, '')}${row(d, 'dark')}</article>`).join('\n')}
</main></body></html>
`)
