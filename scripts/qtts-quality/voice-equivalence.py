#!/usr/bin/env python3
"""Is a preset speaker the same voice through three routes?
  native: the official CustomVoice model reads the text itself (preset-voices.py, EVAL mode)
  row:    the Base model the app ships, given the speaker's raw vector (qtts_set_speaker_embedding)
  clone:  the Base model cloning a clip the official model read (qtts_set_speaker)

usage: voice-equivalence.py <native run> <row run> <clone run> [--model eres2net|wespeaker]
Files are <id>__<speaker>.wav in each run. Only ids present in the native run are compared.
Per speaker, over the shared items:
  sim   cosine of speaker embeddings (item against the native centroid of the same speaker), and the same against the
        nearest other speaker of the same gender: a voice is "the same" when the first clearly beats the second
  ltas  RMS difference in dB between long-term average spectra (40 mel bands, 80 Hz - 8 kHz, level removed)
  f0    median pitch in Hz
"""
import glob, os, sys, wave
import numpy as np
import parselmouth
import sherpa_onnx
from scipy.signal import resample_poly, stft

ASR_DIR = os.environ.get("QTTS_ASR", os.path.expanduser("~/tokenssh-build/runs/qtts-quality/asr"))
MODELS = {"eres2net": "3dspeaker_speech_eres2net_base_200k_sv_zh-cn_16k-common.onnx", "wespeaker": "wespeaker_en_voxceleb_resnet34_LM.onnx"}
which = sys.argv[sys.argv.index("--model") + 1] if "--model" in sys.argv else "eres2net"
runs = [a for a in sys.argv[1:] if not a.startswith("--") and a != which]
GENDER = {"serena": "f", "vivian": "f", "ono_anna": "f", "sohee": "f", "uncle_fu": "m", "dylan": "m", "eric": "m", "ryan": "m", "aiden": "m"}
ex = sherpa_onnx.SpeakerEmbeddingExtractor(sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=f"{ASR_DIR}/spk/{MODELS[which]}", num_threads=4))


def read(path):
    w = wave.open(path)
    x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    return x, w.getframerate()


def embed(x, sr):
    x16 = resample_poly(x, 16000, sr).astype(np.float32)
    s = ex.create_stream(); s.accept_waveform(16000, x16); s.input_finished()
    e = np.array(ex.compute(s), dtype=np.float32)
    return e / (np.linalg.norm(e) + 1e-9)


def mel_bank(sr, n_fft, n=40, lo=80.0, hi=8000.0):
    mel = lambda f: 2595 * np.log10(1 + f / 700.0)
    inv = lambda m: 700 * (10 ** (m / 2595.0) - 1)
    pts = inv(np.linspace(mel(lo), mel(hi), n + 2))
    freqs = np.linspace(0, sr / 2, n_fft // 2 + 1)
    bank = np.zeros((n, len(freqs)), dtype=np.float32)
    for i in range(n):
        a, b, c = pts[i], pts[i + 1], pts[i + 2]
        bank[i] = np.clip(np.minimum((freqs - a) / (b - a), (c - freqs) / (c - b)), 0, None)
    return bank


def ltas(x, sr):
    _, _, z = stft(x, fs=sr, nperseg=1024, noverlap=768)
    p = np.abs(z) ** 2
    frame = p.sum(axis=0)
    p = p[:, frame > frame.max() * 1e-3]  # speech frames only
    db = 10 * np.log10(mel_bank(sr, 1024) @ p.mean(axis=1) + 1e-12)
    return db - db.mean()


def f0(x, sr):
    f = parselmouth.Sound(x.astype(np.float64), sr).to_pitch(time_step=0.01, pitch_floor=60, pitch_ceiling=500).selected_array["frequency"]
    f = f[f > 0]
    return float(np.median(f)) if len(f) else 0.0


def load(run, ids=None):
    out = {}
    for path in sorted(glob.glob(f"{run}/*.wav")):
        iid, spk = os.path.basename(path)[:-4].split("__")[:2]
        if spk not in GENDER or (ids is not None and iid not in ids): continue
        x, sr = read(path)
        if len(x) < sr * 3: continue
        out[(iid, spk)] = {"emb": embed(x, sr), "ltas": ltas(x, sr), "f0": f0(x, sr)}
    return out


native = load(runs[0])
ids = {k[0] for k in native}
routes = {"native": native, "row": load(runs[1], ids), "clone": load(runs[2], ids)}
speakers = [s for s in GENDER if any(k[1] == s for k in native)]
centroid = {}
for s in speakers:
    c = np.mean([v["emb"] for k, v in native.items() if k[1] == s], axis=0)
    centroid[s] = c / np.linalg.norm(c)
mean_ltas = {(r, s): np.mean([v["ltas"] for k, v in d.items() if k[1] == s], axis=0) for r, d in routes.items() for s in speakers if any(k[1] == s for k in d)}

print(f"embedding model: {which}; items per speaker: {len(ids)}")
print("speaker\tsim native(self)\tsim row\tsim clone\trow vs nearest other\tclone vs nearest other\tltas row dB\tltas clone dB\tltas nearest other dB\tf0 native\tf0 row\tf0 clone")
for s in speakers:
    others = [o for o in speakers if o != s and GENDER[o] == GENDER[s]]

    def sim(route, target):
        v = [float(d["emb"] @ centroid[target]) for k, d in routes[route].items() if k[1] == s]
        return np.mean(v) if v else float("nan")

    def spec(route, target_route, target):
        if (route, s) not in mean_ltas or (target_route, target) not in mean_ltas: return float("nan")
        return float(np.sqrt(np.mean((mean_ltas[(route, s)] - mean_ltas[(target_route, target)]) ** 2)))

    def pitch(route):
        v = [d["f0"] for k, d in routes[route].items() if k[1] == s]
        return np.median(v) if v else float("nan")

    print("\t".join([s] + [f"{v:.3f}" for v in (sim("native", s), sim("row", s), sim("clone", s),
                                                max(sim("row", o) for o in others), max(sim("clone", o) for o in others))]
                    + [f"{v:.2f}" for v in (spec("row", "native", s), spec("clone", "native", s), min(spec("native", "native", o) for o in others))]
                    + [f"{pitch(r):.0f}" for r in routes]))
