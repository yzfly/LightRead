# 离线语音的音色

`local_llm/mod.rs` 的 `VOICES` 列出全部音色，次序与 `qwen3-tts-0.6b-speakers.f32`（每个音色 1024 个小端 f32）的行一致。

- 官方预置音色（serena、vivian、ono_anna、sohee、uncle_fu、dylan、eric、ryan、aiden）：向量取自
  [Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice)（Apache-2.0）
  的说话人向量；同名 `.wav` 是用该模型读的一段话，给电脑上的 1.7B 用。
- 社区音色（`<语言>_female.wav` / `<语言>_male.wav`，10 种语言）：来自
  [ExNihilus/qwen3-tts-reference-voices](https://huggingface.co/ExNihilus/qwen3-tts-reference-voices)，
  用官方 Qwen3-TTS-12Hz-1.7B-VoiceDesign 生成，作者以 CC0 1.0 放进公有领域（可商用、不要求署名）；
  向量由 0.6B Base 的说话人编码器从这些录音编出。
- 早先的内置音色（`female.wav` / `male.wav`，界面上的「女声」「男声」）：2.13 及以前的离线语音用它们克隆音色，
  是用已去掉的 Kokoro（Kokoro-82M v1.1-zh，Apache-2.0）的 zf_001 / zm_010 合成的一段话；
  向量同样由 0.6B Base 的说话人编码器编出。

默认音色是普通话女声（`zh_female`）与普通话男声（`zh_male`），在表里排各自性别的第一个。
