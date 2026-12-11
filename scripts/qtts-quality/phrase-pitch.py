#!/usr/bin/env python3
"""Yardstick for pitch / level drift: cut each wav at its pauses (>= 150 ms) into phrases of >= 1.5 s and report, per item,
the range of the phrases" median pitch (semitones) and level (dB). usage: phrase-pitch.py <run dir> [suffix filter]"""
import glob, sys, wave, numpy as np, parselmouth
def f0(x):
    p=parselmouth.Sound(x.astype(np.float64),24000).to_pitch(time_step=0.01,pitch_floor=60,pitch_ceiling=500).selected_array["frequency"]; p=p[p>0]
    return float(np.median(p)) if len(p)>=5 else None
res={}
for path in sorted(glob.glob(sys.argv[1]+"/*.wav")):
    name=path.split("/")[-1][:-4]; voice=name.split("__")[1]
    if "prose" not in name and "pride" not in name and "xiyou" not in name and "honglou" not in name: continue
    w=wave.open(path); x=np.frombuffer(w.readframes(w.getnframes()),dtype=np.int16).astype(np.float32)/32768
    n=len(x)//240; rms=np.sqrt(np.mean(x[:n*240].reshape(n,240)**2,axis=1)+1e-12); thr=max(0.0012,rms.max()*0.0126)
    segs=[]; start=None; quiet=0
    for i,v in enumerate(rms):
        if v>=thr:
            if start is None: start=i
            quiet=0
        elif start is not None:
            quiet+=1
            if quiet>=15: segs.append((start,i-quiet+1)); start=None
    if start is not None: segs.append((start,n))
    # merge phrases up to >= 1.5 s
    merged=[]; cur=None
    for a,b in segs:
        cur=(a,b) if cur is None else (cur[0],b)
        if cur[1]-cur[0]>=150: merged.append(cur); cur=None
    fs=[]; ls=[]
    for a,b in merged:
        seg=x[a*240:b*240]; f=f0(seg); r=rms[a:b]; act=r[r>=r.max()*0.1]
        if f: fs.append(f); ls.append(20*np.log10(np.sqrt(np.mean(act**2))))
    if len(fs)>=4: res.setdefault(voice,[]).append((12*np.log2(max(fs)/min(fs)), max(ls)-min(ls), float(np.std(12*np.log2(np.array(fs)/np.median(fs)))), float(np.std(ls))))
for v,r in res.items():
    r=np.array(r); print(f"{v}: items {len(r)}  phrase pitch range st median {np.median(r[:,0]):.1f} p90 {np.percentile(r[:,0],90):.1f} | sd st median {np.median(r[:,2]):.2f} | level range dB median {np.median(r[:,1]):.1f} p90 {np.percentile(r[:,1],90):.1f} | sd dB median {np.median(r[:,3]):.2f}")
