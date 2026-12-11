#!/usr/bin/env python3
"""Summary table of one or more measured runs (measure.py), side by side.
usage: summarize.py <run dir>... [--voice female] [--items] [--only <regex on id>]
  --items lists the items whose error rate differs between the first two runs (or all failures of a single run).
"""
import json, re, sys
import numpy as np

args = [a for a in sys.argv[1:] if not a.startswith("--")]
voice = sys.argv[sys.argv.index("--voice") + 1] if "--voice" in sys.argv else None
only = sys.argv[sys.argv.index("--only") + 1] if "--only" in sys.argv else None
if voice: args.remove(voice)
if only: args.remove(only)


def load(run):
    rows = [json.loads(l) for l in open(f"{run}/metrics.jsonl")]
    return [r for r in rows if (not voice or r["voice"] == voice) and (not only or re.search(only, r["id"]))]


def keys(r):
    return ("py_sv", "py_pf") if r["lang"] == "zh" else ("w_wh", "w_sv")


def best(r, field="rate"):
    return min(r[k][field] for k in keys(r) if k in r)


def both(r, field, n):
    """a failure mode counts when both recognizers show it"""
    return all(r[k][field] >= n for k in keys(r) if k in r)


def pooled(rows, key):
    n = sum(r[key]["n"] for r in rows if key in r)
    return 100 * sum(r[key]["err"] for r in rows if key in r) / n if n else float("nan")


def pooled_best(rows):
    n = sum(r[keys(r)[0]]["n"] for r in rows)
    return 100 * sum(min(r[k]["err"] for k in keys(r) if k in r) for r in rows) / n if n else float("nan")


def pct(v, p):
    return float(np.percentile(v, p)) if len(v) else float("nan")


def summary(rows):
    zh = [r for r in rows if r["lang"] == "zh"]
    en = [r for r in rows if r["lang"] == "en"]
    out = {}
    out["items"] = len(rows)
    out["zh pinyin CER % (SenseVoice)"] = pooled(zh, "py_sv")
    out["zh pinyin CER % (Paraformer)"] = pooled(zh, "py_pf")
    out["zh pinyin CER % (best of two)"] = pooled_best(zh)
    out["zh char CER % (SenseVoice)"] = pooled(zh, "ch_sv")
    out["en WER % (Whisper)"] = pooled(en, "w_wh")
    out["en WER % (SenseVoice)"] = pooled(en, "w_sv")
    out["en WER % (best of two)"] = pooled_best(en)
    for cat in sorted(set(r["cat"] for r in rows)):
        for lang, sub in (("zh", zh), ("en", en)):
            c = [r for r in sub if r["cat"] == cat]
            if c: out[f"  {lang} {cat} ({len(c)}) err %"] = pooled_best(c)
    out["items with error > 20 % (both ASR)"] = sum(best(r) > 0.2 for r in rows)
    out["truncated ending (>=3 units lost, both ASR)"] = sum(both(r, "tail_del", 3) or (r[keys(r)[0]]["n"] < 6 and best(r, "tail_del") >= 1 and best(r) >= 0.5) for r in rows)
    out["extra / repeated ending (>=3 units, both ASR)"] = sum(both(r, "tail_ins", 3) for r in rows)
    out["skipped stretch (>=4 units, both ASR)"] = sum(both(r, "inner_del_run", 4) for r in rows)
    out["inserted stretch (>=4 units, both ASR)"] = sum(both(r, "ins_run", 4) for r in rows)
    out["pieces that hit the frame cap"] = sum(r["caps"] for r in rows)
    out["silences > 0.8 s inside a chunk"] = sum(r["long_silence"] for r in rows)
    out["items with clipped samples"] = sum(r["clipped"] > 0 for r in rows)
    out["peak dBFS max"] = max(r["peak_db"] for r in rows)
    joins = [j for r in rows for j in r["joins"]]
    for kind in ("clause", "sentence"):
        p = [j["pause_ms"] for j in joins if j["kind"] == kind]
        out[f"join pause at {kind} end ms: median"] = pct(p, 50)
        out[f"join pause at {kind} end ms: p10 / p90"] = f"{pct(p, 10):.0f} / {pct(p, 90):.0f}"
        out[f"join pause at {kind} end ms: max"] = max(p) if p else float("nan")
        out[f"joins at {kind} end"] = len(p)
    inner = [v for r in rows for v in r["inner_pauses_ms"]]
    out["pauses inside pieces ms: median / p90"] = f"{pct(inner, 50):.0f} / {pct(inner, 90):.0f}"
    ls = [abs(j["level_step_db"]) for j in joins]
    out["level step across joins dB: median / p95"] = f"{pct(ls, 50):.1f} / {pct(ls, 95):.1f}"
    pl = [abs(j["piece_level_step_db"]) for j in joins]
    out["piece-to-piece level dB: median / p95"] = f"{pct(pl, 50):.1f} / {pct(pl, 95):.1f}"
    fs = [abs(j["piece_f0_step_st"]) for j in joins if j["piece_f0_step_st"] is not None]
    out["piece-to-piece median pitch, semitones: median / p95"] = f"{pct(fs, 50):.1f} / {pct(fs, 95):.1f}"
    for v in sorted(set(r["voice"] for r in rows)):
        vr = [r for r in rows if r["voice"] == v]
        l = [r["lufs"] for r in vr if r["lufs"] is not None and r["dur"] >= 3]
        out[f"{v}: loudness LUFS mean / sd / min / max"] = f"{np.mean(l):.1f} / {np.std(l):.2f} / {min(l):.1f} / {max(l):.1f}"
        a = [r["active_rms_db"] for r in vr]
        out[f"{v}: active RMS dBFS mean / sd"] = f"{np.mean(a):.1f} / {np.std(a):.2f}"
        for lang in ("zh", "en"):
            rt = [r["rate"] for r in vr if r["lang"] == lang and r["dur"] >= 3]
            if rt: out[f"{v}: {lang} rate units/s mean / CV %"] = f"{np.mean(rt):.2f} / {100 * np.std(rt) / np.mean(rt):.1f}"
        f0 = [p["f0"] for r in vr for p in r["pieces"] if p["f0"]]
        if f0: out[f"{v}: piece median pitch Hz mean / sd"] = f"{np.mean(f0):.0f} / {np.std(f0):.1f}"
        out[f"{v}: lead / tail silence ms median"] = f"{np.median([r['lead_ms'] for r in vr]):.0f} / {np.median([r['tail_ms'] for r in vr]):.0f}"
    t = [r for r in rows if "wall_ms" in r]
    if t:
        out["speed, all items (audio / wall)"] = sum(r["dur"] for r in t) * 1000 / sum(r["wall_ms"] for r in t)
        t4 = [r for r in t if r["streams"] >= 4 and r["dur"] >= 15]
        if t4: out["speed, 4-stream chunks >= 15 s"] = sum(r["dur"] for r in t4) * 1000 / sum(r["wall_ms"] for r in t4)
    out["audio minutes"] = sum(r["dur"] for r in rows) / 60
    return out


runs = [load(a) for a in args]
sums = [summary(r) for r in runs]
names = [a.rstrip("/").split("/")[-1] for a in args]
print("metric\t" + "\t".join(names))
for k in sums[0]:
    cells = []
    for s in sums:
        v = s.get(k, "")
        cells.append(f"{v:.2f}" if isinstance(v, float) else str(v))
    print(k + "\t" + "\t".join(cells))

if "--items" in sys.argv:
    print()
    if len(runs) == 1:
        for r in sorted(runs[0], key=lambda r: -best(r)):
            if best(r) > 0.1 or r["caps"] or r["long_silence"]:
                k = min((k for k in keys(r) if k in r), key=lambda k: r[k]["err"])
                print(f"{r['name']}\t{100 * best(r):.0f}%\tcaps {r['caps']} sil {r['long_silence']}\n   ref: {r['ref'][:110]!r}\n   hyp: {r['hyp_' + k.split('_')[1]][:110]!r}")
    else:
        b = {r["name"]: r for r in runs[1]}
        for r in runs[0]:
            o = b.get(r["name"])
            if o and abs(best(r) - best(o)) >= 0.05:
                print(f"{r['name']}\t{100 * best(r):.0f}% -> {100 * best(o):.0f}%")
