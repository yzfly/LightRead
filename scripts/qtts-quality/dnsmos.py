#!/usr/bin/env python3
"""Signal quality without a reference: DNSMOS P.835 (Microsoft DNS Challenge model sig_bak_ovr.onnx; SIG = speech quality,
BAK = background, OVRL = overall, each on the 1-5 MOS scale). It was trained on noisy / enhanced human speech, so it reads
vocoder roughness and noise, not naturalness of prosody. Used to compare voices and sampling settings, and against the
Edge voice as the yardstick.
usage: dnsmos.py <run dir>... [--min-s 3]    prints mean SIG / BAK / OVRL per voice per run; caches per wav (<wav>.dnsmos.json)
"""
import glob, json, os, sys, wave
import numpy as np
import onnxruntime as ort
from scipy.signal import resample_poly

ASR_DIR = os.environ.get("QTTS_ASR", os.path.expanduser("~/tokenssh-build/runs/qtts-quality/asr"))
sess = ort.InferenceSession(f"{ASR_DIR}/dnsmos/sig_bak_ovr.onnx", providers=["CPUExecutionProvider"])
LEN = int(9.01 * 16000)
P_SIG = np.poly1d([-0.08397278, 1.22083953, 0.0052439])
P_BAK = np.poly1d([-0.13166888, 1.60915514, -0.39604546])
P_OVR = np.poly1d([-0.06766283, 1.11546468, 0.04602535])


def score(path):
    cache = path + ".dnsmos.json"
    if os.path.exists(cache) and os.path.getmtime(cache) >= os.path.getmtime(path): return json.load(open(cache))
    w = wave.open(path)
    x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    x = resample_poly(x, 16000, w.getframerate()).astype(np.float32)
    dur = len(x) / 16000
    while len(x) < LEN: x = np.concatenate([x, x])
    hops = max(1, int(np.floor(len(x) / 16000) - 9.01 + 1))
    out = []
    for i in range(hops):
        seg = x[i * 16000: i * 16000 + LEN]
        if len(seg) < LEN: continue
        sig, bak, ovr = sess.run(None, {"input_1": seg[np.newaxis, :]})[0][0]
        out.append((P_SIG(sig), P_BAK(bak), P_OVR(ovr)))
    m = np.mean(out, axis=0)
    r = {"sig": float(m[0]), "bak": float(m[1]), "ovr": float(m[2]), "dur": dur}
    json.dump(r, open(cache, "w"))
    return r


min_s = float(sys.argv[sys.argv.index("--min-s") + 1]) if "--min-s" in sys.argv else 3.0
runs = [a for a in sys.argv[1:] if not a.startswith("--") and a != str(min_s) and not a.replace(".", "").isdigit()]
print("run\tvoice\titems\tSIG\tBAK\tOVRL\tOVRL sd\tOVRL min")
for run in runs:
    by = {}
    for path in sorted(glob.glob(f"{run}/*.wav")):
        parts = os.path.basename(path)[:-4].split("__")
        r = score(path)
        if r["dur"] < min_s: continue
        by.setdefault(parts[1] if len(parts) > 1 else os.path.basename(path)[:-4], []).append(r)
    for v, rs in sorted(by.items()):
        o = [r["ovr"] for r in rs]
        print(f"{os.path.basename(run.rstrip('/'))}\t{v}\t{len(rs)}\t{np.mean([r['sig'] for r in rs]):.2f}\t{np.mean([r['bak'] for r in rs]):.2f}\t{np.mean(o):.2f}\t{np.std(o):.2f}\t{min(o):.2f}")
