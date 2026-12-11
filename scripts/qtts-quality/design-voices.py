#!/usr/bin/env python3
"""Makes the reference clips of the local voices with Qwen3-TTS 1.7B VoiceDesign (Apache-2.0): each voice is a written
description, so no recording of any person is cloned and no commercial service's output is used.

usage: design-voices.py <VoiceDesign model dir> <out dir> [voice id ...]      (CPU, float32; about a minute per clip on 8 cores)
  needs: pip install qwen-tts (and torch); model: Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign
Writes <out>/<id>-t<take>.wav (24 kHz mono 16-bit, the raw take) and <out>/<id>.json (description, text, seed).
pick-voices.py then trims, levels and selects.
"""
import json, os, sys, time
import numpy as np
import soundfile as sf
import torch
from qwen_tts import Qwen3TTSModel

# what each clip says: plain declarative prose, no dialogue or exclamation, every tone and most initials and finals
ZH_TEXT = "春天来了，河边的柳树抽出了新芽。清晨的阳光照在水面上，微风吹过，带来一阵淡淡的花香，远处传来几声清脆的鸟鸣。"
EN_TEXT = "The morning sun rose slowly over the quiet valley, and a gentle breeze carried the scent of fresh flowers across the river."

# id -> (gender, language of the clip, description). The descriptions say timbre, age, pace and reading style; none names a person.
VOICES = {
    "f-warm":    ("female", "Chinese", "温暖亲切的成年女声，三十岁左右，音色柔和圆润，语速平稳适中，像在安静地给人读一本小说，吐字清晰，情绪平和。"),
    "f-calm":    ("female", "Chinese", "成熟知性的女中音，四十岁左右，音调偏低，沉稳从容，语速适中，朗读散文的语气，吐字清晰，没有夸张的起伏。"),
    "f-bright":  ("female", "Chinese", "年轻明亮的女声，二十多岁，音色清脆干净，语调轻快自然但不夸张，语速适中，吐字清楚，像在朗读轻松的故事。"),
    "f-news":    ("female", "Chinese", "端庄大方的女播音员声音，标准普通话，字正腔圆，节奏均匀，语气客观中性，语速适中。"),
    "f-soft":    ("female", "Chinese", "轻柔舒缓的女声，气息柔和，音量不大，语速偏慢，像睡前在枕边轻声读书，平静安宁。"),
    "f-elder":   ("female", "Chinese", "年长慈祥的女声，六十岁左右，音色温厚略带沙哑，语速从容，像奶奶在讲从前的故事，亲切平和。"),
    "f-story":   ("female", "Chinese", "富有表现力的女性讲书人，三十多岁，音色饱满明朗，抑扬顿挫自然，语速适中，叙事感强但不夸张。"),
    "f-en":      ("female", "English", "A warm, clear adult female narrator with a neutral accent, calm and steady pace, reading a novel aloud with gentle, even intonation."),
    "m-warm":    ("male", "Chinese", "温暖沉稳的成年男声，三十多岁，音色醇厚，语速平稳适中，像在安静地给人读一本小说，吐字清晰，情绪平和。"),
    "m-deep":    ("male", "Chinese", "低沉浑厚的男低音，四十多岁，嗓音富有磁性，语速从容不迫，朗读纪实文学的语气，吐字清晰。"),
    "m-bright":  ("male", "Chinese", "年轻清朗的男声，二十多岁，音色干净明亮，语调自然轻松，语速适中，吐字清楚。"),
    "m-news":    ("male", "Chinese", "标准的男播音员声音，标准普通话，字正腔圆，庄重大方，节奏均匀，语气客观中性。"),
    "m-soft":    ("male", "Chinese", "温柔低缓的男声，气息轻柔，音量不大，语速偏慢，像睡前轻声读书，平静安宁。"),
    "m-elder":   ("male", "Chinese", "年长的男性说书人，六十岁左右，音色苍劲温厚，语速从容，娓娓道来，抑扬顿挫自然但不夸张。"),
    "m-story":   ("male", "Chinese", "富有表现力的男性讲书人，三十多岁，音色饱满有力，中气足，叙事感强，语速适中，不夸张。"),
    "m-en":      ("male", "English", "A warm, clear adult male narrator with a neutral accent, calm and steady pace, reading a novel aloud with gentle, even intonation."),
}
TAKES = int(os.environ.get("TAKES", "1"))  # seeds per voice

model_dir, out = sys.argv[1], sys.argv[2]
want = sys.argv[3:] or list(VOICES)
os.makedirs(out, exist_ok=True)
torch.set_num_threads(int(os.environ.get("THREADS", "8")))
model = Qwen3TTSModel.from_pretrained(model_dir, device_map="cpu", dtype=torch.float32)
deadline = time.time() + int(os.environ.get("BUDGET_S", "100000"))
left = 0
for vid in want:
    gender, language, instruct = VOICES[vid]
    text = EN_TEXT if language == "English" else ZH_TEXT
    json.dump({"id": vid, "gender": gender, "language": language, "instruct": instruct, "text": text, "model": "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign",
               "seeds": list(range(1, TAKES + 1))}, open(f"{out}/{vid}.json", "w"), ensure_ascii=False, indent=1)
    for take in range(1, TAKES + 1):
        path = f"{out}/{vid}-t{take}.wav"
        if os.path.exists(path): continue
        if time.time() > deadline:
            left += 1; continue
        torch.manual_seed(take)
        t0 = time.time()
        wavs, sr = model.generate_voice_design(text=text, language=language, instruct=instruct)
        x = np.asarray(wavs[0], dtype=np.float32)
        sf.write(path + ".tmp.wav", x, sr, subtype="PCM_16")
        os.rename(path + ".tmp.wav", path)
        print(f"{vid} take {take}: {len(x) / sr:.1f} s audio at {sr} Hz in {time.time() - t0:.0f} s", flush=True)
print("LEFT", left)
