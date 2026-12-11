#!/usr/bin/env python3
"""Builds the fixed evaluation set for the local voice (Qwen3-TTS 0.6B): book prose cut the way the app's chunk
planner cuts it (CHUNK_PROFILES.qwenPhone: 120-180 weight units, at least 4 sentences; first chunk <= 30),
plus the hand-written hard cases in hard-cases.json.

usage: build-evalset.py <format-corpus dir> > evalset.json      (needs opencc-python-reimplemented)
The books are the public-domain ones of scripts/format-corpus (Gutenberg #24264, #23962, Standard Ebooks P&P).
"""
import html, json, os, re, sys, zipfile
from opencc import OpenCC

corpus = sys.argv[1]
here = os.path.dirname(os.path.abspath(__file__))
t2s = OpenCC("t2s")

CJK = re.compile(r"[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]")


def weight(text):  # listenPlan.ts speechWeight
    w = 0.0
    for ch in text:
        if CJK.match(ch): w += 1
        elif ch.isalnum(): w += 0.35
        elif ch in "。！？!?….．": w += 1
        elif ch in "，,、；;：:—": w += 0.6
    return w


def sentences(par, zh):
    pat = r"[^。！？；…]*[。！？；…]+[”’」』\"]*" if zh else r"[^.!?]*[.!?]+[\"”’')]*\s*"
    out = [m.group(0) for m in re.finditer(pat, par)]
    if not zh:  # "Mr." "Mrs." "Dr." do not end a sentence (the app's Intl.Segmenter knows)
        merged = []
        for s in out:
            if merged and re.search(r"\b(Mr|Mrs|Ms|Dr|St)\.\s*$", merged[-1]): merged[-1] += s
            else: merged.append(s)
        out = merged
    rest = par[sum(len(s) for s in out):]
    if rest.strip(): out.append(rest)
    return [s for s in out if s.strip()]


def chunks(pars, zh, first_max=30, target=120, limit=180, min_sentences=4):
    """paragraph list -> chunk texts (paragraphs inside a chunk joined by a line break, like the reader hands them over)"""
    sents = []
    for p in pars:
        ss = sentences(p, zh)
        for i, s in enumerate(ss):
            sents.append((s.strip() if zh else s.strip() + " ", i == len(ss) - 1))
    out, cur, w, n = [], "", 0.0, 0
    for s, par_end in sents:
        sw = weight(s)
        lim, tgt, mins = (first_max, first_max, 1) if not out else (limit, target, min_sentences)
        if cur and w + sw > lim:
            out.append(cur.strip()); cur, w, n = "", 0.0, 0
            lim, tgt, mins = limit, target, min_sentences
        cur += s + ("\n" if par_end else ""); w += sw; n += 1
        if w >= tgt and n >= mins:
            out.append(cur.strip()); cur, w, n = "", 0.0, 0
    if cur.strip(): out.append(cur.strip())
    return out


def zh_paragraphs(raw):
    raw = raw.replace("\r", "").replace("．", "。").replace("﹔", "；").replace("：：", "：").replace("﹖", "？").replace("﹗", "！")
    raw = re.sub(r"\n(?!\n|　　)", "", raw)  # hard wraps
    return [re.sub(r"\s+", "", p) for p in re.split(r"\n+", raw) if len(p.strip()) > 1]


def epub_text(path):
    z = zipfile.ZipFile(path)
    out = {}
    for n in z.namelist():
        if n.endswith((".xhtml", ".html")):
            s = z.read(n).decode("utf-8", "replace")
            s = re.sub(r"<(script|style|head)[^>]*>.*?</\1>", "", s, flags=re.S)
            s = re.sub(r"</(p|div|h\d|blockquote)>", "\n", s)
            out[n] = html.unescape(re.sub(r"<[^>]+>", "", s))
    return out


def after(text, anchor, skip_heading=True):
    i = text.index(anchor)
    j = text.index("\n", i) if skip_heading else i
    return text[j:j + 6000]


items = []


def add(prefix, cat, lang, texts):
    for k, t in enumerate(texts):
        items.append({"id": f"{prefix}-{k + 1}", "cat": cat, "lang": lang, "text": t})


xiyou = open(os.path.join(corpus, "txt/西遊記.txt"), encoding="utf-8").read()
honglou = "".join(v for _, v in sorted(epub_text(os.path.join(corpus, "epub/紅樓夢.epub")).items()))

# Simplified prose: three passages per book, chunk 0 is a "first chunk" (one or two sentences), then full-size chunks
for name, book, anchors in (("honglou", honglou, ["第三回", "第六回", "第二十三回"]), ("xiyou", xiyou, ["第二回", "第七回", "第二八回"])):
    for a, anchor in enumerate(anchors):
        pars = [p for p in zh_paragraphs(t2s.convert(after(book, anchor))) if re.search(r"[。！？]", p)]
        pars = [re.sub(r"^[—\-]+", "", p) for p in pars]
        cs = chunks(pars, True)
        add(f"zh-{name}{a + 1}-first", "first", "zh", cs[:1])
        add(f"zh-{name}{a + 1}", "prose", "zh", [c for c in cs[1:] if weight(c) >= 100][:3 if a == 0 else 2])

# Traditional prose (as the book has it)
pars = zh_paragraphs(after(xiyou, "第五回"))
cs = chunks(pars, True)
add("zht-xiyou-first", "first", "zh", cs[:1])
add("zht-xiyou", "traditional", "zh", [c for c in cs[1:] if weight(c) >= 100][:5])

# a poem with line breaks (Traditional), as it stands in the book
i = xiyou.index("混沌未分天地亂")
items.append({"id": "zht-poem", "cat": "traditional", "lang": "zh", "text": "\n".join(l.strip("　 ") for l in xiyou[i:i + 80].split("\n")[:4])})

pride = epub_text(os.path.join(corpus, "epub/Pride-StandardEbooks.epub"))
for a, ch in enumerate(["chapter-1", "chapter-3", "chapter-34"]):
    text = pride[f"epub/text/{ch}.xhtml"]
    pars = [re.sub(r"\s+", " ", p).strip() for p in text.split("\n") if len(p.strip()) > 20]
    cs = chunks(pars, False)
    add(f"en-pride{a + 1}-first", "first", "en", cs[:1])
    add(f"en-pride{a + 1}", "prose", "en", [c for c in cs[1:] if weight(c) >= 100][:4 if a == 0 else 3])

items += json.load(open(os.path.join(here, "hard-cases.json"), encoding="utf-8"))
ids = [it["id"] for it in items]
assert len(ids) == len(set(ids)), "duplicate ids"
json.dump(items, sys.stdout, ensure_ascii=False, indent=1)
