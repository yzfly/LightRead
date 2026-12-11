#!/usr/bin/env python3
"""Turns raw synthesized takes into reference clips the app can ship: silence cut from both ends (50 ms kept before, 150 ms
after), level set to -20 dBFS active RMS with the peak under -1 dBFS, 10 ms fades, 24 kHz mono 16-bit.
usage: prepare-clips.py <out dir> <raw wav>[=<voice id>][:<max seconds>] ...
  With :<max seconds> the clip is cut at the last pause before that length (the pause must be >= 120 ms).
prints one line per clip: id, seconds, bytes, active RMS, peak, median pitch.
"""
import os, sys
import numpy as np
import soundfile as sf

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
SR = 24000


def frames(x, hop=240):
    n = len(x) // hop
    return np.sqrt(np.mean(x[:n * hop].reshape(n, hop) ** 2, axis=1) + 1e-12)


for arg in sys.argv[2:]:
    limit = None
    if ":" in arg:
        arg, lim = arg.rsplit(":", 1); limit = float(lim)
    src, vid = arg.split("=") if "=" in arg else (arg, os.path.basename(arg).rsplit(".", 1)[0])
    x, sr = sf.read(src, dtype="float32")
    if x.ndim > 1: x = x.mean(axis=1)
    if sr != SR:
        from scipy.signal import resample_poly
        x = resample_poly(x, SR, sr).astype(np.float32)
    rms = frames(x)
    thr = max(0.0012, rms.max() * 0.0126)
    loud = np.nonzero(rms >= thr)[0]
    a, b = loud[0], loud[-1] + 1
    if limit and (b - a) / 100 > limit:
        # last pause (>= 120 ms of quiet) that ends before the limit
        cut, run = None, 0
        for i in range(a, a + int(limit * 100)):
            run = run + 1 if rms[i] < thr else 0
            if run >= 12: cut = i - run + 1
        if cut: b = cut
        else: b = a + int(limit * 100)
    s, e = max(0, a * 240 - SR * 50 // 1000), min(len(x), b * 240 + SR * 150 // 1000)
    y = x[s:e].copy()
    r = frames(y); act = r[r >= r.max() * 0.1]
    level = float(np.sqrt(np.mean(act ** 2)))
    g = 0.1 / level
    peak = float(np.max(np.abs(y)))
    if peak * g > 0.89: g = 0.89 / peak
    y *= g
    f = SR // 100
    ramp = np.linspace(0, 1, f, dtype=np.float32)
    y[:f] *= ramp; y[-f:] *= ramp[::-1]
    path = f"{out}/{vid}.wav"
    sf.write(path, y, SR, subtype="PCM_16")
    try:
        import parselmouth
        p = parselmouth.Sound(y.astype(np.float64), SR).to_pitch(time_step=0.01, pitch_floor=60, pitch_ceiling=500).selected_array["frequency"]
        f0 = float(np.median(p[p > 0]))
    except Exception:
        f0 = float("nan")
    print(f"{vid}\t{len(y) / SR:.2f} s\t{os.path.getsize(path)} bytes\t{20 * np.log10(level * g):.1f} dBFS\tpeak {20 * np.log10(peak * g):.1f}\tF0 {f0:.0f} Hz")
