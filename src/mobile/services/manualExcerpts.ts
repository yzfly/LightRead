/** 与手册渲染器共用标题锚点，让用户能直接核对答案或离线查看。 */
export function manualSlug(text: string) {
  return text.trim().toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
}

// 手册是中文。常见口语和英文问法优先匹配功能所在的小节。
const topics: [RegExp, string][] = [
  [/论文|papers?|arxiv/i, '藏书与论文'], [/导入|import|add books?/i, '怎么导入'],
  [/网盘|云盘|批量导入|导入文件夹|批量添加|baidu|aliyun|alipan|bulk import|zip|import.*(?:folder|drive|webdav)/i, '从百度网盘、阿里云盘或电脑批量导入'],
  [/仅删除|本地文件|腾.*空间|移除下载|free up space|remove download|delete local/i, '书架'],
  [/听书|朗读|listen|read aloud|audio/i, '开始听书'], [/sleep timer|定时/i, '定时关闭'],
  [/同步|sync/i, '多端同步'], [/同步|账号|sync|account/i, '轻阅账号'],
  [/font|text size|字体|字号|行距/i, '排版面板'], [/夜间|深色|night|dark mode/i, '夜读'],
  [/点睛|分色/, '开启与选版本'], [/笔记|标注|划线|高亮|notes?|highlight|bookmarks?/i, '划线、想法与书签'],
  [/backup/i, '备份'], [/translat/i, '翻译'], [/search books?/i, '统一搜书'],
]

export function manualExcerpts(chapters: Record<string, string>, question: string) {
  const query = question.slice(0, 500).toLowerCase()
  const headings = topics.filter(([pattern]) => pattern.test(query)).map(([, topic]) => topic)
  const terms = new Set(query.match(/[a-z]{2,}/g))
  // 匹配相邻字对，忽略「怎么」「如何」等常见问法。
  for (const word of query.replace(/怎么|如何|哪里|手机|阅读/g, ' ').match(/[一-鿿]{2,}/g) ?? []) {
    for (let i = 1; i < word.length; i++) terms.add(word.slice(i - 1, i + 1))
  }
  const matches = []
  for (const [path, chapter] of Object.entries(chapters)) {
    const doc = path.split('/').pop()
    for (const section of chapter.split(/\n(?=#{2,3} )/).slice(1)) {
      const text = section.replace(/\*\*|\n---/g, '').trim().slice(0, 600)
      const title = text.split('\n', 1)[0].replace(/^#+ /, '')
      const body = text.toLowerCase()
      let score = headings.some(topic => title.includes(topic)) ? 12 : 0
      for (const term of terms) {
        if (/^[a-z]/.test(term) && !body.match(/[a-z]+/g)?.includes(term)) continue
        if (title.toLowerCase().includes(term)) score += 5
        else if (body.includes(term)) score++
      }
      if (score) matches.push({ score, text, title, to: { path: '/manual', query: { doc }, hash: '#' + manualSlug(title) } })
    }
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, 3)
}
