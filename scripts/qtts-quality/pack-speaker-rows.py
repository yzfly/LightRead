#!/usr/bin/env python3
"""Packs the official Qwen3-TTS preset speakers into the table the app compiles in.

usage: pack-speaker-rows.py <spk_rows_0.6b.safetensors> <out .f32>
  input: one float32 [1024] tensor per speaker = talker.model.codec_embedding.weight[spk_id] of
         Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice (Apache-2.0); spk_id from that model's config.json (talker_config.spk_id).
  output: the rows in ORDER, little-endian float32, back to back (9 x 1024 x 4 = 36864 bytes). The order is the one
          SPEAKERS in src-tauri/src/local_llm/mod.rs uses. No dependency beyond the standard library.
"""
import hashlib, json, struct, sys

ORDER = ["serena", "vivian", "ono_anna", "sohee", "uncle_fu", "dylan", "eric", "ryan", "aiden"]
DIM = 1024

blob = open(sys.argv[1], "rb").read()
n = struct.unpack("<Q", blob[:8])[0]
header, data = json.loads(blob[8:8 + n]), blob[8 + n:]
tensors = {k.lower(): v for k, v in header.items() if k != "__metadata__"}
out = b""
for name in ORDER:
    t = tensors[name]
    assert t["dtype"] == "F32" and t["shape"] == [DIM], (name, t)
    start, end = t["data_offsets"]
    out += data[start:end]
assert len(out) == len(ORDER) * DIM * 4
open(sys.argv[2], "wb").write(out)
print(len(out), "bytes", hashlib.sha256(out).hexdigest())
