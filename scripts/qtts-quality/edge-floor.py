#!/usr/bin/env python3
"""The recognizers' own error floor: the evaluation set read by a production online voice (Edge), measured the same way.
Used only as a yardstick for the numbers; never as reference material for a voice.
usage: edge-floor.py <evalset.json> <out dir>      then: measure.py <evalset.json> <out dir>
"""
import asyncio, json, os, subprocess, sys
import edge_tts

items = json.load(open(sys.argv[1]))
out = sys.argv[2]
os.makedirs(out, exist_ok=True)
VOICE = {"zh": "zh-CN-XiaoxiaoNeural", "en": "en-US-AriaNeural"}


async def one(it):
    wav = f"{out}/{it['id']}__edge.wav"
    if os.path.exists(wav): return
    mp3 = wav[:-4] + ".mp3"
    for attempt in range(4):
        try:
            await edge_tts.Communicate(it["text"], VOICE[it["lang"]]).save(mp3)
            break
        except Exception as e:
            print(it["id"], "retry", e, file=sys.stderr)
            await asyncio.sleep(2)
    else:
        return
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", mp3, "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le", wav], check=True)
    os.remove(mp3)


async def main():
    for it in items:
        await one(it)

asyncio.run(main())
print("done", len([f for f in os.listdir(out) if f.endswith(".wav")]))
