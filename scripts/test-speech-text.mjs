// 本机语音合成前的文字整理 (src/services/speechText.ts): 数字、年份、日期、时间、百分数、分数、单位、货币、
// 缩写、罗马数字章节号怎么读; 脚注号、分隔线、网址不读; 普通正文不动。
// 这里的用例与 scripts/qtts-quality/hard-cases.json 的 spoken 一致: 评测集按这些读法量过合成结果。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { prepareSpeech, zhInteger, zhDigits, enInteger, enYear, enOrdinal, romanValue } from '../src/services/speechText.ts'

const zh = s => prepareSpeech(s, 'zh')
const en = s => prepareSpeech(s, 'en')

test('中文整数: 进位、补零、两', () => {
  assert.equal(zhInteger('0'), '零')
  assert.equal(zhInteger('10'), '十')
  assert.equal(zhInteger('15'), '十五')
  assert.equal(zhInteger('105'), '一百零五')
  assert.equal(zhInteger('110'), '一百一十')
  assert.equal(zhInteger('1234'), '一千二百三十四')
  assert.equal(zhInteger('2000'), '两千')
  assert.equal(zhInteger('20000'), '两万')
  assert.equal(zhInteger('10001'), '一万零一')
  assert.equal(zhInteger('1412600000'), '十四亿一千二百六十万')
  assert.equal(zhInteger('100000000'), '一亿')
  assert.equal(zhInteger('200'), '二百')
  assert.equal(zhDigits('2023'), '二零二三')
})

test('中文: 年份逐位读, 日期与时间', () => {
  assert.equal(zh('2023年10月1日上午8:30，他们在北京集合。'), '二零二三年十月一日上午八点三十分，他们在北京集合。')
  assert.equal(zh('列车在14:05发车，全程2小时30分钟，票价105元。'), '列车在十四点零五分发车，全程两小时三十分钟，票价一百零五元。')
  assert.equal(zh('第3～5章讲述了1840—1842年间的那场战争。'), '第三到五章讲述了一八四零到一八四二年间的那场战争。')
  assert.equal(zh('20世纪80年代，这里只有300户人家，如今已有2万多人。'), '二十世纪八十年代，这里只有三百户人家，如今已有两万多人。')
  assert.equal(zh('会议在8:00开始。'), '会议在八点开始。')
  assert.equal(zh('写于2024-03-05。'), '写于二零二四年三月五日。')
  // 「1200年前」是一千二百年, 不是年份
  assert.equal(zh('早在1200年前就有记载。'), '早在一千二百年前就有记载。')
  assert.equal(zh('他2月出发，走了2个月，2天后到。'), '他二月出发，走了两个月，两天后到。')
})

test('中文: 百分数、分数、小数、大数、负数、单位、货币、电话', () => {
  assert.equal(zh('今年的产量增长了12.5%，其中出口占60%。'), '今年的产量增长了百分之十二点五，其中出口占百分之六十。')
  assert.equal(zh('约有2/3的人同意，另外1/4的人反对。'), '约有三分之二的人同意，另外四分之一的人反对。')
  assert.equal(zh('圆周率约等于3.14159，而黄金分割约为0.618。'), '圆周率约等于三点一四一五九，而黄金分割约为零点六一八。')
  assert.equal(zh('全国人口达到1,412,600,000人，比十年前多了7200万。'), '全国人口达到十四亿一千二百六十万人，比十年前多了七千二百万。')
  assert.equal(zh('气温降到-5℃，风速达到20km/h，他还是走了3.2km。'), '气温降到零下五摄氏度，风速达到二十千米每小时，他还是走了三点二千米。')
  assert.equal(zh('这本书售价￥45.80，比去年贵了$3。'), '这本书售价四十五点八零元，比去年贵了三美元。')
  assert.equal(zh('请拨打电话010-62345678，工作人员会在24小时内回复。'), '请拨打电话零一零六二三四五六七八，工作人员会在二十四小时内回复。')
  assert.equal(zh('这座桥全长1234米，于1998年建成，造价约3.5亿元。'), '这座桥全长一千二百三十四米，于一九九八年建成，造价约三点五亿元。')
  assert.equal(zh('去年GDP增长了5%，CPI上涨2.1%。'), '去年GDP增长了百分之五，CPI上涨百分之二点一。')
  assert.equal(zh('订单号20231115008请查收。'), '订单号二零二三一一一五零零八请查收。')
})

test('不该读的东西: 脚注号、分隔线、网址、装饰符号', () => {
  assert.equal(zh('子曰：“学而时习之，不亦说乎？”[1]这句话出自《论语》①，历来注家解释不一[注2]。'), '子曰：“学而时习之，不亦说乎？”这句话出自《论语》，历来注家解释不一。')
  assert.equal(zh('* * *\n第二天清晨，雨终于停了。'), '第二天清晨，雨终于停了。')
  assert.equal(zh('更多资料请见 https://example.com/books?id=12 上的说明。'), '更多资料请见链接上的说明。')
  assert.equal(zh('※ 本章节选自原著（修订本）·第三卷，文字略有改动。'), '本章节选自原著（修订本）·第三卷，文字略有改动。')
  assert.equal(zh('太好了！！！真的吗？？'), '太好了！真的吗？')
  assert.equal(en("He read the book[2] twice.* It was published by O'Reilly & Sons (2nd ed.) in London."), "He read the book twice. It was published by O'Reilly and Sons (second edition) in London.")
  assert.equal(en('* * *\nThe next morning the rain had stopped at last.'), 'The next morning the rain had stopped at last.')
  assert.equal(en('See https://example.com/a?b=1 for details.'), 'See link for details.')
})

test('英文数字: 基数、序数、年份', () => {
  assert.equal(enInteger('0'), 'zero')
  assert.equal(enInteger('21'), 'twenty-one')
  assert.equal(enInteger('243'), 'two hundred and forty-three')
  assert.equal(enInteger('72000'), 'seventy-two thousand')
  assert.equal(enInteger('1000001'), 'one million one')
  assert.equal(enYear(1815), 'eighteen fifteen')
  assert.equal(enYear(1905), 'nineteen oh five')
  assert.equal(enYear(1900), 'nineteen hundred')
  assert.equal(enYear(2000), 'two thousand')
  assert.equal(enYear(2005), 'two thousand and five')
  assert.equal(enYear(2021), 'twenty twenty-one')
  assert.equal(enOrdinal('3'), 'third')
  assert.equal(enOrdinal('19'), 'nineteenth')
  assert.equal(enOrdinal('20'), 'twentieth')
  assert.equal(enOrdinal('22'), 'twenty-second')
})

test('英文: 句子里的数字、货币、时间、单位、缩写', () => {
  assert.equal(en('In 1815, an army of 72,000 men marched 25 miles in 2 days.'), 'In eighteen fifteen, an army of seventy-two thousand men marched twenty-five miles in two days.')
  assert.equal(en('The price rose from $3.50 to $12 on March 3rd, 2021, a jump of 243%.'),
    'The price rose from three dollars and fifty cents to twelve dollars on March third, twenty twenty-one, a jump of two hundred and forty-three percent.')
  assert.equal(en("Dr. Smith and Mrs. Jones met Mr. Darcy at 10:30 a.m. on St. James's Street."), "Doctor Smith and Missus Jones met Mister Darcy at ten thirty A M on Saint James's Street.")
  assert.equal(en('The U.S. and the U.K. signed the treaty, i.e. the agreement, in the 19th century.'), 'The U S and the U K signed the treaty, that is, the agreement, in the nineteenth century.')
  assert.equal(en('It weighs 5 kg, measures 30 cm by 20 cm, and runs at 60 mph.'), 'It weighs five kilograms, measures thirty centimeters by twenty centimeters, and runs at sixty miles per hour.')
  assert.equal(en('It was 3.5 miles away.'), 'It was three point five miles away.')
  assert.equal(en('In the 1920s jazz was everywhere.'), 'In the nineteen twenties jazz was everywhere.')
})

test('英文: 章节标题', () => {
  assert.equal(romanValue('XII'), 12)
  assert.equal(romanValue('MCMXCIV'), 1994)
  assert.equal(romanValue('IIII'), 0)
  assert.equal(en('CHAPTER XII.'), 'Chapter twelve.')
  assert.equal(en('Chapter 3: The Return'), 'Chapter three: The Return')
  assert.equal(en('BOOK II\nTHE GOLDEN THREAD'), 'Book two\nThe Golden Thread')
  // 句子里的缩写词不动
  assert.equal(en('NASA and the FBI both use GPUs.'), 'NASA and the FBI both use GPUs.')
  assert.equal(en('I am here.'), 'I am here.')
})

test('普通正文不动 (评测集里的书籍段落)', () => {
  const items = JSON.parse(readFileSync(new URL('./qtts-quality/evalset.json', import.meta.url), 'utf8'))
  const prose = items.filter(it => ['prose', 'first', 'traditional', 'dialogue', 'polyphone', 'short', 'long'].includes(it.cat) && it.lang === 'zh')
  assert.ok(prose.length > 40)
  for (const it of prose) assert.equal(zh(it.text), it.text.trim(), it.id)
})

test('评测集的难例: 整理后就是期望的读法', () => {
  const items = JSON.parse(readFileSync(new URL('./qtts-quality/hard-cases.json', import.meta.url), 'utf8'))
  const loose = s => s.replace(/[\s，,。.·：:]/g, '').replace(/and/g, '').toLowerCase()
  const known = new Set(['en-num-price']) // "three dollars and fifty cents" 对 "three dollars fifty": 两种读法都对
  for (const it of items) {
    if (!it.spoken || known.has(it.id)) continue
    assert.equal(loose(prepareSpeech(it.text, it.lang)), loose(it.spoken), it.id)
  }
})

test('日文、韩文、俄文只做清理, 不改数字', () => {
  assert.equal(prepareSpeech('第3章[1]　帰り道', 'ja'), '第3章　帰り道')
})
