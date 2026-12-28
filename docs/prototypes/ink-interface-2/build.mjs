#!/usr/bin/env node
// Interface mockups for the black, white and grey style: a black frame that holds a white page. Hand-drawn HTML, not the app.
//   node docs/prototypes/ink-interface-2/build.mjs   writes index.html
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))

// The icon without its tile.
const mark = readFileSync(join(here, '../app-icon-page/svg/2-white-large.svg'), 'utf8').replace(/^<svg[^>]*><rect[^>]*>/, '').replace(/<\/svg>\s*$/, '')
const glyph = (cls = '') => `<svg class="${cls}" viewBox="112 262 800 540" aria-hidden="true">${mark}</svg>`
const I = {
  books: 'M5 4v16M9 4v16M13 5l4.5 15M3 20h18', paper: 'M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h7', globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM15.5 8.5l-2 5-5 2 2-5z',
  chart: 'M5 20v-7M12 20V5M19 20v-10', gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4', search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5L20 20', plus: 'M12 5v14M5 12h14',
  back: 'M14 6l-6 6 6 6', list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01', mark: 'M7 4h10v16l-5-4-5 4z', ear: 'M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H5a1 1 0 0 1-1-1zM20 14h-3v6h2a1 1 0 0 0 1-1z', type: 'M5 19L11 5h2l6 14M7.5 14h9',
  prev: 'M18 6l-8 6 8 6zM7 6v12', next: 'M6 6l8 6-8 6zM17 6v12', moon: 'M19 14.5A8 8 0 0 1 9.5 5a8 8 0 1 0 9.500 9.500z', down: 'M7 10l5 5 5-5', ai: 'M12 4l1.8 6.200L20 12l-6.200 1.800L12 20l-1.800-6.200L4 12l6.200-1.800z',
}
const ic = (n, s = 20) => `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 24 24" aria-hidden="true"><path d="${I[n]}"/></svg>`
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('')

// Monochrome covers: ground, ink, drawing on a 300 x 420 board, title position (t: top, b: bottom)
const books = [
  ['阅读与记忆', 36, '#111113', '#fff', range(9, i => `<circle cx="300" cy="420" r="${50 + i * 34}" fill="none" stroke="#fff" stroke-opacity="${.95 - i * .1}" stroke-width="1.600"/>`), 't'],
  ['山野笔记', 68, '#e4e4e6', '#111', '<path d="M0 300L80 210 150 270 220 170 300 250V420H0Z" fill="#b9b9bd"/><path d="M0 350L110 260 190 320 300 230V420H0Z" fill="#7b7b80"/><path d="M0 390L90 330 200 380 300 320V420H0Z" fill="#1a1a1c"/>', 't'],
  ['慢读的力量', 12, '#ffffff', '#111', range(11, i => `<rect x="28" y="${150 + i * i * 2.200}" width="244" height="${1 + i * .5}" fill="#111"/>`), 't'],
  ['一间自己的书房', 0, '#8d8d92', '#fff', '<path d="M110 190h80v110h-80z" fill="#fff"/><path d="M150 190v110M110 245h80" stroke="#8d8d92" stroke-width="4"/><path d="M110 300h80l70 120H40z" fill="#fff" opacity=".22"/>', 't'],
  ['时间的形状', 82, '#1b1b1d', '#fff', range(12, i => `<ellipse cx="150" cy="265" rx="104" ry="36" transform="rotate(${i * 15} 150 265)" fill="none" stroke="#fff" stroke-opacity=".65"/>`), 't'],
  ['城市漫游', 23, '#f4f4f5', '#111', range(9, i => { const h = [90, 150, 70, 200, 120, 240, 100, 170, 60][i]; return `<rect x="${i * 34}" y="${420 - h}" width="32" height="${h}" fill="${['#111', '#8d8d92', '#c9c9cc'][i % 3]}"/>` }), 't'],
  ['写给明天的信', 0, '#d2d2d5', '#111', '<path d="M40 230h220v140H40z" fill="#fff"/><path d="M40 230l110 82 110-82" fill="none" stroke="#111" stroke-width="2"/>', 't'],
  ['思考的边界', 54, '#fff', '#111', '<path d="M150 0h150v420H150z" fill="#111113"/><path d="M150 180a72 72 0 0 0 0 144z" fill="#111113"/><path d="M150 180a72 72 0 0 1 0 144z" fill="#fff"/>', 'l'],
  ['日常的诗意', 0, '#efeff0', '#111', '<path d="M150 400C150 320 146 250 160 170" stroke="#111" stroke-width="2" fill="none"/>' + range(6, i => `<path d="M${152 + i} ${370 - i * 34}q${i % 2 ? 52 : -52}-10 ${i % 2 ? 74 : -74}-46q${i % 2 ? -56 : 56} 2 ${i % 2 ? -74 : 74} 46z" fill="${i % 3 ? '#1a1a1c' : '#9a9a9f'}"/>`), 't'],
  ['万物之间', 5, '#2b2b2e', '#fff', '<path d="M60 220L150 180 240 250 200 340 90 330 60 220 200 340M150 180L90 330 240 250" stroke="#fff" stroke-opacity=".5" fill="none"/>' + [[60, 220, 6], [150, 180, 10], [240, 250, 7], [200, 340, 12], [90, 330, 5]].map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff"/>`).join(''), 't'],
  ['远方的灯火', 0, '#0a0a0b', '#fff', '<path d="M0 330h300" stroke="#fff" stroke-opacity=".35"/><path d="M144 330h12l14 90h-40z" fill="#fff" opacity=".28"/><circle cx="150" cy="318" r="7" fill="#fff"/><circle cx="96" cy="324" r="2.500" fill="#fff" opacity=".7"/><circle cx="214" cy="325" r="2" fill="#fff" opacity=".6"/>', 't'],
  ['好奇心手册', 0, '#fff', '#111', '<path d="M92 236a58 58 0 1 1 86 52c-20 12-28 22-28 46" stroke="#111" stroke-width="22" fill="none"/><circle cx="150" cy="376" r="14" fill="#111"/>', 't'],
]
const cover = (i, cls = '') => {
  const [t, , bg, fg, art, pos] = books[i]
  const title = pos === 'l' ? range(t.length, n => `<text x="40" y="${72 + n * 36}">${t[n]}</text>`) : `<text x="28" y="64">${t.length > 6 ? t.slice(0, 4) : t}</text>${t.length > 6 ? `<text x="28" y="100">${t.slice(4)}</text>` : ''}`
  return `<svg class="cover ${cls}" viewBox="0 0 300 420" role="img" aria-label="${t}"><rect width="300" height="420" fill="${bg}"/>${art}<g fill="${fg}" font-size="29" class="song">${title}</g><path d="M9 0v420" stroke="${bg < '#7' ? '#fff' : '#000'}" stroke-opacity=".12" stroke-width="2"/></svg>`
}
const nav = on => `<aside><div class="brand">${glyph()}<b class="song">轻阅</b></div><nav>${[['books', '藏书'], ['paper', '论文'], ['globe', '书源'], ['chart', '记录']].map(([k, n]) => `<a class="${n === on ? 'on' : ''}">${ic(k)}${n}</a>`).join('')}</nav><a class="set">${ic('gear')}设置</a></aside>`
const bar = (p, c = '') => `<i class="bar ${c}"><i style="width:${p}%"></i></i>`

const library = `<div class="app">${nav('藏书')}<main class="sheet lib">
<header><h1 class="song">藏书</h1><span class="q">${ic('search', 18)}搜索书名、作者或标签</span><button>${ic('plus', 17)}添加书籍</button></header>
<div class="hero">${cover(0)}<div class="ht"><small>继续阅读</small><h2 class="song">阅读与记忆</h2><p>第一章　让阅读留下痕迹</p><div class="go"><button class="w">继续</button>${bar(36, 'inv')}<span>36%</span></div></div>${glyph('motif')}<div class="today"><b class="song">42</b><span>分钟<br>今日已读</span></div></div>
<div class="tabs"><b>全部</b><span>在读</span><span>未读</span><span>读完</span><span>书单</span><em>最近阅读 ${ic('down', 16)}</em></div>
<div class="grid">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0].map(i => `<div>${cover(i)}<h3>${books[i][0]}</h3><p>${books[i][1] ? books[i][1] + '%' : '未读'}</p></div>`).join('')}</div></main></div>`

const P = ['阅读不是把一页页文字搬进记忆，而是在已有的经验之间建立新的联系。当我们合上书，试着用自己的话解释一个观点，知识才开始变成理解。', '注意力是一种有限的资源。工作记忆只能同时处理少量信息，太多标记反而会让重要的内容消失。<mark>留下少数关键概念，给思考留出空白。</mark>', '主动回忆比反复浏览更能暴露理解的缺口。读完一段，先问自己：作者在回答什么问题？这条证据支持了什么结论？', '间隔重复让学习成为一条可以回头走的路。今天写下一个问题，几天后带着新的经验重读，原本陌生的概念就有机会与生活发生联系。', '批判性思维不是急着反对，而是把事实、推断与价值判断分开。好的笔记既记录作者的观点，也保留自己的疑问。', '理解也需要安静的节奏。选择合适的字号，关掉暂时用不到的面板，让视线沿着段落自然移动。读得慢一点，有时能看见更多。', '一本书的价值，并不只在读完的那一刻。与朋友讨论、写下一段解释，都是阅读继续发生的方式。']
const reader = night => `<div class="app read ${night ? 'night' : ''}"><div class="top">${ic('back')}<b>阅读与记忆</b><span>第一章　让阅读留下痕迹</span><i></i>${['list', 'mark', 'ear', 'ai', 'search', 'type', 'moon'].map(n => ic(n)).join('')}</div>
<div class="spread song"><article><h2>第一章<br>让阅读留下痕迹</h2><p>${P[0]}</p><p>${P[1]}</p>${night ? '' : '<div class="pop"><span>划线</span><span>想法</span><span>翻译</span><span>问 AI</span></div>'}<p>${P[2]}</p><p>${P[3].slice(0, 41)}</p><u>12</u></article><article><p>${P[3]}</p><p>${P[4]}</p><p>${P[5]}</p><p>${P[6]}</p><p>${P[0].slice(0, 40)}</p><u>13</u></article></div>
<div class="foot"><span>第一章</span>${bar(36, 'inv')}<span>36%</span></div></div>`

const week = [['一', 60], ['二', 53], ['三', 46], ['四', 39], ['五', 32], ['六', 25], ['日', 42]]
const stats = `<div class="app">${nav('记录')}<main class="sheet st"><header><h1 class="song">记录</h1><span class="seg"><b>周</b><span>月</span><span>年</span></span></header>
<div class="big"><div><b class="song">42</b><p>分钟，今日已读<br><span>再读 18 分钟完成目标</span></p></div><div><b class="song">12</b><p>天，连续阅读<br><span>最长的一次</span></p></div></div>
<div class="bars">${week.map(([d, m], i) => `<div class="${i === 6 ? 'on' : ''}"><span>${m}</span><i style="height:${m * 5.300}px"></i><em>${d}</em></div>`).join('')}<hr></div>
<div class="sum"><p><b>4 小时 57 分</b>本周</p><p><b>42 分钟</b>日均</p><p><b>4 本</b>读过</p><p><b>25.4 小时</b>累计</p></div></main></div>`

const tabbar = on => `<div class="tabbar">${[['books', '藏书'], ['ai', 'AI'], ['globe', '书源'], ['chart', '记录'], ['gear', '设置']].map(([k, n]) => `<span class="${n === on ? 'on' : ''}">${ic(k, 23)}${n}</span>`).join('')}</div>`
const time = '<div class="time">9:41</div>'
const pLib = `<div class="ph">${time}<div class="ptop"><h1 class="song">藏书</h1>${ic('search', 23)}${ic('plus', 24)}</div><div class="phero">${glyph('motif')}<small>继续阅读</small><h2 class="song">阅读与记忆</h2><div class="go"><button class="w">继续</button>${bar(36, 'inv')}<span>36%</span></div></div>
<div class="psheet"><div class="tabs"><b>全部</b><span>在读</span><span>未读</span><span>读完</span><span>书单</span></div><div class="grid">${[1, 2, 3, 4, 5, 7].map(i => `<div>${cover(i)}<h3>${books[i][0]}</h3><p>${books[i][1] ? books[i][1] + '%' : '未读'}</p></div>`).join('')}</div></div>${tabbar('藏书')}</div>`
const pRead = night => `<div class="ph pr song ${night ? 'night' : ''}">${time}<h2>第一章<br>让阅读留下痕迹</h2>${P.slice(0, 4).map(p => `<p>${p}</p>`).join('')}<div class="pf"><span>让阅读留下痕迹</span><span>36%</span></div></div>`
const pListen = `<div class="ph pl">${time}<div class="ptop">${ic('down', 25)}<span>正在朗读</span>${ic('list', 22)}</div>${cover(0, 'xl')}<h2 class="song">阅读与记忆</h2><p class="line song">留下少数关键概念，<br>给思考留出空白。</p>${bar(58, 'inv')}<div class="tt"><span>06:12</span><span>还剩 3 分钟</span></div><div class="ctl"><span>1.0×</span>${ic('prev', 30)}<button class="play"><svg width="30" height="30" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="#0a0a0b"/></svg></button>${ic('next', 30)}${ic('moon', 24)}</div></div>`
const pStat = `<div class="ph ps">${time}<div class="ptop"><h1 class="song">记录</h1></div><div class="ring"><svg viewBox="0 0 200 200"><circle cx="100" cy="100" r="92" fill="none" stroke="#2a2a2d" stroke-width="3"/><circle cx="100" cy="100" r="92" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" pathLength="100" stroke-dasharray="70 100" transform="rotate(-90 100 100)"/></svg><b class="song">42</b><span>分钟，今日已读</span></div><div class="psheet"><div class="row"><b>本周</b><span>4 小时 57 分</span></div><div class="bars">${week.map(([d, m], i) => `<div class="${i === 6 ? 'on' : ''}"><i style="height:${m * 1.900}px"></i><em>${d}</em></div>`).join('')}</div><div class="row s"><b>连续阅读</b><span>12 天</span></div><div class="row s"><b>累计阅读</b><span>25.4 小时</span></div></div>${tabbar('记录')}</div>`

const desk = (h, cap) => `<figure class="d"><div class="fit" data-w="1360" data-h="850">${h}</div><figcaption>${cap}</figcaption></figure>`
const phone = (h, cap) => `<figure class="p"><div class="fit" data-w="390" data-h="844">${h}</div><figcaption>${cap}</figcaption></figure>`
writeFileSync(join(here, 'index.html'), `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>LightRead interface, second design</title>
<style>
*{box-sizing:border-box;min-width:0;margin:0}
body{background:#cfcfd2;color:#111;font:15px/1.5 -apple-system,"PingFang SC","Helvetica Neue","Noto Sans CJK SC",sans-serif;-webkit-font-smoothing:antialiased}
.song{font-family:"Songti SC","Noto Serif CJK SC","Source Han Serif SC",serif}
.wrap{max-width:1480px;margin:auto;padding:72px max(4vw,16px) 96px;display:grid;gap:72px}
figcaption{margin-top:18px;font-size:16px;color:#3a3a3d}
.fit{overflow:hidden;position:relative;border-radius:14px;box-shadow:0 40px 80px -30px #0009}.fit>*{transform-origin:0 0;position:absolute;left:0;top:0}
.p .fit{border-radius:13%/6%}.phones{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:clamp(16px,3vw,44px)}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:clamp(16px,3vw,44px)}
.ic{fill:none;stroke:currentColor;stroke-width:1.600;stroke-linecap:round;stroke-linejoin:round;flex:none}
button{font:500 14px/1 inherit;font-family:inherit;border:0;background:#0a0a0b;color:#fff;height:38px;padding:0 18px;border-radius:19px;display:inline-flex;align-items:center;gap:7px;white-space:nowrap}button.w{background:#fff;color:#0a0a0b;padding:0 24px}
.bar{display:block;height:2px;background:#e2e2e4;flex:1}.bar i{display:block;height:100%;background:#111}.bar.inv{background:#ffffff2e}.bar.inv i{background:#fff}
.cover{display:block;width:100%;height:auto;border-radius:3px;box-shadow:0 0 0 .5px #0002,0 10px 22px -10px #0006}

.app{width:1360px;height:850px;background:#0a0a0b;color:#111;display:flex}
aside{width:196px;padding:26px 14px 22px;color:#8f8f94;display:flex;flex-direction:column}
.brand{display:flex;align-items:center;gap:11px;padding:0 12px 34px;color:#fff;font-size:21px}.brand svg{width:38px}
aside a{display:flex;align-items:center;gap:13px;height:44px;padding:0 12px;border-radius:10px;font-size:15px}aside a.on{color:#fff;background:#1c1c1f}nav{display:grid;gap:4px;flex:1;align-content:start}
.sheet{flex:1;margin:10px 10px 10px 0;background:#fff;border-radius:16px;padding:32px 44px 0;overflow:hidden}
header{display:flex;align-items:center;gap:22px;margin-bottom:26px}header h1{font-size:36px;line-height:1;font-weight:600;flex:1;letter-spacing:.02em}
.q{display:flex;align-items:center;gap:9px;color:#77777c;font-size:14px;width:250px;padding-bottom:7px;border-bottom:1px solid #d9d9dc}
.hero{position:relative;height:226px;background:#000;border-radius:14px;color:#fff;display:flex;gap:32px;padding:28px 32px;overflow:hidden}
.hero .cover{width:122px;flex:none;box-shadow:0 0 0 1px #ffffff26,0 18px 30px -8px #000}.ht{width:360px;position:relative}.hero small,.phero small{color:#9a9a9f;font-size:13px}.hero h2{font-size:33px;font-weight:600;line-height:1.2;margin:6px 0 5px}.hero p{color:#a9a9ae;font-size:14px}
.go{display:flex;align-items:center;gap:16px;margin-top:26px;font-size:13px;color:#b9b9be}
.motif{position:absolute;width:262px;right:218px;top:24px}.today{position:absolute;right:32px;bottom:26px;display:flex;align-items:flex-end;gap:10px;font-size:13px;color:#a9a9ae;line-height:1.45}.today b{font-size:54px;line-height:.86;color:#fff;font-weight:500}
.tabs{display:flex;gap:30px;margin:30px 0 22px;font-size:15px;color:#77777c}.tabs b{color:#111;font-weight:600;padding-bottom:7px;border-bottom:2px solid #111}.tabs em{margin-left:auto;font-style:normal;display:flex;align-items:center;gap:4px;font-size:14px}
.grid{display:grid;grid-template-columns:repeat(7,1fr);gap:28px 26px}.grid h3{font-size:14px;font-weight:500;margin-top:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.grid p{font-size:12.500px;color:#77777c}

.read{flex-direction:column}.top{height:54px;display:flex;align-items:center;gap:20px;padding:0 24px;color:#a4a4a9;font-size:14px}.top b{color:#fff;font-weight:500}.top i{flex:1}
.spread{flex:1;margin:0 10px;border-radius:14px;display:grid;grid-template-columns:1fr 1fr;overflow:hidden;background:linear-gradient(90deg,#fff 40%,#f1f1f2 47.500%,#dcdcde 50%,#f4f4f5 52%,#fff 60%);font-size:20px;line-height:2.05}.spread u{position:absolute;bottom:26px;left:0;right:0;text-align:center;text-decoration:none;font-size:13px;color:#8f8f94}
.spread article{padding:56px 76px 0 84px;position:relative}.spread article+article{padding:62px 84px 0 76px}.spread h2,.pr h2{font-size:30px;line-height:1.45;font-weight:600;margin-bottom:30px}.spread p{text-align:justify;margin-bottom:18px;text-indent:2em}
mark{background:none;color:inherit;box-shadow:inset 0 -.55em #dedee1}
.pop{position:absolute;left:250px;margin-top:-10px;background:#0a0a0b;color:#fff;border-radius:12px;display:flex;padding:0 8px;font:14px/42px "PingFang SC","Noto Sans CJK SC",sans-serif;box-shadow:0 14px 30px -8px #0008;z-index:2}.pop span{padding:0 13px}
.foot{height:48px;display:flex;align-items:center;gap:18px;padding:0 28px;color:#8f8f94;font-size:13px}
.night{background:#000}.night .spread{background:linear-gradient(90deg,#151517 40%,#101012 47.500%,#070708 50%,#0f0f11 52%,#151517 60%);color:#bdbdc2}.night h2{color:#e8e8ea}.night mark{box-shadow:inset 0 -.55em #38383c}

.st .seg{display:flex;gap:4px;font-size:14px;color:#77777c}.st .seg>*{padding:7px 18px;border-radius:17px;font-weight:500}.st .seg b{background:#0a0a0b;color:#fff}
.big{display:grid;grid-template-columns:1.200fr 1fr;margin:18px 0 26px}.big div{display:flex;align-items:flex-end;gap:20px}.big b{font-size:148px;line-height:.8;font-weight:500;letter-spacing:-.04em;font-size:128px}.big p{font-size:16px;line-height:1.6}.big span{color:#77777c;font-size:14px}
.bars{position:relative;display:grid;grid-template-columns:repeat(7,1fr);align-items:end;text-align:center;font-size:14px;color:#77777c}.st .bars{height:400px;margin-top:20px}.bars i{display:block;margin:8px auto 14px;width:64px;background:#d5d5d8;border-radius:3px 3px 0 0}.bars em{font-style:normal}.bars .on{color:#111;font-weight:600}.bars .on i{background:#0a0a0b}.bars hr{position:absolute;inset:auto 0 35px;border:0;border-top:1px solid #111}
.sum{display:grid;grid-template-columns:repeat(4,1fr);margin-top:34px;font-size:13px;color:#77777c}.sum b{display:block;font-size:21px;font-weight:500;color:#111}

.ph{width:390px;height:844px;background:#0a0a0b;color:#fff;overflow:hidden}.time{height:52px;padding:18px 36px 0;font:600 16px/1 -apple-system,sans-serif}
.ptop{display:flex;align-items:center;gap:20px;padding:14px 24px 0}.ptop h1{font-size:33px;font-weight:600;flex:1;line-height:1.2}
.phero{position:relative;padding:26px 24px 30px}.phero h2{font-size:31px;font-weight:600;margin-top:4px;line-height:1.3}.phero .motif{width:148px;right:24px;top:18px}.phero .go{margin-top:20px;position:relative}.phero .bar{max-width:74px}
.psheet{position:relative;background:#fff;color:#111;border-radius:24px 24px 0 0;padding:4px 24px 0;height:600px}.ph .tabs{gap:25px;margin:18px 0 20px}.ph .grid{grid-template-columns:repeat(3,1fr);gap:20px 18px}
.tabbar{position:absolute;left:0;right:0;bottom:0;height:82px;background:#fffffff5;border-top:1px solid #ececee;display:grid;grid-template-columns:repeat(5,1fr);padding-top:11px;font-size:11px;color:#8a8a8f;text-align:center}.tabbar .ic{display:block;margin:0 auto 4px}.tabbar .on{color:#0a0a0b;font-weight:600}
.pr{background:#fff;color:#161618;font-size:19px;line-height:1.95}.pr>p,.pr h2{margin-inline:30px}.pr h2{margin-top:34px;margin-bottom:22px;font-size:27px}.pr>p{text-align:justify;text-indent:2em;margin-bottom:12px}.pf{position:absolute;left:0;right:0;bottom:0;height:66px;padding:16px 30px;background:#fff;display:flex;justify-content:space-between;font:12px/1.5 "PingFang SC","Noto Sans CJK SC",sans-serif;color:#8a8a8f}
.pr.night,.pr.night .pf{background:#0c0c0d}.pr.night{color:#b4b4b9}
.pl .ptop{justify-content:space-between;color:#b9b9be;font-size:14px}.cover.xl{width:216px;margin:40px auto 0;box-shadow:0 0 0 1px #ffffff2b,0 30px 60px -10px #fff2}.pl h2{text-align:center;font-size:25px;margin-top:32px;font-weight:600}.pl .line{text-align:center;color:#a9a9ae;font-size:17px;margin:12px 0 34px;line-height:1.8}.pl>.bar{margin:0 32px}.tt{display:flex;justify-content:space-between;padding:10px 32px;font-size:12px;color:#8f8f94}.ctl{display:flex;align-items:center;justify-content:space-between;padding:18px 32px;color:#e2e2e4;font-size:15px}.play{width:72px;height:72px;border-radius:50%;background:#fff;padding:0 0 0 3px;justify-content:center}
.ring{position:relative;width:226px;margin:26px auto 40px;text-align:center}.ring svg{display:block}.ring b{position:absolute;inset:58px 0 auto;font-size:82px;line-height:1;font-weight:500}.ring span{position:absolute;inset:150px 0 auto;font-size:13px;color:#a9a9ae}
.row{display:flex;justify-content:space-between;align-items:baseline;margin:24px 0 24px;font-size:18px}.row span{color:#77777c;font-size:14px}.row.s{margin:0;padding:15px 0;border-top:1px solid #ececee;font-size:15px}.row.s b{font-weight:400}.row.s span{color:#111;font-weight:600}.ps .bars{height:158px;margin-bottom:18px}.ps .bars i{width:26px;margin:0 auto 10px}
@media(max-width:800px){.phones{grid-template-columns:1fr 1fr}.pair{grid-template-columns:1fr}.wrap{padding-block:32px;gap:48px}}
</style></head><body><div class="wrap">
${desk(library, 'Library. The frame is black, and the books lie on a white page.')}
${desk(reader(), 'Reading. A real fold between the pages, and grey for highlights.')}
<div class="phones">${phone(pLib, 'Library')}${phone(pRead(), 'Reading')}${phone(pListen, 'Listening')}${phone(pStat, 'Reading record')}</div>
<div class="pair">${desk(reader(true), 'Reading at night')}${desk(stats, 'Reading record')}</div>
</div><script>{const fit=()=>{for(const e of document.querySelectorAll('.fit')){const s=e.clientWidth/e.dataset.w;e.style.height=e.dataset.h*s+'px';e.firstElementChild.style.transform='scale('+s+')'}};fit();addEventListener('resize',fit)}</script></body></html>
`)
