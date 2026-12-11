#!/usr/bin/env python3
"""per-voice table of a measured run: per-voice.py <run dir>... (rows = run:voice)"""
import json, sys, collections
import numpy as np
def best(r):
    ks = ("py_sv", "py_pf") if r["lang"] == "zh" else ("w_wh", "w_sv")
    return 100 * min(r[k]["rate"] for k in ks if k in r)
print("run:voice\tn\tzh err %\tzh worst item\ten err %\ten worst\tcaps\tLUFS mean/sd\tzh rate\ten rate\tspeed\tsilences>0.8s")
for run in sys.argv[1:]:
    rows = [json.loads(l) for l in open(f"{run}/metrics.jsonl")]
    by = collections.defaultdict(list)
    for r in rows: by[r["voice"]].append(r)
    for v, rs in by.items():
        zh = [best(r) for r in rs if r["lang"] == "zh"]; en = [best(r) for r in rs if r["lang"] == "en"]
        m = lambda a: f"{np.mean(a):.2f}" if a else "-"
        mx = lambda a: f"{np.max(a):.1f}" if a else "-"
        lufs = [r["lufs"] for r in rs if r.get("lufs") is not None]
        zr = [r["rate"] for r in rs if r["lang"] == "zh" and r.get("rate")]; er = [r["rate"] for r in rs if r["lang"] == "en" and r.get("rate")]
        sp = sum(r["dur"] for r in rs) / max(1e-9, sum(r["wall_ms"] for r in rs) / 1000)
        print("\t".join([f"{run.split('/')[-1]}:{v}", str(len(rs)), m(zh), mx(zh), m(en), mx(en), str(sum(r.get("caps", 0) for r in rs)),
                         f"{np.mean(lufs):.1f}/{np.std(lufs):.2f}", m(zr), m(er), f"{sp:.2f}", str(sum(r.get("long_silence", 0) for r in rs))]))
