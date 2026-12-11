#!/usr/bin/env python3
"""Speaker similarity of synthesized items: is a cloned voice the same voice on every text, and how far apart are the voices.
usage: speaker-sim.py <voices dir with <voice>.wav> <run dir>... [--model eres2net|wespeaker]
  Embeddings: 3D-Speaker ERes2Net (zh, 200k speakers) by default, WeSpeaker ResNet34 (VoxCeleb) as a second opinion; cosine similarity.
  Items shorter than 3 s are left out (too short for a stable embedding).
prints per voice: similarity of each item to the voice's own centroid (mean / min), to the reference clip, by language,
and the matrix of similarities between voice centroids.
"""
import glob, json, os, sys, wave
import numpy as np
import sherpa_onnx
from scipy.signal import resample_poly

ASR_DIR = os.environ.get("QTTS_ASR", os.path.expanduser("~/tokenssh-build/runs/qtts-quality/asr"))
MODELS = {"eres2net": "3dspeaker_speech_eres2net_base_200k_sv_zh-cn_16k-common.onnx", "wespeaker": "wespeaker_en_voxceleb_resnet34_LM.onnx"}
which = sys.argv[sys.argv.index("--model") + 1] if "--model" in sys.argv else "eres2net"
args = [a for a in sys.argv[1:] if not a.startswith("--") and a != which]
voices_dir, runs = args[0], args[1:]
ex = sherpa_onnx.SpeakerEmbeddingExtractor(sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=f"{ASR_DIR}/spk/{MODELS[which]}", num_threads=4))


def embed(path):
    cache = f"{path}.{which}.npy"
    if os.path.exists(cache) and os.path.getmtime(cache) >= os.path.getmtime(path): return np.load(cache)
    w = wave.open(path)
    x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    if w.getnchannels() > 1: x = x.reshape(-1, w.getnchannels()).mean(axis=1)
    if len(x) < w.getframerate() * 3: return None
    x16 = resample_poly(x, 16000, w.getframerate()).astype(np.float32)
    s = ex.create_stream(); s.accept_waveform(16000, x16); s.input_finished()
    e = np.array(ex.compute(s), dtype=np.float32)
    e /= np.linalg.norm(e) + 1e-9
    np.save(cache, e)
    return e


by_voice = {}
for run in runs:
    for path in sorted(glob.glob(f"{run}/*.wav")):
        parts = os.path.basename(path)[:-4].split("__")
        if len(parts) < 2: continue
        e = embed(path)
        if e is None: continue
        lang = "en" if parts[0].startswith("en-") else "zh"
        by_voice.setdefault(parts[1], []).append((parts[0], lang, e))

cent = {}
print("voice\titems\tto centroid mean\tmin\tzh mean\ten mean\tzh-vs-en centroids\tto reference clip mean")
for v, items in sorted(by_voice.items()):
    E = np.stack([e for _, _, e in items])
    c = E.mean(axis=0); c /= np.linalg.norm(c)
    cent[v] = c
    sims = E @ c
    zh = np.array([s for (_, l, _), s in zip(items, sims) if l == "zh"]); en = np.array([s for (_, l, _), s in zip(items, sims) if l == "en"])
    czh = np.stack([e for _, l, e in items if l == "zh"]).mean(axis=0) if len(zh) else None
    cen = np.stack([e for _, l, e in items if l == "en"]).mean(axis=0) if len(en) else None
    cross = float(czh @ cen / (np.linalg.norm(czh) * np.linalg.norm(cen))) if czh is not None and cen is not None else float("nan")
    ref = embed(f"{voices_dir}/{v}.wav") if os.path.exists(f"{voices_dir}/{v}.wav") else None
    to_ref = float((E @ ref).mean()) if ref is not None else float("nan")
    worst = items[int(np.argmin(sims))][0]
    print(f"{v}\t{len(items)}\t{sims.mean():.3f}\t{sims.min():.3f} ({worst})\t{zh.mean() if len(zh) else float('nan'):.3f}\t{en.mean() if len(en) else float('nan'):.3f}\t{cross:.3f}\t{to_ref:.3f}")
names = sorted(cent)
if len(names) > 1:
    print("\nbetween voices (centroid cosine)\n\t" + "\t".join(names))
    for a in names:
        print(a + "\t" + "\t".join(f"{float(cent[a] @ cent[b]):.2f}" for b in names))
json.dump({v: c.tolist() for v, c in cent.items()}, open(f"{runs[0]}/centroids.{which}.json", "w"))
