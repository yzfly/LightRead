# 本机模型（离线翻译、本机对话、本机语音）

轻阅用 llama.cpp 在设备上跑小模型：划词翻译（混元 Hy-MT2）、阅读助手的本机对话（通义千问 Qwen3.5，按设备分三档）和听书的本机语音（Qwen3-TTS：有显卡加速的 Mac 用 1.7B；Android、Windows x64 笔记本和其余 Apple 芯片 Mac 用 0.6B 与专门的引擎库 libqtts，实验性）。模型不随安装包分发，由用户在应用里下载。
本机语音（产品名 QwenTTS）是唯一的离线朗读，界面上就是听书面板的「离线」选项；原来的 Kokoro 离线语音（sherpa-onnx）已于 2026-12-11 从所有平台去掉，见下文「去掉 Kokoro 之后」。带不动本机语音的设备（目前是 Linux 桌面、Intel Mac、Windows ARM64、配置不够的手机和 iOS）没有离线语音，在线、系统和 API 语音照旧。
参考了 `pocketpal-ai-zh`（设备分档、内存估算、闪退降级、下载来源顺序）和 `pocketwisdom-desktop`（Qwen3-TTS 的调用方式）。

## 现状（2026-11-12）

| 平台 | 引擎 | 计算 | 验证到哪一步 |
|---|---|---|---|
| macOS（Apple 芯片） | 有 | 显卡（Metal），失败退回处理器 | MacAir（M5，16 GB）上翻译与语音都用真实模型跑通 |
| Windows | 有（只有翻译） | 处理器；`local-llm-vulkan` 特性可开显卡 | CI（windows-latest，4 核）上构建、出安装包，并用真实模型跑通翻译（约 30 token/s）；语音实测只有播放速度的 0.4 倍，所以不提供。**没有在装好的应用里试过** |
| macOS（Intel） | 有（只有翻译） | 处理器 | CI 上交叉编译并打包通过；**没有实机** |
| Android（arm64） | 有（翻译、对话） | 处理器（只用大核） | K30（骁龙 865、12 GB，Android 12）真机：应用内下载并校验模型，在《理想国》里选段翻译走本机，约 11–13 token/秒，应用占用约 1.9 GB，未闪退。2026-11-14：设置页选「本机模型」→ 下载 Qwen3.5 2B → 在《理想国》的 AI 助手里提问得到回答，约 9 token/秒 |
| Linux 桌面 | 无 | — | 还没启用，见下文「Linux 桌面还没启用」 |
| iOS、网页版 | 无 | — | — |

没有引擎的平台界面上不出现入口，翻译和朗读照旧走在线通道。

## 模型

| 用途 | 模型 | 大小 | 许可 | 实测 |
|---|---|---|---|---|
| 翻译 | 腾讯混元 Hy-MT2 1.8B，Q4_K_M | 1.13 GB | Apache-2.0 | M5 显卡约 95 token/s、内存 1.5 GB；仅处理器约 61 token/s、2.4 GB；t9（8 核 x86，4 线程）约 28 token/s |
| 整本翻译 | 腾讯混元 Hy-MT3 1.8B，Q4_K_M | 1.35 GB | Apache-2.0 | 见下文「整本翻译」 |
| 翻译（轻量，实验，只给手机） | 同一模型的 1.25bit 版（AngelSlim Sherry 量化，STQ1_0） | 0.44 GB | Apache-2.0 | 见下文「轻量翻译模型」 |
| 语音 | 通义 Qwen3-TTS 12Hz 1.7B Base：主干 Q4_K_M + 声码器 Q8_0 | 1.04 + 0.45 GB | Apache-2.0 | M5 显卡：合成速度约为播放速度的 2 倍，首次加载不到 1 秒，内存峰值 3.2 GB（与翻译模型同时在内存里 3.3 GB） |

- 支持界面里的全部 9 种目标语言。简繁互转仍用 OpenCC（`zhConvert.ts`），不经模型。
- 选它的原因：专做翻译的小模型里质量最好的一档，GGUF 官方提供。更小的 1.25-bit 版本作为手机上的轻量档另外提供（见下文）；2-bit 版不提供。
- 下载来源：中文界面先 ModelScope，再 hf-mirror，最后 Hugging Face；其他语言反过来。Hugging Face 固定到提交 `a0c709d`，所有来源按同一个 SHA-256 校验，支持断点续传。
- 提示词按模型卡片的两种写法（`translateCore.ts` 的 `localTranslatePrompt`），采样参数 temperature 0.2、top_p 0.6、top_k 20、repeat_penalty 1.05。
- 一个自然段一次请求，超过 600 字的段落在句末再拆（`splitForLocalTranslate`）：小模型逐段翻更稳，也保证装得进 4096 的上下文。

### 整本翻译（Hy-MT3，2026-12-10 起）

阅读页「排版」里的正文翻译（关 / 双语对照 / 仅译文）和「整本翻译」用 `hy-mt3-1.8b-q4`。装了它划词翻译也用它（同一套提示词与采样），一个模型就够；新装只提供 Hy-MT3（带不动它的 4 GB 手机仍提供 Hy-MT2 轻量档），已经装了 Hy-MT2 的照旧可用（`translateCore.ts` 的 `pickTranslateModel`）。

- **为什么换模型**：要保留段内格式（粗体、斜体、链接、注释号、图片、诗行换行），原文里的这些元素写成占位符 `<n>…</n>` / `{n}` 一起送给模型（协议见 `bookTranslateCore.ts`）。在 73 段带格式的公有领域正文上实测，Hy-MT3 首次就把占位符保全的占 92%，带提醒重试一次后 96%；Hy-MT2 只有 27% / 41%。只装了 Hy-MT2 时整本翻译照样能用，但只送纯文字、译文不带格式，面板里会说明。
- **文件**：Hugging Face `tencent/Hy-MT3-1.8B-GGUF` 提交 `0296962`（ModelScope `Tencent-Hunyuan/Hy-MT3-1.8B-GGUF` 同一文件），1,348,432,160 字节，SHA-256 `bae6e591…a942`。架构（hunyuan-dense）和对话模板与 Hy-MT2 逐字节相同，提示词照旧由 `prompt.rs` 拼。
- **上下文与采样**：模型支持 8192，登记为 4096（一次只送一段，≤600 字），省一半缓存内存。采样沿用 Hy-MT2 的 temperature 0.2、top_p 0.6、top_k 20、repeat_penalty 1.05：占位符的实测就是在这个温度下做的；模型卡片推荐 0.7，没测过，没用。
- **设备评估**：与 Hy-MT2 相同（`Requirements::text`），电脑与手机都提供。
- **校验与退化**：译文的占位符要与原文一一对应；不全时带一行提醒再试一次，还不全就去掉成对的格式，只保留图片、注释号等（补在段末）。抄了提示词或空输出的不收，这一段记为没译出来，下次打开再试。
- **存储**：译文按「书籍文件的 SHA-256 + 目标语言」分包，一段一行（原生 `translations.rs` 的 `translations.db`，网页单独的 IndexedDB）。重新导入、换书库文件夹后译文还在；它是可重建的缓存，不进备份，不同步。
- **整本翻译**：按离阅读位置由近到远翻完整本，可暂停、继续、停止；进度只从译文库推出来，关掉阅读页再打开会接着翻。显示方式、目标语言与整本状态按书记在本机（`bookTranslateCore.ts` 的 `BookRecord`，2026-12-12 起；以前显示方式是全局设置）。只在阅读页开着时翻；Android 上整本在翻时阅读页向前台服务上报 `caching`，锁屏后接着翻。系统给得出电池状态时（Chromium 系的 WebView），电量低于 20% 且没充电会暂停，也可以设成只在充电时翻；给不出时（macOS、Linux）面板上说明不会因电量暂停。
- **换模型后重翻**：Hy-MT2 留下的退化译文（原文有格式、译文丢了）在换上 Hy-MT3 后算没译完，跟读和整本都会重翻；Hy-MT3 自己也只能退化的段落不反复重翻（`translationDone`）。
- **整本翻译实测**（2026-12-10，t9 8 核 x86，6 线程，上游 llama.cpp `a691b23` 的 llama-server，走应用自己的切段 / 提示词 / 校验代码；同机还有别的任务，1 分钟负载中位 16.7）：Standard Ebooks《傲慢与偏见》第 52 章，61 段，其中 15 段带格式。带格式的 10 段首次就保全占位符（67%），带提醒重试的 5 段一段也没救回（重试时模型把提醒也译进了译文，2 次被当成抄提示词拒收），最后 5 段退化为纯文字；不带格式的 46 段全部收下，没有空输出。生成中位 5.1 token/s（0.4–6.5），整章约 18 分钟。这台机器负载高，速度只说明量级，不代表用户设备。

### 轻量翻译模型（Hy-MT2 1.25bit，2026-11-17 起，实验）

腾讯发布的 `tencent/Hy-MT2-1.8B-1.25Bit-GGUF`（0.44 GB）用 AngelSlim 的 Sherry 三值量化（每 4 个权重恰有一个为 0，约 1.31 bit/权重），llama.cpp 里的类型叫 STQ1_0。它让 4 GB 内存的手机也能离线翻译（标准档要 6 GB）。

- **llama.cpp 正式版还不支持**：STQ1_0 在 ggml-org/llama.cpp PR #22836，截至 2026-11-17 仍未合并。轻阅给绑定的 llama.cpp 打了这个 PR 的补丁：`src-tauri/vendor/llama-cpp-sys-2` 是 crates.io 上的 `llama-cpp-sys-2 0.1.161` 原样加补丁 `src-tauri/vendor/patches/llama-cpp-stq1_0.patch`（只取 crate 里有的 `ggml/`、`include/`、`src/`，+367 行），由 `node scripts/vendor-llama-cpp-sys.mjs` 生成，`src-tauri/Cargo.toml` 的 `[patch.crates-io]` 指向它。**升级 `llama-cpp-2` 时**：改脚本里的版本与摘要重跑，补丁打不上就按 PR 最新版重做；PR 合并后删掉这份副本和 `[patch]`。
- **类型编号**：同一种格式在 PR 的不同阶段用过 40、42、43。官方文件记的是 42，而正式版 llama.cpp 里 42 是 Q2_0（我们这版也是）；PR 现在用 43，补丁也用 43。下载校验 SHA-256 后，`local_llm/gguf.rs` 只改文件头里 224 个张量的类型字段（42 → 43，权重数据不动），加载前再确认一次（幂等，兜住改到一半被关的情况）。改写结果与 t9 上用 Python 独立改写、实测能正确翻译的文件逐字节一致。
- **选哪个文件**：AngelSlim 仓库里的 `Hy-MT2-1.8B-1.25bit-v2.gguf`（类型记成 40）用这份补丁算出来是乱码，不要换成它；tencent 官方那份（Hugging Face 提交 `9df5c82`，ModelScope `Tencent-Hunyuan/Hy-MT2-1.8B-1.25Bit-GGUF` 同一文件）翻译正确。
- **只给手机**：PR 只有 ARM（NEON + dotprod）的快速实现；x86 上是逐个计算的通用实现，t9（4 线程）实测约 2 token/秒，所以电脑一律不提供（`Requirements::desktop_ok = false`，电脑用标准档）。手机上 4 GB 以上、8 核以上提供。
- **界面**（`LocalModelPack.vue`，选哪一档见 `translateCore.ts` 的 `pickTranslateModel`）：已下载的优先，两档都有用标准档；都没下载时，带得动标准档就显示标准档，并在设置页多给一个「下载轻量版（实验）」按钮；带不动标准档的手机直接显示轻量档。文案写明「实验中、译文可能略逊」。
- **K30 Pro 实测（骁龙 865，2026-11-17）**：应用内从设置页下载（ModelScope，约 1 分钟）、改写类型编号、在《理想国》里划词翻译一段 175 字的对话，约 17 秒出完整译文（含加载），约 12 token/秒，应用占内存约 1.0 GB（标准档约 1.9 GB）。译文通顺，专名偶有偏差（「玻勒马霍斯」译成 Polymachus）。同一台手机上单独跑 PR 分支的 `llama-completion`：按 `armv8-a` 编译（与应用相同）输出 13.7 token/秒、读入 18 token/秒；按 `armv8.2-a+dotprod` 编译输出 25.2、读入 39 token/秒——**打开 dotprod 能快一倍**，但会影响所有模型，也要处理不支持 dotprod 的老芯片（Cortex-A53），还没做。同样 `armv8-a` 下标准档 Q4_K_M 约 14.5 token/秒，所以在这台手机上轻量档的好处是体积和内存，不是速度。
- **对话模板**：llama.cpp 内置的 hunyuan-dense 模板与 Hy-MT2 文件里的 Jinja 模板不一致（角色标记放在内容后面、结尾没有 `<｜hy_Assistant｜>`）。标准档对此不敏感；轻量档会漏译，且译完不停，一直生成到上限（界面上表现为只出一个词就卡住）。现在混元模板由 `local_llm/prompt.rs` 按 Jinja 原文拼出，两档都改用正确格式；其他模型仍用内置模板。
- **别人的实测（PR 讨论，非我们测量）**：骁龙 870 约 9–20 token/秒；另一台手机上输出比 Q4_K_M 快（27 对 22 token/秒），读入原文只有 Q4_K_M 的一半（41 对 79 token/秒）。
- **2bit 版不提供**：`tencent/Hy-MT2-1.8B-2Bit-GGUF`（0.6 GB）依赖 PR #19357，它只有 SME2 的计算程序（M4、vivo X300 这类最新芯片），一般手机上没有加速；文件也比 1.25bit 大。

### 本机对话（Qwen3.5）

「设置 → AI 助手 → AI 服务」里的「本机模型」（`settings.aiProvider = 'local'`）：问书、划词解读、翻译都由本机的通义千问 Qwen3.5 回答，不联网。只在带引擎的版本里列出。

| 档位 | 模型 | 大小 | 提供给 |
|---|---|---|---|
| 轻量 | Qwen3.5 0.8B，Q4_K_M | 0.5 GB | 4 GB 以上的手机，8 GB 以上的电脑 |
| 标准 | Qwen3.5 2B，Q4_0 | 1.1 GB | 6 GB 以上的手机，8 GB 以上的电脑 |
| 增强 | Qwen3.5 4B，Q4_0 | 2.4 GB | 8 GB 以上的手机（慢），12 GB 以上的电脑 |

- 选型、量化和分档取自 `pocketpal-ai-zh` 的中文预设与设备规则：1B 以下用 Q4_K_M，2B 以上用 Q4_0。文件用 unsloth 的转换（不带 MTP 头、不带视觉部分），Hugging Face 固定到提交，ModelScope 是同一份文件。
- **按设备推荐一档**（`device::chat_tier`，状态里的 `recommended`）：手机 8 GB 以上推荐 2B，其余 0.8B；电脑有显卡加速且 16 GB 以上推荐 4B，8 GB 以上 2B。带不动的档位显示原因，不提供下载；用过之后按实测速度提示（低于 6 token/秒建议换小一档）。
- 实测：t9（8 核 x86，4 线程）0.8B 约 43 token/秒；K30 Pro（骁龙 865，4 个大核）2B 约 9 token/秒。`pocketpal-ai-zh` 用 llama.rn 在同一台手机上测到 2B 约 16 token/秒，差距应来自编译选项（ARM 的 dotprod / i8mm 内核），还没有查。
- 思考：模板末尾接一个空的思考块（`<think>\n\n</think>`），模型直接作答。采样用 Qwen3.5 不思考模式的推荐值（temperature 0.7、top_p 0.8、top_k 20）。
- 上下文：电脑 8192，手机 4096。消息在前端裁进上下文（`localChatCore.ts` 的 `fitChatMessages`：留系统提示与当前问题，历史从近往远留）。
- 点睛的 AI 选词和 BabelDOC 不走本机模型（一个要结构化输出，一个是外部命令行工具）。
- 0.8B 的回答较粗，会有事实差错（K30 上 2B 回答「苏格拉底」时也编了生平细节）；界面文案如实写了「偶有差错」。

### 本机语音

- 1.7B 只在有显卡加速的构建上提供，目前是 Apple 芯片的 Mac，且内存 12 GB 以上、8 线程以上。仅用处理器跟不上朗读（M5 约持平，Windows 4 核 CI 机器只有 0.4 倍）。带不动 1.7B 的电脑用 0.6B，见下文「电脑上的 0.6B」。下载后还要看实测：「合成速度 ÷ 播放速度」低于 0.6 才不用它，朗读自动走在线语音（设置不变，界面说明原因）；比播放慢一些照样用，播放器边播边攒（见下文「缓冲」）。
- 1.7B 这条路（绑定的 llama.cpp 的 mtmd 接口）手机不提供。2026-11-14 在 K30 Pro（骁龙 865，4 线程）用同一套调用实测：合成速度只有播放速度的 0.14 倍（主干 2.7 帧/秒，持平要 12 帧/秒；8 秒的声音光声码器就要 19 秒）。手机走另一套引擎，见下文「手机上的本机语音」。
- 音色：Qwen3-TTS 官方的 9 个预置音色（Serena、Vivian、Ono Anna、Sohee 女声；Uncle Fu、Dylan、Eric、Ryan、Aiden 男声），来自 `Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice`（Apache-2.0）。0.6B 不经过参考录音：每个音色在官方模型里的那一行说话人向量（1024 维 f32，`src-tauri/voices/qwen3-tts-0.6b-speakers.f32`，次序同 `local_llm/mod.rs` 的 `VOICES`）经 `qtts_set_speaker_embedding` 直接交给 Base 模型；1.7B（绑定的 llama.cpp 只收录音）用同目录里官方 CustomVoice 0.6B 合成的各音色录音。Serena / Uncle Fu 的 id 是 `serena` / `uncle_fu`。
- 默认音色与早先的音色（2026-12-12 用户要求）：两种性别默认用普通话女声 / 普通话男声（`zh_female` / `zh_male`，新安装的 `qwenVoice` 默认值）；2.13 及以前的「女声」「男声」（`female` / `male`，原来那两段参考录音，向量由 0.6B Base 编出）保留在原来的 id 上，排在默认音色之后。2.14 存下的 `female` / `male` 当时指 Serena / Uncle Fu，现在读回早先的女声 / 男声。
- 社区音色（2026-12-12 加入，等用户试听定去留）：[ExNihilus/qwen3-tts-reference-voices](https://huggingface.co/ExNihilus/qwen3-tts-reference-voices)，用官方 1.7B VoiceDesign 生成的 20 段参考录音（中、英、日、韩、俄、德、法、西、意、葡各一男一女），CC0（可商用、不要求署名）。0.6B 用的向量由 0.6B Base 的说话人编码器从这些录音编出（`qtts` 的 `QTTS_SPEAKER_DUMP`，与应用用录音克隆时得到的向量相同），追加在同一张向量表里；1.7B 直接用录音。社区音色只读自己的语言（`reads`），遇到别的语言换成同性别里按目录次序第一个读得好的音色。界面每种性别先列 3 个（默认音色在最前），其余点「更多音色」展开。
- 朗读语言：拉丁字母的文字按常见虚词与特有字母分出德、法、西、意、葡（`localVoiceCore.ts` 的 `latinLang`），分不清时按英语；模型按这个语言读，并据此挑音色。
- 音色实测（2026-12-11，评测集 63 段 × 9 音色，两种语音识别取较好的一个）：直接用向量与用录音克隆相比，中文拼音错误率多数音色在 0.6–1.9%，与克隆相当；Sohee 读中文 18%（韩语口音很重），所以目录里标它只读韩文和英文，中文段落改用默认女声（`qwenVoiceFor`）；Ono Anna 读中文 2.7%，说明里写明带口音。英文各音色 0–3.4%。
- 文字整理：送去合成前经 `src/services/speechText.ts`（数字、年份、日期、百分数、单位、货币、缩写读法，去掉脚注号、分隔线、网址，中文繁转简）。同一评测集 206 段：中文拼音错误率 2.85% → 1.07%，英文词错误率 5.01% → 1.76%；中文数字 4.9% → 0%，符号 38.5% → 1.2%，英文数字 43.8% → 3.8%。
- 拼接：引擎把每块里几组句子的首尾静音裁到语音本身，按标点补停顿（逗号类 0.18 秒、句末 0.34 秒、换段 0.55 秒），各组音量拉到同一水平，块内超过 0.9 秒的停顿缩短（模型偶尔会停几秒）。句中停顿中位数 305 → 180 毫秒，波动从 80–580 收到 180–195。
- 每块与每组的长度（2026-12-12 用户要求「不宜短于 20 字、不宜长于 200 字」）：送去合成的每块至少 20 字（`listenPlan.ts` 的 `MIN_CHUNK`，所有引擎；不够时段末、章末也不断，带上后面的句子，只有全书最后一块可以更短），离线语音每块不超过 200 字（各档 `max` 都在 200 以内，单句在断句时已限制在 160 字）。引擎里每组也至少 20 个汉字或 60 个其他字符（`big_enough`），「是的。」这样的短句和相邻的句子合在一组生成。代价是三四十字的短块只能整块单组生成（K30：同一段 34 字对话 3 组 1.23 倍 → 1 组 0.77 倍；133 字的段落仍是 4 组，1.34 → 1.24 倍），所以首块放大到约 60 字。
- 分组（2026-12-12）：12 秒以内的句子整句生成，只有更长的句子才在逗号处分开；相邻的短句合在一组。原先每组按「一块时长 ÷ 8」（约 3 秒）取，几乎每句都在逗号处被切开、各自带着句末语调再拼起来，用户听着一顿一顿的（同一段 133 字：原先 9 组，现在 4 组整句，电脑上速度不变）。
- 语速：模型没有语速参数，合成后在原生层做变速不变调（WSOLA，`local_llm/stretch.rs`）。
- 朗读语言按文字种类判断（`localVoiceCore.ts` 的 `speechLang`）：中、日、韩、俄能分辨，拉丁字母一律按英语读。
- 一块约十几秒（`CHUNK_PROFILES.qwen`），上下文 2048；比命令行工具 `llama-tts` 的默认配置省一半内存。
- 正确性只做过机器检查：用 whisper 转写合成结果，与原文读音一致（中文、英文各一句）。**音质和自然度没有人听过。**

## 设备判断

目标是：带得动才提供，带不动的设备看不到下载入口；能用显卡就用，否则用处理器。

1. **下载前**（`local_llm/device.rs`，纯函数）
   - 手机：内存不足 6 GB 或少于 8 核，不提供。
   - 桌面：内存不足 8 GB、少于 4 线程、或处理器不支持 AVX2，不提供。
   - 模型占用（文件大小 × 1.125 + 上下文）超过「min(60% 内存, 内存 − 1.2 GB)」，不提供。
   - 磁盘剩余不足「模型 + 512 MB」，不提供。
   - 原因以中英文短句返回，界面原样显示。
2. **线程数**：有大小核时只用大核（Android 读各核最高频率，Apple 芯片读性能核数），否则用一半逻辑核；上限 8，至少留一个核给界面。
3. **显卡**：构建带显卡后端且加载成功就用；加载失败当场退回处理器。
4. **实测速度**：每次生成后记录 token/s（`<id>.speed`）。低于 6 token/s 算慢：有在线通道时自动让给在线；没有（未登录也没填 Key）仍用本机。
5. **闪退保护**：llama.cpp 内存不足时会直接结束进程，Rust 捕获不了。加载和推理期间留标记文件：
   - 显卡上闪退过一次 → 下次自动只用处理器；
   - 处理器上也闪退 → 停用，设置页给出「再试一次」；
   - 正常退出时正在推理不算闪退。
6. **内存释放**：模型空闲 5 分钟（手机 2 分钟）后自动卸载；内存不足 12 GB 的设备上翻译模型和语音模型不同时留在内存里。
7. **退出**：应用退出时先停下推理并释放模型。llama.cpp 的 Metal 后端在进程退出时若还有模型没释放会直接 abort（MacAir 实测），不处理的话表现为「退出时闪退」。

### 手机上的本机语音（Qwen3-TTS 0.6B + libqtts.so，2026-12-10 起，实验）

- **模型**：`qwen3-tts-0.6b-q4`，mradermacher 转换的 Qwen3-TTS 12Hz 0.6B Base，主干 Q4_K_M（361 MB）+ 声码器 mmproj Q8_0（401 MB），固定在 Hugging Face 的 `0762b31` 提交，来源顺序 hf-mirror → huggingface（ModelScope 没有这个仓库）。Apache-2.0。
- **引擎**：不走绑定的 llama.cpp，走 Android 专用的动态库 `libqtts.so`：llama.cpp `a691b23` 加入库补丁 `src-tauri/vendor/patches/qtts-llama-a691b23.patch`（手写 NEON 计算程序、C 接口 `qtts.h`），由 `scripts/build-qtts-android.mjs` 用 NDK 编译（按补丁摘要缓存在 `~/.cache/lightread/qtts-android/`），`npm run android:build` 放进 APK。Rust 侧（`local_llm/qtts.rs`）运行时 `dlopen`，不在构建时链接：包里没有这个库或加载失败时，状态里给出「这个版本没有带本机语音引擎」，应用照常启动。
- **快的原因**：代码预测器受内存带宽限制（K30 Pro 约 22–24 GB/s，每帧要读约 1.3 GB 的 8 位权重），所以一块文字由库自己按句分成最多 4 或 8 组同步生成，每次读取的权重由多组共用；声码器换成手写的半精度 + 8 位点积计算程序。库里的 ggml 按 `armv8.2-a+dotprod+fp16` 编译，线程自己绑到最快的核上。预测器权重降到 4 位会明显改变输出分布（总变差 0.25，8 位是 0.02），没有采用。
- **K30 Pro 实测**（2026-12-10，骁龙 865，4 个大核 4 线程，速度 = 音频时长 ÷ 合成耗时）：

  | 做法 | 速度 |
  |---|---|
  | 1.7B，应用绑定的 llama.cpp（本文档原来记的数） | 0.14 倍 |
  | 1.7B，新版 llama.cpp 同样的编译方式 | 0.27 倍 |
  | 1.7B，开点积与半精度指令 | 0.41 倍 |
  | 0.6B，同上（每帧 89.7 ms，声码器每 72 帧约 3.6 秒） | 0.50 倍 |
  | 0.6B + 手写预测器，单组（每帧 74 ms） | 约 0.9 倍 |
  | 同上 4 组同步（每帧 24.4 ms）+ 手写声码器（每 72 帧 1.1 秒） | 1.41 倍 |
  | `libqtts.so`，按普通 armv8-a 编译 | 1.31 倍 |
  | `libqtts.so` 最终版，命令行 | 1.72–1.75 倍 |
  | 同上连续 8 遍（机身 54 °C） | 1.74 → 1.50 倍 |

  内存峰值 2.26 GB。应用里（`local_llm_speak`，31.8 秒的一段，连续 4 次）：1.54 / 1.65 / 1.66 / 1.51 倍。听书整条链路（《理想国》，「本机 · 女声」）：前 3 分钟 234 秒音频用 169 秒（1.38 倍），凑满 4 组的长块 1.37–1.56 倍，只有 2–3 组的短块 0.87–1.18 倍；接着 4 分钟机身 52–56 °C、大核降频，7 块 1.27–1.37 倍，合计 256 秒音频用 193 秒（1.33 倍）。开始播放后每 5 秒看一次状态，83 次里没有一次停下来等语音。导出的音频用语音识别回听，文字完整、顺序正确，只有同音字差别。
- **首段出声**：应用里单独合成一句约 6.5 秒的话，冷启动（含加载模型）10.4 秒，模型已在内存时 5.8–8.2 秒。听书时首块若是一个长句就更久：实测那一章第一句约 25 秒，等了约 15 秒；「第一块一两句」的规则对它帮不上，要把长句按逗号再拆才行（句子上限在 `readAloud.ts` 的 `MAX_SENTENCE`，各引擎共用，还没动）。
- **取消**：合成 3 秒后调 `local_llm_cancel`，21 毫秒返回 `LOCAL_LLM_CANCELLED`，随后再合成正常。
- **设备要求**（`device.rs`，`Requirements::qtts`）：手机上处理器要有点积与半精度浮点指令（ARMv8.2，`qtts_cpu_supported()`）；至少 4 个大核（`mobile_min_perf_cores`，测不到大核时不拦）；内存 6 GB 以上（加载后峰值按 2.4 GB 估，K30 Pro 实测 2.26 GB；常量在 `mod.rs` 的 `QWEN3_TTS_PHONE.req.memory`）。
- **分块**（`listenPlan.ts` 的 `CHUNK_PROFILES.qwenPhone`）：按下播放后第一块约 60 字（约 13 秒；每组至少 20 字，首块 30 字时只有 1 组、0.75 倍，按 K30 实测速度第一声 8.8 秒后前几块之间各停 4.8 / 2.6 / 1.5 秒，60 字时第一声约 11.5 秒、之后只停 1.7 / 0.7 秒），之后每块放大 1.3 倍（`ramp`；1.5 倍时手机发热后前几块之间会各停 0.3–3 秒），稳定后一块约 25–40 秒、至少 4 句（`minSentences`），尽量让库凑够 4 组。速度记录只看预热后至少 15 秒且至少有 4 组的块（短块凑不满 4 组，会把够用的手机误判成跟不上），低于 0.6 倍才自动改用在线语音。
- **后台被拉起时**（2026-12-12）：安卓在后台拉起应用时只给几个小核（K30 Pro 熄屏时 `Cpus_allowed_list` 为 0-2）。设备评估按 `/sys/devices/system/cpu/present` 数核（按分到的核数算会判成「处理器只有 3 个线程」而停用离线语音）；引擎线程数不超过此刻能用的核数（4 个线程挤在 3 个小核上时 4.9 秒音频合成了 410 秒）。
- **闪退判定**（2026-12-12）：合成开始时写 `<模型>.running`、正常结束时删。处理器上的标记第一次留下时照常使用，只记一笔 `<模型>.interrupted`（合成中进程被结束也会留下标记：从最近任务划掉、系统回收、覆盖安装，提前缓存在后台一跑几十分钟时很常见；当天实测覆盖安装后离线语音被停用）；中间没有正常合成完又留下一次才算闪退、停用到用户点「再试一次」。
- **提前缓存**（2026-12-12 用户要求，设置 `offlineCacheMinutes`：预设 5 / 15 / 30 / 60 分钟，也可以自己输入 1–180 分钟，默认 5，2026-12-25 用户要求从 30 改来；手机在音色面板「离线」页，电脑在听书面板的本机语音一行直接输入分钟数）：听书时一直往后合成到设定的时长。播放点之后 150 秒以内的块留在内存（播放器的 `lookaheadSeconds`），更远的只合成进原生层的缓存文件（`local_llm/speech_cache.rs`，应用缓存目录 `speech/`，文件名是模型、音色、语言、语速与文字的 SHA-256；`local_llm_speak` 的 `keep: false` 只回时长，不经 IPC 传音频），播到 150 秒以内时再读文件，不排队等引擎。1 小时约 170 MB（24 kHz 单声道），目录超过 1 GB 时删最早用过的。同样的文字和设置再听一遍直接读文件。
- **缓存管理**（同日用户要求「缓存支持清理」）：音色面板「离线」页与电脑的本机语音一行显示「缓存占用 xx MB」和「清除缓存」（`local_llm_speech_cache`，`clear: true` 清空）；删掉离线语音模型时缓存一并删掉；存储剩不到 512 MB 时不再写缓存（`speech_cache::MIN_FREE`）。听书时面板显示「已提前准备 N 分钟」（`ListenPlayer.aheadSeconds`），播空缓冲时显示「正在缓冲 8 / 30 秒」（`ListenPlayer.rebuffering`）。
- **不听书时提前缓存**（手机，同日用户要求「后台运行缓存」）：听书面板在用离线语音、没在播放时有「开始缓存」，从开始听书会用的那一句起（`listenStartPoint`，与播放共用）只合成进缓存（`listenPlayer.ts` 的 `AheadCache`），分块与之后从同一句起播完全一致，所以播放时每块都直接读文件。缓存中向前台服务上报 `caching`（`MainActivity.kt` 的 `ListenService`：和播放一样持唤醒锁、推进网页端，通知显示进度），锁屏、切到后台照常；暂停时播放器还在往后缓存的也报 `caching`。开始听书时先停掉它，把引擎让给播放；离开阅读页时停止并提示已缓存多少。没在充电且电量低时（规则同整本翻译的 `powerPause`）暂停，充上电后从同一句接着缓存（已缓存的块直接命中）。电脑的阅读页也有「开始缓存」（不看电量）。
- **缓冲**（2026-12-12 用户要求「像看在线视频那样」，`listenPlayer.ts` 的 `PIPELINE.rebuffer`）：暂停时也接着合成；播放中途播空时不再合成好一块放一块，而是先攒够一段再放：第一次 10 秒（起播后头几块句子少、合成慢，K30 上第一版先攒 30 秒，起播 24 秒处停了 26 秒），之后每次乘 3，最多 2 分钟。K30 Pro 连续合成 8 段后大核降到 0.71 GHz，速度从 1.63 倍掉到 0.86 倍，原先的 1.15 倍门槛会把它整个改成在线语音；模拟 0.85 倍读 240 句，原先停 11 次，现在起播之外停 1–4 次。K30 实测连听 10 分钟：进程内存稳定在 3.0–3.3 GB（模型约 2.4 GB），缓存文件 10 分钟 32 MB。
- **线程和并行组数**：手机仍按大核数选线程（`device::qtts_threads`）。`device::qtts_streams` 在快速计算可用、系统报告总内存至少 7300 MiB（约 8 GB 档）、检测到至少 4 个大核且能分配至少 4 个推理线程的手机上尝试 8 组。其他设备、信息不足或 8 组初始化返回失败时用 4 组。加载后复用上下文。实际组数取决于文字，不强制凑满 8 组。内存门槛是为每组独立的缓存预留余量，尚未在各档手机上验证收益。
- **对照测试**：在 2.15.0 的 K30 Pro 上，固定同一段中文、女声、正常语速，预热后从发出合成请求到收到 WAV，4 组上限用时 21.61 秒，8 组上限三次平均 16.27 秒。保留新音色和整句分组规则后再测同一段，固定 4 组与自动选择 8 组各测一次预热后的请求，分别为 19.07 秒和 18.23 秒，生成音频分别为 35.57 秒和 35.52 秒。两次对照仅代表这一段和这台设备。复测时应同时检查实际组数、音频时长和墙钟耗时，分开记录冷启动与预热后的结果。
- **界面**：App 听书面板的「离线」选项与桌面共用 `QwenVoiceRow.vue` / `LocalModelPack.vue`；模型 id 按构建平台选（`localVoiceCore.ts` 的 `voiceModelFor`）。
- **实验性功能**（2026-12-11 用户要求）：用 0.6B 的地方界面都写明「实验性功能」——按钮提示、下载说明、朗读提示用 `localVoice.descQtts` / `offerQtts`、`tts.engineQwenTitleQtts` / `hintQwenQtts`（四个字典都有），由 `localLlm.ts` 的 `localVoiceExperimental()` 判断。电脑上 1.7B 那条路不算实验。
- **还没验证**：K30 Pro 以外的手机；8 位声码器的音质只做过信噪比（对 32 位浮点 36.7 dB，原版 ggml 是 35.9 dB）和语音识别回听，没有人耳评过。

### 电脑上的 0.6B（Windows x64 与 Apple 芯片 Mac，2026-12-10 起，实验）

- **谁能用**：Windows x64 和 Apple 芯片 Mac 的安装包带引擎库（Windows 安装目录里的 `qtts.dll`，Mac 在 `LightRead.app/Contents/Frameworks/libqtts.dylib`）。同一个模型 `qwen3-tts-0.6b-q4`，`desktop_ok` 打开，另要 8 个线程、8 GB 内存（`desktop_min_cores`；峰值约 2.2–2.5 GB）。x86 处理器还要 AVX2 + FMA + F16C（`qtts_cpu_supported()`；不满足时显示通用的「不支持 AVX2」）。Linux 桌面、Intel Mac、Windows ARM 的包没有这个库，状态里是「这个版本没有带本机语音引擎」。带得动 1.7B 的 Mac（12 GB 以上，见上文）仍用 1.7B：`localVoiceCore.ts` 的 `pickVoiceModel` 先看 1.7B 能不能用。界面上用 0.6B 的地方都标「实验性功能」，与手机相同。
- **线程**（`device::qtts_threads`，按实测定）：Apple 芯片固定 4；Intel 大小核（CPUID 的 hybrid 标志）用全部逻辑核，上限 16；其余 x86 同 `inference_threads`（一半逻辑核，4 核 8 线程的笔记本为 4）。
- **声码器工作线程**：补丁里只在 Apple 上默认打开（M5 4 线程 5.6 → 4.4 秒）；x86 默认关闭（i7-1265U 12 线程时打开会从 9.8 秒变成 23 秒）。环境变量 `QTTS_VOC_ASYNC=0/1` 可强制。
- **实测**（整段合成速度 ÷ 播放速度，4 组同步，2026-12-10）：

  | 机器 | 方式 | 线程 | 速度 |
  |---|---|---|---|
  | Surface Pro 9，i7-1265U（2 大核 + 8 小核） | 应用的加载与线程规则（`qtts.rs` + `device.rs` 原样编进测试程序）+ `build-qtts-desktop.mjs` 编出的 `qtts.dll`，32.8 秒的一段连续 3 次 | 12 | 3.25 / 3.48 / 3.45 倍 |
  | 同上，9.8 秒的一句 | 冷启动（含加载模型 1.2 秒）5.8 秒出声，模型已在内存 4.4 秒 | 12 | 2.2 倍 |
  | Win10 笔记本，i5-1035G1（4 核 8 线程，有 AVX512-VNNI） | 命令行 `qtts-cli`（同一份补丁） | 4 | 1.78 倍 |
  | MacBook Air M5（16 GB） | 应用内：按发版方式打的 `.app`（`--config` 打包配置，库在 `Contents/Frameworks`），经 `local_llm_speak` 合成 30.7 秒的一段，连续 3 次，量调用的墙钟时间 | 4 | 三轮：8.0 / 8.1 / 8.0 倍（机器凉）；5.4–5.6 倍（刚编完应用，无风扇机型降频）；6.7–7.0 倍（几分钟后） |
  | 同上，10 秒的一句 | 冷启动（含加载模型）3.1–3.7 秒拿到音频，模型已在内存 2.1–2.7 秒 | 4 | 2.7–4.7 倍 |
  | 同上 | 命令行 `qtts-cli`：发版用的固定指令集（`armv8.2-a+dotprod+fp16`）对 `GGML_NATIVE`（按 M5 编），交替跑两轮 | 4 | 7.1–7.8 倍 对 7.2–7.5 倍：看不出差别 |
  | K30 Pro（参照） | 应用内 | 4 | 1.5–1.7 倍 |

- **构建**：`node scripts/build-qtts-desktop.mjs --target <x86_64-pc-windows-msvc|aarch64-apple-darwin> --tauri-config <输出.json>`。llama.cpp 提交与补丁和手机相同，缓存在 `~/.cache/lightread/qtts-desktop/<提交>-<补丁摘要>/`（中断后再跑接着编）。
  - Windows：Visual Studio 生成器的 ClangCL 工具集（补丁里 x86 的快速计算程序只在 Clang 下编进去），静态 C 运行库，ggml 按 AVX2 + FMA + F16C；AVX-VNNI / AVX512-VNNI 的计算程序运行时按 CPUID 选。`QTTS_WIN_TOOLCHAIN=<clang-cl 交叉工具链>` 时改用 Ninja，t9 上用 cargo-xwin 的工具链验证过脚本（约 1 分钟编完，7.9 MB）。
  - macOS：只编 arm64，最低 macOS 11，`GGML_NATIVE=OFF` + `GGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16`（M1 起都有），不带 Metal；只依赖系统库（脚本用 `otool -L` 检查）。5.4 MB。
- **打包**：脚本写出的配置经 `tauri build --config` 合并进去——Windows 是 `bundle.resources`（映射到安装目录根），Mac 是 `bundle.macOS.frameworks`（tauri 复制进 `Contents/Frameworks` 并与应用一起签名，Developer ID 签名与公证覆盖它）。不写进 `tauri.conf.json`：库不在时 tauri 打包会失败，开发构建和 x64 的 Mac 包不该依赖它。`release.yml` 的 Windows 任务先编库（按补丁摘要缓存）再打包；`build-macos-signed.sh` 只给 aarch64 的包加这份配置，并核对库存在且与应用同一团队签名，`macos-signed` 任务再查一遍（x64 的包里不能有）。`test:app-boundary` 检查这几处没被改掉。
- **Mac 的签名与加载**：强化运行时只加载与应用同一团队签名的库。没有证书时的兜底签名（`signingIdentity: "-"`，临时签名，没有团队）加上强化运行时，加载会被拒绝（MacAir 实测：`mapping process and mapped file (non-platform) have different Team IDs`），状态显示「这个版本没有带本机语音引擎」，应用照常运行。所以上面 Mac 的实测是把打好的应用重新做一次不带强化运行时的临时签名后测的；正式包由 Developer ID 签名，应用和库同一团队。
- **退出**：模型在内存里时退出应用（Cmd+Q），日志正常记到 `exit`，没有崩溃报告。
- **还没验证**：Windows 的完整安装包（交叉编译整个应用没有搭起来，要等 CI 出包后在 Windows 上装一次，确认 `qtts.dll` 在安装目录、应用能加载）；Developer ID 签名后的加载（同一团队签名，按规则可以加载，没实测）；没有 VNNI 的 x86（只有 AVX2 的计算程序，没测过速度）；AMD 处理器；音质没有人耳评过。

## 代码位置

| 位置 | 内容 |
|---|---|
| `src-tauri/src/local_llm/mod.rs` | 模型登记表、下载、状态、闪退标记、命令 `local_llm_*` |
| `src-tauri/src/local_llm/device.rs` | 设备评估与线程数（纯函数，带测试） |
| `src-tauri/src/local_llm/gguf.rs` | 改写 GGUF 张量类型编号（轻量翻译模型用） |
| `src-tauri/src/local_llm/prompt.rs` | 混元模型的对话格式（内置模板对它不对） |
| `src-tauri/vendor/llama-cpp-sys-2`、`vendor/patches/` | 打了 STQ1_0 补丁的 llama.cpp 绑定（`scripts/vendor-llama-cpp-sys.mjs` 生成） |
| `src-tauri/src/local_llm/engine.rs` | 文本生成：模型常驻一份，每次请求新建上下文，逐段吐字，可取消 |
| `src-tauri/src/local_llm/tts.rs` | 语音生成：llama.cpp 的实验性接口 `mtmd_helper_gen_audio_*`（直接用 `llama-cpp-sys-2`） |
| `src-tauri/src/local_llm/qtts.rs` | 0.6B 语音生成：运行时加载的 libqtts（Android `libqtts.so`、Windows x64 `qtts.dll`、Apple 芯片 Mac `libqtts.dylib`） |
| `scripts/build-qtts-android.mjs` | 用 NDK 编 `libqtts.so`（llama.cpp `a691b23` + `vendor/patches/qtts-llama-a691b23.patch`），按补丁摘要缓存 |
| `scripts/build-qtts-desktop.mjs` | 编 `qtts.dll` / `libqtts.dylib`，写出 `tauri build --config` 用的打包配置 |
| `src-tauri/src/local_llm/stretch.rs` | 变速不变调与 WAV 读写（纯函数，带测试） |
| `src-tauri/src/model_download.rs` | 大文件下载（代理 → 直连、续传、SHA-256） |
| `src-tauri/src/sys_info.rs` | 内存与磁盘剩余空间的探测，设备评估用 |
| `src-tauri/src/legacy_kokoro.rs` | 启动时在后台删除以前下载的 Kokoro 语音包 |
| `src/services/localLlm.ts` | 前端状态与流式生成 |
| `src/services/translateCore.ts` | 提示词、分段、「用不用本机」的规则（纯函数） |
| `src/services/bookTranslateCore.ts` | 整本翻译的纯函数：占位符协议、校验 / 重试 / 退化、排队、整本进度、选模型与面板状态、按书的记录、书的语言、电源规则 |
| `src/services/bookTranslateDom.ts` | 段落 ↔ 带占位符的原文、译文套回原元素、正文里的双语 / 仅译文显示 |
| `src/services/bookTranslate.ts` | 阅读页控制器：跟读、整本翻译、译文库读写、旧双语缓存迁移 |
| `src-tauri/src/translations.rs` | 原生译文库 `translations.db` |
| `src/services/translate.ts` | 翻译路由：本机 → 自己的 Key → 账号额度；本机出错回退在线 |
| `src/services/localVoiceCore.ts` | 朗读语言判定、「用不用本机语音」的规则（纯函数） |
| `src/services/tts.ts` | 朗读引擎 `qwen`：可用时本机合成，否则自动用在线语音 |
| `src/components/LocalModelPack.vue` | 下载 / 开关 / 删除，设置页「AI 助手」、翻译面板、听书面板共用 |
| `src/services/localChatCore.ts` | 本机对话：用哪个模型、消息裁剪（纯函数） |
| `src/services/ai.ts` | `chatStream`：AI 服务选了「本机模型」时走 `localLlm.ts` 的 `localChat` |
| `src/components/LocalChatModels.vue` | 设置页的三档模型列表：推荐 / 下载 / 选用 / 删除 |
| `src/components/QwenVoiceRow.vue` | 听书面板「离线」那一行：选音色，或给出下载 / 不可用的说明 |
| `src/services/offlineVoices.ts` | 离线语音的音色目录，界面按它列出 |
| `src/services/retiredKokoro.ts` | 设置里存着的旧离线引擎（`ttsEngine: 'local'`）换成本机语音或在线语音 |

生成结果经 Tauri 通道送回，最后一条是统计。统计不走命令返回值：通道消息与命令返回之间没有先后保证，那样会漏掉末尾的文字。

## Linux 桌面还没启用

llama.cpp 引擎目前没有在 Linux 桌面启用（`build.rs` 的 `llm_engine` 只含 macOS / Windows / Android）。当初不带的原因是它与预编译的 sherpa-onnx 静态库在 `std::regex` 上冲突，加载模型即崩溃（2026-11-12 t9 实测）；sherpa-onnx 已随 Kokoro 去掉，这个原因不存在了，但 Linux 上还没有重新验证。本机语音引擎库 qtts 往 Linux、Intel Mac、Windows ARM64 的移植正在进行。

## 构建

- 需要 `cmake` 和 `libclang`（生成绑定）。`npm run android:build` 没设 `LIBCLANG_PATH` 时用 NDK 自带的那份。
- 引擎只在 macOS / Windows / Android 编进去：`src-tauri/build.rs` 给出 `llm_engine`，`Cargo.toml` 的依赖表与它一致。`--no-default-features` 得到不带引擎的包。
- Windows：整个程序用静态 CRT（/MT），llama.cpp 必须一致，否则链接报 LNK2038；仓库根的 `.cargo/config.toml` 设了 `LLAMA_STATIC_CRT=1` 和 `CMAKE_MSVC_RUNTIME_LIBRARY`。
- 绑定库 `llama-cpp-2` 固定在 `=0.1.161`：C 接口随 llama.cpp 变，升级后要重跑真实模型测试。
- Android 静态链接 C++ 运行库，APK 不需要 `libc++_shared.so`。llama.cpp 是否按优化模式编译取决于 Cargo 的 `DEBUG`；`android:build` 固定 `CARGO_PROFILE_DEV_DEBUG=0`，所以是优化版。
- **Android 上 llama.cpp 是动态库，处理器后端按指令集各编一份**（2026-12-11，`Cargo.toml` 的 `dynamic-backends`，即 ggml 的 `GGML_CPU_ALL_VARIANTS`）：APK 带 `libllama.so`、`libggml.so`、`libggml-base.so`、`libmtmd.so`（主库链接，缺了应用启动即崩溃）和 `libggml-cpu-android_armv8.6_1 / 8.2_2 / 8.0_1.so`。第一次用本机模型时 `engine.rs` 从新到旧按库名加载，处理器不支持的那份 ggml 打分为 0 不用，诊断日志记 `[local_llm] cpu backend: <名>`；全都加载不了时本机模型报错，应用照常运行。清单只写在 `src/local_llm/android_libs.rs`：`build.rs` 按它把库（去掉符号表）放进 `gen/android` 的 `jniLibs`，`build-android.mjs` 与 `check-release.mjs --apk` 按它查 APK，缺一个就不出包。K30 Pro（骁龙 865）上选中 `armv8.2_2`（点积 + 半精度），Hy-MT2 一段 134 token 的原文：读入 64 token/秒、输出 17.5–18.2 token/秒；同一台手机强制用 `armv8.0_1`（老手机那份）为 19.8 / 13.3–13.6；原来静态链接 armv8-a、不限大核的应用为 20 / 10.3。没带 armv9（SVE）几份：手机上的 SVE 只有 128 位，这些手机用 `armv8.6_1`。
- t9 上：`cmake` 在 `~/.local/bin`；crates.io 直连不通，用 `--config 'source.crates-io.replace-with="rsproxy"' --config 'source.rsproxy.registry="sparse+https://rsproxy.cn/index/"'`。

## 测试

```bash
npm run test:translate                       # 提示词 / 分段 / 路由规则
npm run test:read-aloud                      # 含本机语音: 朗读语言 / 可用规则 / 播放器走本机或回退在线
cargo test --manifest-path src-tauri/Cargo.toml --lib -- local_llm model_download   # 设备评估 / 登记表 / 闪退降级 / 续传 / 变速
E2E_BASE=http://localhost:<端口> npm run e2e:translate   # 最后一步: 未登录 → 下载入口 → 进度 → 本机翻译 (原生层用替身)
# 真实模型 (macOS / Windows / Android 目标; Linux 不带引擎):
LOCAL_LLM_RETYPE_TEST=<Hy-MT2-1.8B-1.25Bit.gguf 的副本，会被原地改写> cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored retypes_the_real_model --nocapture
LOCAL_LLM_TEST_MODEL=<Hy-MT2-1.8B-Q4_K_M.gguf> cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored translates_with_a_real_model --nocapture
LOCAL_TTS_TEST_DIR=<含 model.gguf / mmproj.gguf / speaker.wav 的目录> cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored speaks_with_a_real_model --nocapture
```

## 去掉 Kokoro 之后（2026-12-11）

- **旧语音包**：以前下载的 Kokoro 语音包（应用数据目录 `tts-models/kokoro*`）由 `legacy_kokoro.rs` 在启动时后台删除，可重复执行，结果记入诊断日志。
- **旧设置**：保存的 `ttsEngine: 'local'` 由 `retiredKokoro.ts` 换掉：设备提供本机语音就换成 `qwen`，否则换成 `edge`。`App.vue` 启动时换一次并提示一次，`tts.ts` 在朗读时再兜一次。
- **在线语音失败**：不再接着用离线语音包读。App 报告失败，桌面改用系统语音。
- **打包**：`build-android.mjs` 不再取 sherpa 的库；APK 里还有 `libsherpa-onnx-c-api.so` 或 `libonnxruntime.so` 就拒绝出包。`prepare-windows-arm64.ps1` 只负责选 clang 工具链。
- **GitCode 的 `tts-models` Release**：新代码不再引用，但已发布的旧版本还从它下载 Kokoro 语音包，所以先留着；旧版本没人用了再撤。

## 还没做

- Windows 上装好的应用里的翻译流程（原生层已在 CI 上用真实模型验证）；Windows 的显卡构建（Vulkan）；Android 上长时间翻译的发热，以及 K30 以外的手机（内存更小、联发科芯片）。
- 界面与原生层在同一个应用里的完整流程：2026-11-12 在 MacAir 的真实应用里经 IPC 验证了下载（含退出后续传与校验）、流式翻译、语音合成和带着模型退出；界面一侧（翻译面板、听书面板）用的仍是原生层替身，没有人在装好的应用里点着用过，也没有用本机语音读完一章。
- 本机语音的音质、自然度、长时间朗读的稳定性；正在合成时停止朗读的取消路径只有单元测试。
- 手机上的本机语音：真机上的完整流程、其他芯片（联发科、骁龙 7 系）；Android 显卡（OpenCL 只在较新的高通芯片上稳定，联发科没有可用路径）。
- Linux 桌面启用引擎并重新验证；qtts 引擎库移植到 Linux、Intel Mac、Windows ARM64（进行中）。
- MacAir 上 `http_upload` 的一个测试失败（系统代理把连不上的地址变成 502），与这部分改动无关，t9 上通过。
