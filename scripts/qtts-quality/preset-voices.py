#!/usr/bin/env python3
"""Reference clips of the official Qwen3-TTS preset speakers (CustomVoice checkpoints, Apache-2.0), read by the official
model itself. The Base model the app ships then clones them.

usage: preset-voices.py <CustomVoice model dir> <out dir> [speaker ...]     (CPU, float32)
Writes <out>/<speaker>-t<take>.wav (24 kHz mono 16-bit) and <out>/<speaker>.json.
With EVAL=<evalset.json> and EVAL_IDS="id id ..." it instead reads those evaluation items with each speaker natively,
as <out>/<id>__<speaker>.wav: the yardstick for how much of a preset survives cloning.
"""
import json, os, sys, time
import numpy as np
import soundfile as sf
import torch
from qwen_tts import Qwen3TTSModel

ZH_TEXT = "春天来了，河边的柳树抽出了新芽。清晨的阳光照在水面上，微风吹过，带来一阵淡淡的花香，远处传来几声清脆的鸟鸣。"
EN_TEXT = "The morning sun rose slowly over the quiet valley, and a gentle breeze carried the scent of fresh flowers across the river."
# speaker -> language of its reference clip (the speaker's native language, per the official table)
NATIVE = {"vivian": "Chinese", "serena": "Chinese", "uncle_fu": "Chinese", "dylan": "Chinese", "eric": "Chinese",
          "ryan": "English", "aiden": "English", "ono_anna": "Chinese", "sohee": "Chinese"}
TAKES = int(os.environ.get("TAKES", "1"))  # seeds per voice

model_dir, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
torch.set_num_threads(int(os.environ.get("THREADS", "8")))
model = Qwen3TTSModel.from_pretrained(model_dir, device_map="cpu", dtype=torch.float32)
speakers = [s.lower() for s in (sys.argv[3:] or model.get_supported_speakers())]
print("speakers:", list(model.get_supported_speakers()), flush=True)
deadline = time.time() + int(os.environ.get("BUDGET_S", "100000"))
left = 0

if os.environ.get("EVAL"):
    items = {it["id"]: it for it in json.load(open(os.environ["EVAL"]))}
    for spk in speakers:
        for iid in os.environ["EVAL_IDS"].split():
            it = items[iid]
            path = f"{out}/{iid}__{spk}.wav"
            if os.path.exists(path): continue
            if time.time() > deadline:
                left += 1; continue
            torch.manual_seed(7)
            t0 = time.time()
            wavs, sr = model.generate_custom_voice(text=it.get("norm") or it["text"], language="Chinese" if it["lang"] == "zh" else "English", speaker=spk)
            sf.write(path + ".tmp.wav", np.asarray(wavs[0], dtype=np.float32), sr, subtype="PCM_16"); os.rename(path + ".tmp.wav", path)
            print(f"{iid} {spk}: {len(wavs[0]) / sr:.1f} s in {time.time() - t0:.0f} s", flush=True)
    print("LEFT", left); sys.exit(0)

for spk in speakers:
    language = NATIVE.get(spk, "Chinese")
    text = EN_TEXT if language == "English" else ZH_TEXT
    json.dump({"id": spk, "language": language, "text": text, "model": os.path.basename(model_dir.rstrip("/")), "seeds": list(range(1, TAKES + 1))},
              open(f"{out}/{spk}.json", "w"), ensure_ascii=False, indent=1)
    for take in range(1, TAKES + 1):
        path = f"{out}/{spk}-t{take}.wav"
        if os.path.exists(path): continue
        if time.time() > deadline:
            left += 1; continue
        torch.manual_seed(take)
        t0 = time.time()
        wavs, sr = model.generate_custom_voice(text=text, language=language, speaker=spk)
        x = np.asarray(wavs[0], dtype=np.float32)
        sf.write(path + ".tmp.wav", x, sr, subtype="PCM_16"); os.rename(path + ".tmp.wav", path)
        print(f"{spk} take {take}: {len(x) / sr:.1f} s audio in {time.time() - t0:.0f} s", flush=True)
print("LEFT", left)
