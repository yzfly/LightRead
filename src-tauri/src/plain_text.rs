//! Any plain text (source code, configuration, logs, data, README …): recognising it and laying it out as code.
//!
//! Native side of src/services/plainText.ts, which the web version keeps using. Change both together:
//! the tests compare the name lists with that file, and `testdata/txt-epub-golden.json` compares the output.

use std::io::Read;
use std::path::Path;
use std::sync::OnceLock;

use regex::Regex;

use crate::txt_epub::{split_lines, utf16_len, Chapter};

/// Book formats with a reader of their own; everything else is opened only if its content is text
const BOOK_EXTS: &[&str] = &[
    "epub", "epup", "mobi", "azw3", "azw", "fb2", "fbz", "cbz", "cbr", "djvu", "djv", "pdf",
];

#[rustfmt::skip]
const CODE_EXTS: &[&str] = &[
    "json", "jsonc", "json5", "jsonl", "ndjson", "geojson", "yaml", "yml", "toml", "ini", "cfg",
    "conf", "config", "properties", "env", "xml", "xsd", "xsl", "xslt", "plist", "opf", "ncx",
    "csv", "tsv", "psv", "log", "out", "diff", "patch", "lock", "sum", "mod", "srt", "vtt", "ass",
    "ssa", "lrc", "bib", "ris", "ics", "vcf", "sql", "graphql", "gql", "proto", "prisma", "tf",
    "tfvars", "hcl", "nix", "dhall", "editorconfig", "gitignore", "gitattributes", "gitmodules",
    "dockerignore", "npmrc", "nvmrc", "mailmap", "htaccess", "tex", "latex", "sty", "cls", "bst",
    "typ", "css", "scss", "sass", "less", "styl", "svg", "vue", "svelte", "astro", "jsx", "tsx",
    "pug", "jade", "haml", "hbs", "handlebars", "mustache", "ejs", "erb", "njk", "liquid", "twig",
    "jinja", "j2", "tmpl", "tpl", "wxml", "wxss", "js", "mjs", "cjs", "ts", "mts", "cts", "py",
    "pyi", "pyw", "ipynb", "go", "rs", "java", "kt", "kts", "scala", "sc", "groovy", "gradle", "c",
    "h", "cc", "cpp", "cxx", "hpp", "hh", "hxx", "ino", "m", "mm", "cs", "fs", "fsx", "vb", "swift",
    "dart", "rb", "rake", "gemspec", "php", "pl", "pm", "lua", "r", "jl", "hs", "lhs", "elm", "ml",
    "mli", "re", "res", "clj", "cljs", "cljc", "edn", "lisp", "lsp", "el", "scm", "rkt", "ss",
    "erl", "hrl", "ex", "exs", "eex", "heex", "zig", "nim", "v", "sv", "vhd", "vhdl", "d", "cr",
    "pas", "pp", "f", "f90", "for", "asm", "s", "wat", "sol", "move", "cairo", "vim", "awk", "sed",
    "sh", "bash", "zsh", "fish", "ksh", "csh", "ps1", "psm1", "bat", "cmd", "mk", "mak", "make",
    "cmake", "bzl", "bazel", "gn", "gni", "ninja", "meson", "glsl", "hlsl", "wgsl", "frag", "vert",
    "shader", "cu", "cuh", "metal", "applescript", "ahk", "coffee", "ls", "purs", "gleam", "odin",
    "mojo", "ql", "rego", "cue", "jsonnet", "libsonnet", "pkl", "http", "rest",
];

#[rustfmt::skip]
const PROSE_NAMES: &[&str] = &[
    "readme", "license", "licence", "copying", "copyright", "authors", "contributors", "changelog",
    "changes", "history", "news", "notice", "todo", "thanks", "install", "credits", "patents",
    "maintainers", "contributing",
];

#[rustfmt::skip]
const CODE_NAMES: &[&str] = &[
    "dockerfile", "containerfile", "makefile", "gnumakefile", "cmakelists.txt", "rakefile",
    "gemfile", "podfile", "brewfile", "procfile", "vagrantfile", "jenkinsfile", "justfile",
    "caddyfile", "snakefile", "pipfile", "build", "workspace", "owners", "codeowners", ".bashrc",
    ".bash_profile", ".zshrc", ".zprofile", ".profile", ".vimrc", ".inputrc", ".tmux.conf", ".env",
    ".prettierrc", ".eslintrc", ".babelrc", ".stylelintrc",
];

/// plainText.ts PROSE_EXTS
const PROSE_EXTS: &[&str] = &[
    "txt", "text", "rst", "org", "adoc", "asciidoc", "nfo", "me", "1st",
];

const SNIFF_BYTES: u64 = 64 * 1024;
/// plainText.ts CODE_LINES_PER_CHAPTER
const LINES_PER_CHAPTER: usize = 1000;

fn display_name(file_name: &str) -> &str {
    match file_name.rsplit(['/', '\\']).next() {
        Some(name) if !name.is_empty() => name,
        _ => file_name,
    }
}

fn extension(base: &str) -> &str {
    base.rfind('.').map_or("", |dot| &base[dot + 1..])
}

/// plainText.ts textViewForBook(fileName) === 'code': monospace with line numbers, instead of a novel's layout
pub fn is_code_name(file_name: &str) -> bool {
    let base = file_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .to_lowercase();
    let ext = extension(&base);
    if CODE_NAMES.contains(&base.as_str()) {
        return true;
    }
    if PROSE_NAMES.contains(&base.as_str()) {
        return false;
    }
    if CODE_EXTS.contains(&ext) {
        return true;
    }
    if PROSE_EXTS.contains(&ext) {
        return false;
    }
    // Dockerfile.dev, .env.local: the first part decides
    let dotted = base.strip_prefix('.');
    if let Some((head, _)) = dotted.unwrap_or(&base).split_once('.') {
        let head = &base[..head.len() + usize::from(dotted.is_some())];
        if CODE_NAMES.contains(&head) {
            return true;
        }
        if PROSE_NAMES.contains(&head) {
            return false;
        }
    }
    // .foorc
    dotted.is_some_and(|name| {
        name.len() > 2
            && name.ends_with("rc")
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    })
}

/// plainText.ts looksLikeText: a NUL byte or more than 1% control characters mean binary
pub fn looks_like_text(head: &[u8]) -> bool {
    if head.starts_with(&[0xff, 0xfe]) || head.starts_with(&[0xfe, 0xff]) {
        return true;
    }
    if head.contains(&0) {
        return false;
    }
    let control = head
        .iter()
        .filter(|&&b| (b < 0x20 && !(0x09..=0x0d).contains(&b) && b != 0x1b) || b == 0x7f)
        .count();
    control * 100 <= head.len()
}

/// Can LightRead open this file? Books by extension, everything else by looking at its first 64 KB,
/// so a video or an archive is turned down without being read into memory.
pub fn is_readable_file(path: &Path) -> std::io::Result<bool> {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    if name.ends_with(".fb2.zip") || BOOK_EXTS.contains(&extension(&name)) {
        return Ok(true);
    }
    let mut head = Vec::new();
    std::fs::File::open(path)?
        .take(SNIFF_BYTES)
        .read_to_end(&mut head)?;
    // A book without a proper extension: the importer names it by its content (importName.ts)
    let book = head.starts_with(b"%PDF-")
        || head.starts_with(b"PK\x03\x04")
        || head.starts_with(b"AT&TFORM")
        || head.get(60..68) == Some(b"BOOKMOBI");
    Ok(book || looks_like_text(&head))
}

/// plainText.ts cleanControlChars: terminal colours and the characters XML does not allow
fn clean_control_chars(text: &str) -> String {
    static ANSI: OnceLock<Regex> = OnceLock::new();
    ANSI.get_or_init(|| Regex::new(r"\x1b\[[0-?]*[ -/]*[@-~]").unwrap())
        .replace_all(text, "")
        .chars()
        .filter(|&c| matches!(c, '\t' | '\n' | '\r') || (c >= ' ' && c != '\u{7f}'))
        .collect()
}

/// plainText.ts prettyJsonIfMinified. Works on the source text, so long numbers keep all their digits
fn pretty_json_if_minified(text: &str, file_name: &str) -> Option<String> {
    let base = file_name.to_lowercase();
    if !matches!(extension(&base), "json" | "geojson" | "ipynb")
        || text.bytes().filter(|&b| b == b'\n').count() > 2
        || utf16_len(text) < 120
        || serde_json::from_str::<serde::de::IgnoredAny>(text).is_err()
    {
        return None;
    }
    // Valid JSON from here on
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len() * 2);
    let mut depth = 0;
    let newline = |out: &mut String, depth: usize| {
        out.push('\n');
        out.push_str(&"  ".repeat(depth));
    };
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b' ' | b'\t' | b'\r' | b'\n' => i += 1,
            open @ (b'{' | b'[') => {
                out.push(open as char);
                i += 1;
                while bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                if matches!(bytes[i], b'}' | b']') {
                    out.push(bytes[i] as char);
                    i += 1;
                } else {
                    depth += 1;
                    newline(&mut out, depth);
                }
            }
            close @ (b'}' | b']') => {
                depth -= 1;
                newline(&mut out, depth);
                out.push(close as char);
                i += 1;
            }
            b',' => {
                out.push(',');
                newline(&mut out, depth);
                i += 1;
            }
            b':' => {
                out.push_str(": ");
                i += 1;
            }
            b'"' => {
                let start = i;
                i += 1;
                while bytes[i] != b'"' {
                    i += if bytes[i] == b'\\' { 2 } else { 1 };
                }
                i += 1;
                let raw = &text[start..i];
                // "\u4e2d" is shown as 中; half a surrogate pair stays as written
                match serde_json::from_str::<String>(raw).and_then(|s| serde_json::to_string(&s)) {
                    Ok(s) => out.push_str(&s),
                    Err(_) => out.push_str(raw),
                }
            }
            _ => {
                let start = i;
                while i < bytes.len()
                    && !matches!(bytes[i], b',' | b'}' | b']' | b' ' | b'\t' | b'\r' | b'\n')
                {
                    i += 1;
                }
                out.push_str(&text[start..i]);
            }
        }
    }
    Some(out)
}

/// plainText.ts codeChapters: one `<li>` a line, the list numbers them, 1000 lines a chapter
pub(crate) fn code_chapters(text: &str, file_name: &str) -> Vec<Chapter> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let body = match pretty_json_if_minified(text, file_name) {
        Some(pretty) => clean_control_chars(&pretty),
        None => clean_control_chars(text),
    };
    let mut lines = split_lines(&body);
    if lines.len() > 1 && lines.last() == Some(&"") {
        lines.pop();
    }
    let total = lines.len();
    let padding = total.to_string().len() + 2;
    lines
        .chunks(LINES_PER_CHAPTER)
        .enumerate()
        .map(|(n, chunk)| {
            let first = n * LINES_PER_CHAPTER + 1;
            let items = chunk
                .iter()
                .map(|line| {
                    let line = line
                        .replace('&', "&amp;")
                        .replace('<', "&lt;")
                        .replace('>', "&gt;");
                    format!("<li>{line}</li>")
                })
                .collect::<Vec<_>>()
                .join("\n");
            Chapter {
                title: if total <= LINES_PER_CHAPTER {
                    display_name(file_name).to_string()
                } else {
                    format!("{first}–{}", first + chunk.len() - 1)
                },
                html: format!(
                    "<ol class=\"code\" start=\"{first}\" style=\"padding-left: {padding}ch\">\n{items}\n</ol>"
                ),
            }
        })
        .collect()
}

/// textToEpub.ts textBookTitle for `txt`: package.json keeps its extension, a novel does not
pub(crate) fn book_title(file_name: &str) -> &str {
    let name = display_name(file_name);
    if is_code_name(file_name) {
        return name;
    }
    match crate::txt_epub::base_name(name) {
        "" => name,
        base => base,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The quoted words of `const <name> = new Set([ … ])` in plainText.ts
    fn front_end_set(name: &str) -> Vec<String> {
        let source = include_str!("../../src/services/plainText.ts");
        let start = source.find(&format!("const {name} = new Set([")).unwrap();
        let list = &source[start..start + source[start..].find("])").unwrap()];
        Regex::new(r"'([^']+)'")
            .unwrap()
            .captures_iter(list)
            .map(|c| c[1].to_string())
            .collect()
    }

    #[test]
    fn name_lists_match_the_front_end() {
        for (name, ours) in [
            ("PROSE_EXTS", PROSE_EXTS),
            ("CODE_EXTS", CODE_EXTS),
            ("PROSE_NAMES", PROSE_NAMES),
            ("CODE_NAMES", CODE_NAMES),
        ] {
            assert_eq!(front_end_set(name), ours, "{name}");
        }
    }

    #[test]
    fn code_and_prose_names() {
        for name in [
            "a.json",
            "b.YAML",
            "main.go",
            "Dockerfile",
            "Dockerfile.dev",
            "CMakeLists.txt",
            ".gitignore",
            ".env.local",
            ".foorc",
            "src/lib/util.rs",
            "C:\\proj\\main.c",
        ] {
            assert!(is_code_name(name), "{name}");
        }
        for name in [
            "a.txt",
            "README",
            "license.MIT",
            "notes.rst",
            "weird.xyz",
            "noext",
            "我的书.txt",
            "",
        ] {
            assert!(!is_code_name(name), "{name}");
        }
        assert_eq!(book_title("package.json"), "package.json");
        assert_eq!(book_title("a.b 我的书.txt"), "a.b 我的书");
    }

    #[test]
    fn content_decides_what_is_text() {
        assert!(looks_like_text("hello\n\tworld\r\n中文".as_bytes()));
        assert!(looks_like_text(b"\x1b[32mINFO\x1b[0m ok"));
        assert!(looks_like_text(b""));
        assert!(looks_like_text(&[0xff, 0xfe, 0x41, 0]));
        assert!(!looks_like_text(&[0x89, b'P', b'N', b'G', 0]));
        let mut noisy = vec![b'a'; 1000];
        noisy[..30].fill(2);
        assert!(!looks_like_text(&noisy));
    }

    #[test]
    fn readable_files_by_extension_or_content() {
        let dir = std::env::temp_dir().join(format!("lightread-readable-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let readable = |name: &str, content: &[u8]| {
            std::fs::write(dir.join(name), content).unwrap();
            is_readable_file(&dir.join(name)).unwrap()
        };
        assert!(readable("main.py", b"print(1)\n"));
        assert!(readable("Dockerfile", b"FROM scratch\n"));
        assert!(readable("notes.xyz", "随便写写".as_bytes()));
        assert!(readable("book.epub", b"PK\x03\x04\0\0"));
        assert!(readable("book.epup", b"PK\x03\x04\0\0"));
        assert!(readable("book.fb2.zip", b"PK\x03\x04\0\0"));
        assert!(readable("book (1)", b"%PDF-1.7\n\0\0"));
        assert!(!readable("clip.mkv", &[0x1a, 0x45, 0xdf, 0xa3, 0, 0]));
        assert!(!readable("fake.py", &[1, 2, 0, 0]));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn minified_json_is_indented_without_losing_digits() {
        let text = format!(
            r#"{{"id":12345678901234567890,"e":[],"o":{{ }},"s":"a\"b,{{\u4e2d","n":[1,-2.5,true,null],"pad":"{}"}}"#,
            "x".repeat(100)
        );
        let pretty = pretty_json_if_minified(&text, "a.JSON").unwrap();
        assert!(pretty.starts_with(
            "{\n  \"id\": 12345678901234567890,\n  \"e\": [],\n  \"o\": {},\n  \"s\": \"a\\\"b,{中\",\n  \"n\": [\n    1,\n    -2.5,\n    true,\n    null\n  ],\n"
        ), "{pretty}");
        assert!(pretty.ends_with("\"\n}"));
        assert!(pretty_json_if_minified(&text, "a.txt").is_none());
        assert!(pretty_json_if_minified(&text[1..], "a.json").is_none());
    }
}
