//! 书籍信息的字数统计 (中文按字, 拉丁文按词), 原生实现; 规则与 src/services/bookInfoCore.ts 的
//! createTextCounter / countHtml 一致 (改动时两边一起改, 两边的测试用同一组样例).
//!
//!  - 中日韩字符 (汉字含扩展区、假名、韩文音节) 每个算 1 字, 并结束当前单词
//!  - 其余 `[\p{L}\p{N}\p{M}]` 连成一个单词; 单词里 `' ’ - ‐` 后面紧跟单词字符时不断词
//!  - HTML: 去掉 head / script / style / 注释, 每个标签是边界, 数字实体解码, 具名实体只做分隔
//!
//! EPUB 正文常常不是合法 XML, 所以正文用字节扫描, 只有 OPF / NCX / nav 交给 roxmltree.

use std::io::{Read, Seek};
use std::sync::OnceLock;

use roxmltree::{Document, Node};
use serde::Serialize;

use crate::backup_zip::{read_central, CdEntry};
use crate::epub_meta::{
    attr, child_el, js_space, matches_el, opf_location, read_entry, resolve_url, text_content,
    xml_text, NS_DC, NS_OPF,
};

#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BookTextStats {
    pub cjk: u64,
    pub words: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapters: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pages: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publisher: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub published: Option<String>,
}

// ---------------- 计数 ----------------

fn is_cjk(c: u32) -> bool {
    matches!(c, 0x3400..=0x4dbf | 0x4e00..=0x9fff | 0xf900..=0xfaff | 0x20000..=0x323af | 0x3040..=0x30ff | 0x31f0..=0x31ff | 0xac00..=0xd7af)
}

/// `[\p{L}\p{N}\p{M}]` 的位图 (全部码位, 约 136 KB), 第一次用时由 regex 的 Unicode 表生成
fn word_table() -> &'static [u64] {
    static TABLE: OnceLock<Vec<u64>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let all: String = (0x80..=0x10ffffu32).filter_map(char::from_u32).collect();
        let re = regex::Regex::new(r"[\p{L}\p{N}\p{M}]").unwrap();
        let mut bits = vec![0u64; 0x110000 / 64];
        for m in re.find_iter(&all) {
            for ch in m.as_str().chars() {
                let c = ch as usize;
                bits[c / 64] |= 1u64 << (c % 64);
            }
        }
        bits
    })
}

fn is_word_char(c: u32) -> bool {
    if c < 0x80 {
        return (0x30..=0x39).contains(&c) || (0x61..=0x7a).contains(&(c | 0x20));
    }
    word_table()[c as usize / 64] >> (c % 64) & 1 == 1
}

fn is_joiner(c: u32) -> bool {
    matches!(c, 0x27 | 0x2019 | 0x2d | 0x2010)
}

/// 流式计数器; `boundary()` 对应 JS 里两次 `add` 之间 (一个标签或一段文本的边界)
#[derive(Default)]
struct Counter {
    cjk: u64,
    words: u64,
    in_word: bool,
    join_pending: bool,
}

impl Counter {
    fn push(&mut self, c: u32) {
        if is_cjk(c) {
            self.cjk += 1;
            self.boundary();
        } else if is_word_char(c) {
            if !self.in_word {
                self.words += 1;
            }
            self.in_word = true;
            self.join_pending = false;
        } else if self.in_word && !self.join_pending && is_joiner(c) {
            self.join_pending = true;
        } else {
            self.boundary();
        }
    }

    fn boundary(&mut self) {
        self.in_word = false;
        self.join_pending = false;
    }

    fn add(&mut self, text: &str) {
        for ch in text.chars() {
            self.push(ch as u32);
        }
        self.boundary();
    }
}

/// `pat` (ASCII 小写) 在 `b[i..]` 开头, 不分大小写
fn ci_at(b: &[u8], i: usize, pat: &[u8]) -> bool {
    b.get(i..i + pat.len())
        .is_some_and(|s| s.eq_ignore_ascii_case(pat))
}

fn ci_find(b: &[u8], from: usize, pat: &[u8]) -> Option<usize> {
    (from..b.len().saturating_sub(pat.len() - 1)).find(|&i| ci_at(b, i, pat))
}

/// JS 的 `[\s>]`: 位置 i 是 `>` 或 JS 空白, 返回它的字节长度
fn space_or_gt(s: &str, i: usize) -> Option<usize> {
    s.get(i..)?
        .chars()
        .next()
        .filter(|&c| c == '>' || js_space(c))
        .map(char::len_utf8)
}

/// 依次替换 `find` 找到的区间为一个空格; `find(s, from)` 返回 (下一个匹配的起点, 终点), 没有更多时返回 None
fn replace_spans(s: String, find: impl Fn(&str, usize) -> Option<(usize, usize)>) -> String {
    let mut out = String::with_capacity(s.len());
    let mut pos = 0;
    while let Some((a, b)) = find(&s, pos) {
        out.push_str(&s[pos..a]);
        out.push(' ');
        pos = b;
    }
    if pos == 0 {
        return s;
    }
    out.push_str(&s[pos..]);
    out
}

/// `/<head[\s>][\s\S]*?<\/head>/gi`
fn find_head(s: &str, from: usize) -> Option<(usize, usize)> {
    let b = s.as_bytes();
    let mut i = from;
    loop {
        let at = ci_find(b, i, b"<head")?;
        if let Some(n) = space_or_gt(s, at + 5) {
            // 这里没有 </head> 时后面的 <head 也不会有
            let end = ci_find(b, at + 5 + n, b"</head>")?;
            return Some((at, end + 7));
        }
        i = at + 1;
    }
}

/// `/<(script|style)[\s>][\s\S]*?<\/\1>/gi`
fn find_script_style(s: &str, from: usize) -> Option<(usize, usize)> {
    let b = s.as_bytes();
    let mut i = from;
    loop {
        let at = i + b.get(i..)?.iter().position(|&c| c == b'<')?;
        for (name, close) in [
            (&b"script"[..], &b"</script>"[..]),
            (&b"style"[..], &b"</style>"[..]),
        ] {
            if ci_at(b, at + 1, name) {
                if let Some(n) = space_or_gt(s, at + 1 + name.len()) {
                    if let Some(end) = ci_find(b, at + 1 + name.len() + n, close) {
                        return Some((at, end + close.len()));
                    }
                }
            }
        }
        i = at + 1;
    }
}

/// `/<!--[\s\S]*?-->/g`
fn find_comment(s: &str, from: usize) -> Option<(usize, usize)> {
    let b = s.as_bytes();
    let at = ci_find(b, from, b"<!--")?;
    let end = ci_find(b, at + 4, b"-->")?;
    Some((at, end + 3))
}

/// `&(#x[0-9a-f]+|#\d+|\w+);` (不分大小写) 从 b[i] == '&' 开始; 返回 (解出的码位 (具名实体为 None), 实体长度)
fn entity_at(b: &[u8], i: usize) -> Option<(Option<u32>, usize)> {
    let run = |from: usize, ok: fn(&u8) -> bool| {
        b[from.min(b.len())..].iter().take_while(|&c| ok(c)).count()
    };
    let num = |digits: &[u8], radix: u32| -> Option<u32> {
        // 超出范围按 JS 的 parseInt 得到大数, 之后同样被当成分隔
        let v = digits
            .iter()
            .try_fold(0u32, |acc, &d| {
                acc.checked_mul(radix)?
                    .checked_add((d as char).to_digit(radix)?)
            })
            .unwrap_or(u32::MAX);
        (v > 0 && v <= 0x10ffff).then_some(v)
    };
    let p = i + 1;
    if b.get(p) == Some(&b'#') {
        if matches!(b.get(p + 1), Some(b'x' | b'X')) {
            let n = run(p + 2, u8::is_ascii_hexdigit);
            if n > 0 && b.get(p + 2 + n) == Some(&b';') {
                return Some((num(&b[p + 2..p + 2 + n], 16).or(Some(0)), n + 4));
            }
        }
        let n = run(p + 1, u8::is_ascii_digit);
        if n > 0 && b.get(p + 1 + n) == Some(&b';') {
            return Some((num(&b[p + 1..p + 1 + n], 10).or(Some(0)), n + 3));
        }
        return None;
    }
    let n = run(p, |c| c.is_ascii_alphanumeric() || *c == b'_');
    (n > 0 && b.get(p + n) == Some(&b';')).then_some((None, n + 2))
}

fn count_html_into(c: &mut Counter, html: String) {
    let body = replace_spans(
        replace_spans(replace_spans(html, find_head), find_script_style),
        find_comment,
    );
    let b = body.as_bytes();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'<' => match b[i..].iter().position(|&x| x == b'>') {
                Some(n) => {
                    c.boundary();
                    i += n + 1;
                }
                // 后面没有 '>' 了: 剩下都是文本, '<' 本身只是分隔
                None => {
                    c.boundary();
                    i += 1;
                }
            },
            b'&' => match entity_at(b, i) {
                // 0 表示数字实体越界 / 为 0: JS 换成空格
                Some((Some(code), n)) if code > 0 => {
                    // 代理区码位在 JS 里是孤立代理项, 既不是字也不是词, 当分隔
                    c.push(if char::from_u32(code).is_some() {
                        code
                    } else {
                        0x20
                    });
                    i += n;
                }
                Some((_, n)) => {
                    c.boundary();
                    i += n;
                }
                None => {
                    c.boundary();
                    i += 1;
                }
            },
            _ => {
                let ch = body[i..].chars().next().unwrap();
                c.push(ch as u32);
                i += ch.len_utf8();
            }
        }
    }
    c.boundary();
}

fn count_text(text: &str) -> BookTextStats {
    let mut c = Counter::default();
    c.add(text);
    BookTextStats {
        cjk: c.cjk,
        words: c.words,
        ..Default::default()
    }
}

fn count_html(html: String) -> BookTextStats {
    let mut c = Counter::default();
    count_html_into(&mut c, html);
    BookTextStats {
        cjk: c.cjk,
        words: c.words,
        ..Default::default()
    }
}

// ---------------- EPUB ----------------

const NS_OPS: &str = "http://www.idpf.org/2007/ops";

struct Item {
    id: String,
    href: String,
    media_type: String,
    properties: String,
}

fn parse_xml(text: &str) -> Option<Document<'_>> {
    Document::parse_with_options(
        text,
        roxmltree::ParsingOptions {
            allow_dtd: true,
            ..Default::default()
        },
    )
    .ok()
}

/// XHTML 导航文档常带 `&nbsp;` 等 XML 不认识的具名实体: 换成空格后再解析
fn without_html_entities(text: &str) -> String {
    let b = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'&' {
            if let Some((None, n)) = entity_at(b, i) {
                if !matches!(
                    &text[i + 1..i + n - 1],
                    "amp" | "lt" | "gt" | "quot" | "apos"
                ) {
                    out.push_str(&text[pos..i]);
                    out.push(' ');
                    pos = i + n;
                    i = pos;
                    continue;
                }
            }
        }
        i += 1;
    }
    out.push_str(&text[pos..]);
    out
}

fn has_child_named(n: Node, name: &str) -> bool {
    n.children()
        .any(|c| c.is_element() && c.tag_name().name() == name)
}

/// EPUB 3 导航文档 `<nav epub:type="toc">` 里没有下级 `ol` 的 li 数
fn nav_leaves(text: &str) -> Option<u32> {
    let count = |doc: &Document| -> Option<u32> {
        let nav = doc.descendants().find(|n| {
            n.is_element()
                && n.tag_name().name() == "nav"
                && n.attributes().any(|a| {
                    a.name() == "type"
                        && (a.namespace() == Some(NS_OPS) || a.namespace().is_none())
                        && a.value().split(js_space).any(|t| t == "toc")
                })
        })?;
        let leaves = nav
            .descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == "li" && !has_child_named(*n, "ol"))
            .count();
        (leaves > 0).then_some(leaves as u32)
    };
    match parse_xml(text) {
        Some(doc) => count(&doc),
        None => count(&parse_xml(&without_html_entities(text))?),
    }
}

/// NCX 里没有下级 navPoint 的 navPoint 数
fn ncx_leaves(text: &str) -> Option<u32> {
    let doc = parse_xml(text)?;
    let leaves = doc
        .descendants()
        .filter(|n| {
            n.is_element() && n.tag_name().name() == "navPoint" && !has_child_named(*n, "navPoint")
        })
        .count();
    (leaves > 0).then_some(leaves as u32)
}

fn is_html_item(it: &Item) -> bool {
    let ext = it
        .href
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        it.media_type.as_str(),
        "application/xhtml+xml" | "text/html"
    ) || matches!(ext.as_str(), "xhtml" | "html" | "htm")
}

fn epub_stats<R: Read + Seek>(f: &mut R) -> Result<BookTextStats, String> {
    let bad = |m: &str| format!("epub: {m}");
    let entries: Vec<CdEntry> = read_central(f)?;
    let opf_path = opf_location(f, &entries)?;
    let opf_text = xml_text(&read_entry(f, &entries, &opf_path).ok_or_else(|| bad("缺少包文档"))?);
    let opf = parse_xml(&opf_text).ok_or_else(|| bad("OPF 解析失败"))?;
    let root = opf.root_element();
    let use_ns = root.namespaces().any(|ns| ns.uri() == NS_OPF);

    let dc_first = |name: &str| -> Option<String> {
        let md = child_el(root, "metadata", use_ns)?;
        let el = md.children().find(|n| {
            n.is_element() && n.tag_name().namespace() == Some(NS_DC) && n.tag_name().name() == name
        })?;
        Some(text_content(el)).filter(|s| !s.is_empty())
    };
    let publisher = dc_first("publisher");
    let published = dc_first("date");

    let manifest: Vec<Item> = child_el(root, "manifest", use_ns)
        .map(|m| {
            m.children()
                .filter(|c| matches_el(c, "item", use_ns))
                .filter_map(|it| {
                    Some(Item {
                        id: attr(it, "id")?.to_string(),
                        href: resolve_url(attr(it, "href")?, &opf_path),
                        media_type: attr(it, "media-type").unwrap_or("").to_string(),
                        properties: attr(it, "properties").unwrap_or("").to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let by_id = |id: &str| manifest.iter().find(|m| m.id == id);
    let spine_el = child_el(root, "spine", use_ns);
    let spine: Vec<&Item> = spine_el
        .map(|s| {
            s.children()
                .filter(|c| matches_el(c, "itemref", use_ns))
                .filter_map(|r| by_id(attr(r, "idref")?))
                .collect()
        })
        .unwrap_or_default();

    let mut c = Counter::default();
    for it in spine.iter().filter(|it| is_html_item(it)) {
        if let Some(bytes) = read_entry(f, &entries, &it.href) {
            count_html_into(&mut c, xml_text(&bytes));
        }
    }

    let mut entry_text = |href: &str| read_entry(f, &entries, href).map(|b| xml_text(&b));
    let nav = manifest
        .iter()
        .find(|m| m.properties.split(js_space).any(|p| p == "nav"));
    let ncx = spine_el
        .and_then(|s| attr(s, "toc"))
        .and_then(by_id)
        .or_else(|| {
            manifest
                .iter()
                .find(|m| m.media_type == "application/x-dtbncx+xml")
        });
    let chapters = nav
        .and_then(|n| nav_leaves(&entry_text(&n.href)?))
        .or_else(|| ncx.and_then(|n| ncx_leaves(&entry_text(&n.href)?)))
        .unwrap_or(spine.len() as u32);

    Ok(BookTextStats {
        cjk: c.cjk,
        words: c.words,
        chapters: Some(chapters),
        pages: None,
        publisher,
        published,
    })
}

fn cbz_stats<R: Read + Seek>(f: &mut R) -> Result<BookTextStats, String> {
    let pages = read_central(f)?
        .iter()
        .filter(|e| !e.name.ends_with('/') && crate::comic::is_image(&e.name))
        .count();
    Ok(BookTextStats {
        pages: Some(pages as u32),
        ..Default::default()
    })
}

fn txt_stats(bytes: &[u8]) -> BookTextStats {
    let text = crate::txt_epub::decode_text(bytes);
    let chapters = crate::txt_epub::split_txt_chapters(&text, "").len() as u32;
    BookTextStats {
        chapters: Some(chapters),
        ..count_text(&text)
    }
}

pub fn book_stats_file(path: &std::path::Path, format: &str) -> Result<BookTextStats, String> {
    let io = |e: std::io::Error| format!("file: {e}");
    match format {
        "epub" => epub_stats(&mut std::fs::File::open(path).map_err(io)?),
        "cbz" => cbz_stats(&mut std::fs::File::open(path).map_err(io)?),
        "txt" => Ok(txt_stats(&std::fs::read(path).map_err(io)?)),
        "md" => Ok(count_text(&crate::txt_epub::decode_text(
            &std::fs::read(path).map_err(io)?,
        ))),
        "html" => Ok(count_html(crate::txt_epub::decode_text(
            &std::fs::read(path).map_err(io)?,
        ))),
        _ => Err("unsupported format".into()),
    }
}

/// 书籍信息: 统计书库里一本书的字数 / 章数 / 页数与出版信息
#[tauri::command]
pub async fn book_text_stats<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    root: String,
    rel: String,
    format: String,
) -> Result<BookTextStats, String> {
    use crate::http_upload::{resolve_library_file, FileRef};
    use tauri::Manager;
    let path = resolve_library_file(app.path().app_data_dir().ok(), &FileRef { root, rel })?;
    tauri::async_runtime::spawn_blocking(move || book_stats_file(&path, &format))
        .await
        .map_err(|e| format!("file: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup_zip::{write_zip, Source};

    fn tc(s: &BookTextStats) -> (u64, u64) {
        (s.cjk, s.words)
    }

    /// 与 scripts/test-book-info.mjs 同一组样例 (cjk, words)
    #[test]
    fn counts_like_js_twin() {
        assert_eq!(tc(&count_text("Hello, world!")), (0, 2));
        assert_eq!(tc(&count_text("don't stop well-known")), (0, 3));
        assert_eq!(tc(&count_text("天地玄黄 宇宙洪荒")), (8, 0));
        assert_eq!(tc(&count_text("第1章 Alice 说：hi")), (3, 3));
        assert_eq!(tc(&count_text("café naïve")), (0, 2));
        assert_eq!(tc(&count_text("こんにちは、世界")), (7, 0));
        assert_eq!(tc(&count_text("한국어 문장")), (5, 0));
        assert_eq!(tc(&count_text("𠀀𪚥")), (2, 0));
        assert_eq!(tc(&count_text("，。！？「」…— —")), (0, 0));
        assert_eq!(tc(&count_text("rock 'n' roll -- end- -start")), (0, 5));
        assert_eq!(tc(&count_text("3.14 1,000")), (0, 4));
        assert_eq!(tc(&count_text("")), (0, 0));
        let mut c = Counter::default();
        for chunk in ["foo", "bar", "中文"] {
            c.add(chunk);
        }
        assert_eq!((c.cjk, c.words), (2, 2));
        let html = "<html><head><title>X Y</title></head><body><p>foo</p><p>bar&nbsp;baz &#20013;</p><script>a b c</script></body></html>";
        assert_eq!(tc(&count_html(html.into())), (1, 3));
        assert_eq!(
            tc(&count_html(
                "<p>a<!-- b c d --></p><style>.x{}</style><STYLE>p{}</STYLE>".into()
            )),
            (0, 1)
        );
        assert_eq!(
            tc(&count_html("<p>&#x4E2D;&#25991;&amp;</p>".into())),
            (2, 0)
        );
    }

    #[test]
    fn word_edges() {
        // 组合记号 (e + U+0301) 不断词; 连用两个连接符、结尾连接符都断词
        assert_eq!(tc(&count_text("cafe\u{301} x")), (0, 2));
        assert_eq!(tc(&count_text("a--b c-")), (0, 3));
        // 标签是边界; 数字实体解出的撇号仍连词; 越界 / 0 实体只是分隔
        assert_eq!(
            tc(&count_html("<b>ab</b>cd don&#39;t &#0;x&#x110000;y".into())),
            (0, 5)
        );
        // 不认识的 & 与没有闭合的 <, 大写 HEAD / SCRIPT, 注释, <header> 不是 head
        assert_eq!(
            tc(&count_html(
                "<HEAD>t</HEAD>a & b < c<SCRIPT type=x>z</script><!-- q -->".into()
            )),
            (0, 3)
        );
        assert_eq!(tc(&count_html("<header>top</header>".into())), (0, 1));
        // 扩展区汉字与韩文
        assert_eq!(tc(&count_text("\u{20000}한글")), (3, 0));
    }

    fn zip(files: &[(&str, &str)]) -> std::io::Cursor<Vec<u8>> {
        let mut out = Vec::new();
        let entries = files
            .iter()
            .map(|(n, c)| (n.to_string(), Source::Bytes(c.as_bytes().to_vec())))
            .collect();
        write_zip(&mut out, entries, u32::MAX as u64, |_| {}).unwrap();
        std::io::Cursor::new(out)
    }

    const CONTAINER: &str = r#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#;

    #[test]
    fn epub_counts_spine_and_leaf_chapters() {
        let opf = r#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title><dc:publisher>  人民文学出版社 </dc:publisher><dc:date>2008-07-01</dc:date></metadata>
      <manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="text/c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/c2.xhtml" media-type="application/xhtml+xml"/><item id="img" href="i.png" media-type="image/png"/></manifest>
      <spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>"#;
        let nav = r#"<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="text/c1.xhtml">第一卷&nbsp;上</a><ol><li><a href="text/c1.xhtml">第一章</a></li><li><a href="text/c2.xhtml">第二章</a></li></ol></li></ol></nav></body></html>"#;
        // 正文不是合法 XML (未闭合的 <br>、&nbsp;) 也要能数
        let c1 = "<html><head><title>第一章</title></head><body><h1>第一章</h1><p>天地玄黄<br>Hello, world!</p></body></html>";
        let c2 = "<html><body><p>宇宙洪荒&nbsp;don't</p>";
        let mut f = zip(&[
            ("META-INF/container.xml", CONTAINER),
            ("OEBPS/content.opf", opf),
            ("OEBPS/nav.xhtml", nav),
            ("OEBPS/text/c1.xhtml", c1),
            ("OEBPS/text/c2.xhtml", c2),
        ]);
        let s = epub_stats(&mut f).unwrap();
        assert_eq!(
            s,
            BookTextStats {
                cjk: 11,
                words: 3,
                chapters: Some(2),
                pages: None,
                publisher: Some("人民文学出版社".into()),
                published: Some("2008-07-01".into())
            }
        );
        let json = serde_json::to_value(&s).unwrap();
        assert!(json.get("pages").is_none());
    }

    #[test]
    fn epub2_ncx_and_spine_fallback() {
        let opf = |toc: &str| {
            format!(
                r#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:publisher> </dc:publisher></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="a" href="a.html" media-type="application/xhtml+xml"/></manifest><spine{toc}><itemref idref="a"/></spine></package>"#
            )
        };
        let ncx = r#"<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint id="p1"><navLabel><text>卷一</text></navLabel><navPoint id="p2"/><navPoint id="p3"/><navPoint id="p4"/></navPoint></navMap></ncx>"#;
        let with_ncx = opf(r#" toc="ncx""#);
        let mut f = zip(&[
            ("META-INF/container.xml", CONTAINER),
            ("OEBPS/content.opf", &with_ncx),
            ("OEBPS/toc.ncx", ncx),
            ("OEBPS/a.html", "<p>one two</p>"),
        ]);
        let s = epub_stats(&mut f).unwrap();
        assert_eq!((s.words, s.chapters, s.publisher), (2, Some(3), None));
        // 没有可用目录: 章数取书脊长度
        let no_toc = opf("");
        let mut f = zip(&[
            ("META-INF/container.xml", CONTAINER),
            ("OEBPS/content.opf", &no_toc),
            ("OEBPS/a.html", "<p>x</p>"),
        ]);
        assert_eq!(epub_stats(&mut f).unwrap().chapters, Some(1));
    }

    #[test]
    fn txt_counts_and_chapters() {
        let text = "序言\n第一章 开始\n天地玄黄 Hello\n第二章 继续\n宇宙洪荒 world\n";
        let s = txt_stats(text.as_bytes());
        assert_eq!(
            (s.cjk, s.words, s.chapters),
            (2 + 5 + 4 + 5 + 4, 2, Some(3))
        );
        // GB18030 解码后同样计数
        let (gbk, _, _) = encoding_rs::GB18030.encode(text);
        assert_eq!(txt_stats(&gbk), s);
    }

    #[test]
    fn cbz_pages_and_unsupported() {
        let dir = std::env::temp_dir().join(format!("lightread-book-stats-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.cbz");
        std::fs::write(
            &path,
            zip(&[("01.JPG", "x"), ("sub/02.png", "x"), ("ComicInfo.xml", "x")]).into_inner(),
        )
        .unwrap();
        assert_eq!(
            book_stats_file(&path, "cbz").unwrap(),
            BookTextStats {
                pages: Some(2),
                ..Default::default()
            }
        );
        assert_eq!(
            book_stats_file(&path, "pdf").unwrap_err(),
            "unsupported format"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// 计时: LIGHTREAD_CORPUS (默认 ~/.cache/lightread-format-corpus) 下所有支持的文件, 以及 LIGHTREAD_STATS_EXTRA 里额外的文件
    /// `cargo test --release --lib book_stats::tests::time_corpus -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn time_corpus() {
        let root = std::env::var("LIGHTREAD_CORPUS")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| {
                std::path::PathBuf::from(std::env::var("HOME").unwrap())
                    .join(".cache/lightread-format-corpus")
            });
        let mut files = Vec::new();
        let mut stack = vec![root];
        while let Some(d) = stack.pop() {
            for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
                let p = e.path();
                if p.is_dir() {
                    if p.file_name().is_some_and(|n| n != "report") {
                        stack.push(p);
                    }
                } else {
                    files.push(p);
                }
            }
        }
        files.extend(
            std::env::var("LIGHTREAD_STATS_EXTRA")
                .unwrap_or_default()
                .split(':')
                .filter(|s| !s.is_empty())
                .map(std::path::PathBuf::from),
        );
        files.sort();
        let t = std::time::Instant::now();
        word_table();
        println!("word table: {:.1} ms", t.elapsed().as_secs_f64() * 1e3);
        println!("| file | size | ms | cjk | words | chapters | pages |");
        for p in files {
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let format = match ext.as_str() {
                "epub" | "kepub" => "epub",
                "txt" => "txt",
                "md" | "markdown" => "md",
                "html" | "htm" | "xhtml" => "html",
                "cbz" => "cbz",
                _ => continue,
            };
            let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            let t = std::time::Instant::now();
            let r = book_stats_file(&p, format);
            let ms = t.elapsed().as_secs_f64() * 1e3;
            let name = p.file_name().unwrap().to_string_lossy();
            match r {
                Ok(s) => println!(
                    "| {name} | {size} | {ms:.1} | {} | {} | {:?} | {:?} |",
                    s.cjk, s.words, s.chapters, s.pages
                ),
                Err(e) => println!("| {name} | {size} | {ms:.1} | ERR {e} | | | |"),
            }
        }
    }
}
