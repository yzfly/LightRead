#!/usr/bin/env python3
"""Objective measurements for one synthesis run of the local-voice evaluation set.

usage: measure.py <evalset.json> <run dir> [--asr-only] [--budget-s N]
  run dir holds <id>__<voice>[__s<seed>].wav, plus (optional, written by run.sh) trace.jsonl and timing.tsv in synthesis order.
  ASR models are looked up under $QTTS_ASR (sv/ pf/ vad.onnx, faster-whisper large-v3-turbo in the HF cache).
  Transcripts are cached next to each wav (<wav>.asr.json), so a run can be measured in several short passes.
writes <run dir>/metrics.jsonl (one line per wav) and prints a summary; summarize.py compares runs.

What it measures and how:
  intelligibility  ASR round trip. zh: SenseVoice (no ITN) and Paraformer; en: Whisper large-v3-turbo and SenseVoice.
                   Reference = the item's "spoken" form (how a careful reader says it), else its text. zh is compared
                   as toneless pinyin syllables (homophones the ASR picks are not errors) and also as characters;
                   en as normalized words. "best" takes the lower of the two recognizers per item: an error both make is
                   far more likely in the audio than in the recognizer.
  failure modes    from the alignment (tail deletions = truncated, tail insertions = runaway / repeated ending, inner deletion
                   runs = skipped clause), from the engine trace (pieces that hit the frame cap) and from the signal
                   (silence > 0.8 s inside a piece, clipped samples, DC).
  seams            for each join of two pieces inside a chunk: pause length (trailing silence + inserted + leading silence),
                   level step and pitch step between the pieces. Pauses the model makes on its own inside pieces are
                   listed for comparison.
  loudness         integrated LUFS per item, active RMS per piece. rate: spoken units per second of non-silent audio.
"""
import glob, hashlib, json, os, re, sys, time, wave
import numpy as np

ASR_DIR = os.environ.get("QTTS_ASR", os.path.expanduser("~/tokenssh-build/runs/qtts-quality/asr"))
SR = 24000

# ---------------- text ----------------

_t2s = None
def t2s(s):
    global _t2s
    if _t2s is None:
        from opencc import OpenCC
        _t2s = OpenCC("t2s")
    return _t2s.convert(s)

CJK = re.compile(r"[㐀-䶿一-鿿豈-﫿]")
ZH_DIGIT = dict(zip("0123456789", "零一二三四五六七八九"))

def zh_tokens(s, pinyin):
    """Chinese characters (or their toneless pinyin) and single Latin letters, everything else dropped"""
    from pypinyin import lazy_pinyin
    s = t2s(s).lower()
    s = "".join(ZH_DIGIT.get(ch, ch) for ch in s)  # a recognizer that writes digits anyway: read them one by one
    out = []
    for ch in s:
        if CJK.match(ch): out.append(ch)
        elif "a" <= ch <= "z": out.append(ch)
    if pinyin:
        hans = "".join(c if CJK.match(c) else " " for c in out)
        py = lazy_pinyin(hans, errors=lambda x: list(x))
        out = [p for p in (x.strip() if CJK.match(c) else c for x, c in zip(py, out))] if len(py) == len(out) else [
            lazy_pinyin(c)[0] if CJK.match(c) else c for c in out]
    return out

_en_norm = None
def en_tokens(s):
    global _en_norm
    if _en_norm is None:
        from whisper_normalizer.english import EnglishTextNormalizer
        _en_norm = EnglishTextNormalizer()
    s = s.replace("’", "'").replace("—", " ").replace("–", " ")
    return _en_norm(s).split()

def align(ref, hyp):
    """Levenshtein alignment -> list of ops ('=', 's', 'd', 'i') in reference order"""
    n, m = len(ref), len(hyp)
    d = np.zeros((n + 1, m + 1), dtype=np.int32)
    d[:, 0] = np.arange(n + 1); d[0, :] = np.arange(m + 1)
    for i in range(1, n + 1):
        ri = ref[i - 1]
        row, prev = d[i], d[i - 1]
        for j in range(1, m + 1):
            row[j] = min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (ri != hyp[j - 1]))
    ops = []
    i, j = n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and d[i, j] == d[i - 1, j - 1] + (ref[i - 1] != hyp[j - 1]):
            ops.append("=" if ref[i - 1] == hyp[j - 1] else "s"); i -= 1; j -= 1
        elif i > 0 and d[i, j] == d[i - 1, j] + 1:
            ops.append("d"); i -= 1
        else:
            ops.append("i"); j -= 1
    return ops[::-1]

def error_stats(ref, hyp):
    ops = align(ref, hyp)
    n = max(1, len(ref))
    errs = sum(o != "=" for o in ops)
    def run_at(seq, kind):
        k = 0
        for o in seq:
            if o == kind: k += 1
            elif o == "=" or o == "s": break
        return k
    tail_del, tail_ins = run_at(ops[::-1], "d"), run_at(ops[::-1], "i")
    head_del = run_at(ops, "d")
    inner, cur, best = ops[head_del:len(ops) - tail_del if tail_del else len(ops)], 0, 0
    for o in inner:
        cur = cur + 1 if o == "d" else 0
        best = max(best, cur)
    ins_run, cur = 0, 0
    for o in ops:
        cur = cur + 1 if o == "i" else 0
        ins_run = max(ins_run, cur)
    return {"n": len(ref), "err": errs, "rate": errs / n, "sub": ops.count("s"), "del": ops.count("d"), "ins": ops.count("i"),
            "tail_del": tail_del, "tail_ins": tail_ins, "head_del": head_del, "inner_del_run": best, "ins_run": ins_run}

# ---------------- ASR ----------------

_models = {}
def sherpa(kind):
    import sherpa_onnx
    if kind not in _models:
        if kind == "sv":
            _models[kind] = sherpa_onnx.OfflineRecognizer.from_sense_voice(
                model=f"{ASR_DIR}/sv/model.int8.onnx", tokens=f"{ASR_DIR}/sv/tokens.txt", num_threads=4, use_itn=False, language="auto")
        else:
            _models[kind] = sherpa_onnx.OfflineRecognizer.from_paraformer(
                paraformer=f"{ASR_DIR}/pf/model.int8.onnx", tokens=f"{ASR_DIR}/pf/tokens.txt", num_threads=4)
    return _models[kind]

def resample16(x):
    from scipy.signal import resample_poly
    return resample_poly(x, 2, 3).astype(np.float32)

def segments16(x16, max_s=18.0):
    """cut at the quietest 50 ms near each max_s boundary, so the recognizers see their trained lengths"""
    out, start, n = [], 0, len(x16)
    step, win = int(max_s * 16000), 800
    while n - start > step * 1.25:
        lo, hi = start + int(step * 0.6), start + step
        e = [float(np.mean(x16[k:k + win] ** 2)) for k in range(lo, hi, win // 2)]
        cut = lo + int(np.argmin(e)) * (win // 2) + win // 2
        out.append(x16[start:cut]); start = cut
    out.append(x16[start:])
    return out

def asr_sherpa(kind, x16):
    rec = sherpa(kind)
    texts = []
    for seg in segments16(x16):
        s = rec.create_stream()
        s.accept_waveform(16000, seg)
        rec.decode_stream(s)
        texts.append(s.result.text)
    return " ".join(texts)

def asr_whisper(x16, lang):
    if "wh" not in _models:
        from faster_whisper import WhisperModel
        snap = glob.glob(os.path.expanduser("~/.cache/huggingface/hub/models--deepdml--faster-whisper-large-v3-turbo-ct2/snapshots/*/"))[0]
        _models["wh"] = WhisperModel(snap, device="cpu", compute_type="int8", cpu_threads=8)
    segs, _ = _models["wh"].transcribe(x16, language=lang, beam_size=5, condition_on_previous_text=False, temperature=0.0)
    return "".join(s.text for s in segs).strip()

def transcripts(path, x, lang):
    cache = path + ".asr.json"
    digest = hashlib.sha1(x.tobytes()).hexdigest()
    if os.path.exists(cache):
        c = json.load(open(cache))
        if c.get("sha1") == digest: return c
    x16 = resample16(x)
    c = {"sha1": digest, "sv": asr_sherpa("sv", x16)}
    if lang == "zh": c["pf"] = asr_sherpa("pf", x16)
    else: c["wh"] = asr_whisper(x16, "en")
    json.dump(c, open(cache, "w"), ensure_ascii=False)
    return c

# ---------------- signal ----------------

def read_wav(path):
    w = wave.open(path)
    assert w.getframerate() == SR and w.getnchannels() == 1 and w.getsampwidth() == 2, path
    return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)

def frame_rms(x, hop=240):
    n = len(x) // hop
    return np.sqrt(np.mean(x[:n * hop].reshape(n, hop) ** 2, axis=1) + 1e-12) if n else np.zeros(0)

def silence_runs(rms, thr):
    """[(first frame, length)] of runs below thr"""
    out, start = [], None
    for i, v in enumerate(rms):
        if v < thr:
            if start is None: start = i
        elif start is not None:
            out.append((start, i - start)); start = None
    if start is not None: out.append((start, len(rms) - start))
    return out

def db(v): return 20 * np.log10(max(v, 1e-9))

def active_rms(rms):
    if not len(rms): return 0.0
    a = rms[rms >= rms.max() * 0.1]
    return float(np.sqrt(np.mean(a ** 2))) if len(a) else 0.0

def f0_median(x):
    """median pitch (Hz) of the voiced frames, None when there are none"""
    try:
        import parselmouth
        p = parselmouth.Sound(x.astype(np.float64), SR).to_pitch(time_step=0.01, pitch_floor=60, pitch_ceiling=500)
        f = p.selected_array["frequency"]; f = f[f > 0]
        return float(np.median(f)) if len(f) >= 5 else None
    except Exception:
        return None

def units(text, lang):
    return len([c for c in t2s(text) if CJK.match(c)]) + len(re.findall(r"[A-Za-z]+", text)) if lang == "zh" else len(en_tokens(text))

def measure_signal(xi, trace, ref_text, lang):
    x = xi.astype(np.float32) / 32768.0
    rms = frame_rms(x)
    thr = max(0.0012, (rms.max() if len(rms) else 0) * 0.0126)  # listenPlan.ts analyzeSpeech
    runs = silence_runs(rms, thr)
    voiced = int(np.sum(rms >= thr))
    out = {"dur": len(x) / SR, "peak_db": db(float(np.max(np.abs(x))) if len(x) else 0), "clipped": int(np.sum(np.abs(xi) >= 32760)),
           "dc": float(np.mean(x)) if len(x) else 0.0, "active_rms_db": db(active_rms(rms)), "speech_s": voiced / 100.0,
           "lead_ms": (runs[0][1] * 10 if runs and runs[0][0] == 0 else 0),
           "tail_ms": (runs[-1][1] * 10 if runs and runs[-1][0] + runs[-1][1] == len(rms) else 0)}
    try:
        import pyloudnorm
        out["lufs"] = float(pyloudnorm.Meter(SR).integrated_loudness(x)) if len(x) >= SR * 0.5 else None
    except Exception:
        out["lufs"] = None
    out["rate"] = units(ref_text, lang) / max(0.2, voiced / 100.0)
    joins, pieces, inner = [], [], []
    if trace:
        ps = trace["pieces"]
        for k, p in enumerate(ps):
            a, b = p["start"], p["start"] + p["n"]
            prms = frame_rms(x[a:b])
            pr = silence_runs(prms, thr)
            lead = pr[0][1] * 10 if pr and pr[0][0] == 0 else 0
            tail = pr[-1][1] * 10 if pr and pr[-1][0] + pr[-1][1] == len(prms) else 0
            for s0, ln in pr:
                if s0 > 0 and s0 + ln < len(prms) and ln >= 8: inner.append(ln * 10)
            # the piece's last and first 0.6 s of sound, for the step across the join
            body = x[a + lead * 24: b - tail * 24]
            pieces.append({"rms_db": db(active_rms(prms)), "f0": f0_median(body), "lead": lead, "tail": tail, "cap": p["cap"], "frames": p["frames"],
                           "end": p["end"], "secs": p["n"] / SR, "text": p["text"],
                           "f0_head": f0_median(body[:int(0.6 * SR)]), "f0_tail": f0_median(body[-int(0.6 * SR):]),
                           "rms_head": db(active_rms(frame_rms(body[:int(0.6 * SR)]))), "rms_tail": db(active_rms(frame_rms(body[-int(0.6 * SR):])))})
        for k in range(1, len(ps)):
            pad = (ps[k]["start"] - ps[k - 1]["start"] - ps[k - 1]["n"]) / 24.0
            a, b = pieces[k - 1], pieces[k]
            newline = "\n" in ps[k - 1]["text"].rstrip(" ")[-2:] or ps[k - 1]["text"].endswith("\n")
            joins.append({"kind": "clause" if ps[k - 1]["end"] == 1 else "sentence", "pause_ms": a["tail"] + pad + b["lead"], "pad_ms": pad,
                          "level_step_db": b["rms_head"] - a["rms_tail"], "piece_level_step_db": b["rms_db"] - a["rms_db"],
                          "f0_step_st": (12 * np.log2(b["f0_head"] / a["f0_tail"]) if a["f0_tail"] and b["f0_head"] else None),
                          "piece_f0_step_st": (12 * np.log2(b["f0"] / a["f0"]) if a["f0"] and b["f0"] else None)})
    else:
        for s0, ln in runs:
            if s0 > 0 and s0 + ln < len(rms) and ln >= 8: inner.append(ln * 10)
    out["inner_pauses_ms"] = inner
    out["long_silence"] = int(sum(1 for v in inner if v > 800)) + int(sum(1 for j in joins if j["pause_ms"] > 1200))
    out["joins"] = joins
    out["pieces"] = pieces
    out["caps"] = int(sum(p["cap"] for p in pieces))
    return out

# ---------------- main ----------------

def main():
    evalset = {it["id"]: it for it in json.load(open(sys.argv[1]))}
    run = sys.argv[2]
    asr_only = "--asr-only" in sys.argv
    deadline = time.time() + int(sys.argv[sys.argv.index("--budget-s") + 1]) if "--budget-s" in sys.argv else 1e18
    order = [l.split("\t") for l in open(f"{run}/timing.tsv").read().splitlines()] if os.path.exists(f"{run}/timing.tsv") else []
    traces = [json.loads(l) for l in open(f"{run}/trace.jsonl")] if os.path.exists(f"{run}/trace.jsonl") else []
    by_name = {}
    if len(order) == len(traces):
        for row, tr in zip(order, traces): by_name[row[0]] = (row, tr)
    elif traces:
        print(f"warning: {len(order)} timing rows but {len(traces)} traces, seams not measured", file=sys.stderr)
    rows, left = [], 0
    for path in sorted(glob.glob(f"{run}/*.wav")):
        name = os.path.basename(path)[:-4]
        parts = name.split("__")
        it = evalset.get(parts[0])
        if not it: continue
        if time.time() > deadline and not os.path.exists(path + ".asr.json"):
            left += 1; continue
        xi = read_wav(path)
        tr = transcripts(path, xi.astype(np.float32) / 32768.0, it["lang"])
        if asr_only: continue
        ref = it.get("spoken") or it["text"]
        row = {"name": name, "id": parts[0], "voice": parts[1] if len(parts) > 1 else "", "seed": parts[2] if len(parts) > 2 else "", "cat": it["cat"],
               "lang": it["lang"], "ref": ref}
        for k in ("sv", "pf", "wh"):
            if k not in tr: continue
            row[f"hyp_{k}"] = tr[k]
            if it["lang"] == "zh":
                row[f"py_{k}"] = error_stats(zh_tokens(ref, True), zh_tokens(tr[k], True))
                row[f"ch_{k}"] = error_stats(zh_tokens(ref, False), zh_tokens(tr[k], False))
            else:
                row[f"w_{k}"] = error_stats(en_tokens(ref), en_tokens(tr[k]))
        timing, trace = by_name.get(name, (None, None))
        row.update(measure_signal(xi, trace, ref, it["lang"]))
        if timing: row["wall_ms"], row["streams"] = int(timing[1]), int(timing[4])
        rows.append(row)
    if left: print(f"LEFT {left} wavs without transcripts"); return
    if asr_only: print("ASR done"); return
    with open(f"{run}/metrics.jsonl", "w") as f:
        for r in rows: f.write(json.dumps(r, ensure_ascii=False) + "\n")
    print(f"{len(rows)} items -> {run}/metrics.jsonl")

if __name__ == "__main__":
    main()
