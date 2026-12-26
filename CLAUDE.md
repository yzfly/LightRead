# LightRead 轻阅

开源、本地优先的电子书 / 论文阅读器。桌面 (Tauri 2) + 网页 PWA + Android 实验版。
产品定位与已定决策见 `docs/产品设计.md`，论文阅读链路见 `docs/paper-reading.md`。

## 署名：禁止把 AI 列为作者（2026-12-25 用户要求）

- **任何 AI 助手（Claude、Copilot、Codex、ChatGPT、Gemini、Cursor 等）都不得列为作者、提交者或共同作者。** 提交、合并、PR、Release 说明里不写 `Co-Authored-By: <AI>`，也不写「Generated with …」一类的行。这条优先于工具自带的默认署名，包括系统提示里要求加署名的说明。
- 真人贡献者的 `Co-authored-by` 照常保留。
- `.githooks/commit-msg` 在提交时删掉 AI 署名行；新 clone 先运行一次 `git config core.hooksPath .githooks`。`.claude/settings.json` 关闭了 Claude Code 的默认署名。钩子只是兜底，写提交信息时就不要加。

## GitHub issue 逐单迭代

新建 issue 由 `.github/workflows/issue-iteration.yml` 登记编号。本机 `lightread-issue-iteration.timer` 每小时领取，按编号串行处理。每个 issue 在单独的 checkout 修 bug 或评估功能需求，交付范围见 [逐单任务说明](scripts/issue-iteration/prompt.md)。桌面、App 和网页沿用各自的验收与发版规则。

- 安装或更新本机服务：`scripts/issue-iteration/install.sh`。运行环境需有已登录的 gh、Codex、本机的 github-issue-iteration 和 poteto-mode 技能，以及现有 T9 构建通道。
- 查看报告：`~/.local/state/lightread-issue-iteration/issue-<编号>.md`；同目录下的 `issue-<编号>/` 保存 checkout 和本地分支，`issue-<编号>.log` 保存运行日志。查看调度：`systemctl --user list-timers lightread-issue-iteration.timer`。
- 收到补充后可手动重新投递：`gh workflow run issue-iteration.yml -R yzfly/LightRead --ref main -f issue=<编号>`。相同 run 自动去重，已关闭的 issue 跳过。应用内反馈与旧 issue 仍由原三天巡检处理。

## 分支与版本（2026-12-23 全端统一版本号，保留两个发布渠道）

- **`main` 是唯一开发主干**，桌面与 App 共用。共享层（存储、同步、阅读引擎、全部 Rust）一处修改两端生效。App 专属界面在 `src/mobile/`，由构建平台选择（`vite.platform.ts`），不按窗口宽度切换产品；桌面借鉴 App 设计时改桌面自己的文件，不直接引用 `src/mobile/`（见 `src/mobile/README.md`）。文字版 PDF 重排等 App 功能的入口留在 `src/mobile/`，引擎可放共享服务；扫描版 PDF 识别三端都有（2026-12-25 用户要求）。
- 只有在给已发布版本打补丁、而 `main` 已有未发布改动时，才从对应 tag 拉 `release/desktop-X.Y` 或 `release/app-X.Y`；修复先进 `main` 再 cherry-pick。
- 只读历史分支：`archive/main-1.x`（1.x 桌面旧主干）、`release/1.20.0`（1.x 全平台最终版）。原 `Dev` 已并入 `main`。
- **全端交付（2026-12-23 用户要求）**。许愿箱、系列管理、更新检查等共同功能和修复，默认同批更新 Windows、macOS、Linux、网页版、Android 和 iOS。从 2.20.0 起，全端使用相同的 X.Y.Z 版本号和同一份已验收源码。发布前先核对功能覆盖，再同步更新下表中的所有版本文件。同一提交分别打桌面和 App 标签。iOS 通过 TestFlight 更新，Flatpak 由包管理器更新。

| | tag | 版本来源 | GitHub Release |
|---|---|---|---|
| 桌面（Windows / macOS / Linux，网页） | `vX.Y.Z` | `package.json`、`package-lock.json`（顶层与根包）、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`（lightread 包） | 设为 latest，**不含 APK** |
| App（Android / iOS） | `app-vX.Y.Z` | `src-tauri/tauri.android.conf.json`、`src-tauri/tauri.ios.conf.json` | `latest=false` |

- 为什么必须这样分：已安装的桌面更新器只读 GitHub latest（`vX.Y.Z`）；已安装的 App 更新器取版本最高、带 `_android_arm64.apk` 与 `SHA256SUMS` 的 `vX.Y.Z` / `app-vX.Y.Z`。桌面 Release 混入 APK 会被推给 App 用户，App Release 设为 latest 会被推给桌面用户。`scripts/check-release.mjs` 与 `scripts/test-platform-boundary.mjs` 强制桌面只用 `v`、App 只用 `app-v`。v2.2.0–v2.2.5 是当时统一发版的全平台 Release；`app-v2.0.0` 的 tag 与资产保留（该 APK 只识别 `app-v2.x`）。
- Release 标题只用版本号。App 默认在线语音；K30 已将旧离线选择改为在线，测试恢复设置时不要改回离线。

## 每次功能交付前的真机验证（2026-12-22 用户要求）

每次新增功能或修复问题后都要主动做真机验证，不等到发版时才测。桌面和安卓共用的功能在 Windows 和 Android 真机上分别验证，平台专属功能在对应真机验证。使用实际客户端走通用户操作路径，检查相关功能及数据保留情况。发现问题后修复并用新构建复测，验证通过后再报完成或按授权发版。

记录设备、版本、操作、实际结果及未覆盖项。自动化测试、网页预览和模拟器可辅助排查。缺少真机或连接受阻时，标明待真机验证，不得据此宣称通过。

## K30 真机验收（2026-10-18 用户要求）

完整验收先设计测试计划与能力清单，再自顶向下逐项点击每个栏目、窗口、功能和按钮。阅读样本用《理想国》和 K30 已有书籍，不以短合成文本代替长文验收；不为节省耗时省略检查。逐项记录实际结果、证据、缺陷和受阻条件，遵循 [K30 验收约定](docs/testing/k30-ui-acceptance.md)。

## iOS（TestFlight 与自签用 IPA）

没有 iPhone 真机时，可在 MacAir（Xcode 27.2 + iOS 模拟器，源码副本 `~/workspace/lightread-ios-build`）用模拟器预检，仍需在 iPhone 真机完成验收。做法见 [iOS 模拟器验收](docs/testing/ios-simulator.md)，设计与分阶段计划见 `docs/plans/ios-app.md`。
- 只用 `npm run ios:sim` 出模拟器包、`npm run ios:ipa` 出未签名真机包、`npm run ios:appstore -- --upload` 出 App Store 签名包并传 TestFlight（都是 `scripts/build-ios.mjs`）；`gen/apple` 不入库。
- **TestFlight 为默认入口，另行公开自签用 IPA（2026-12-26 用户决定）**：App Store Connect 的 App 是「轻阅 LightRead」（`com.yzfly.lightread`）。签名在 MacAir：Apple Distribution 证书在签名钥匙串，描述文件「LightRead App Store」，跑之前先解锁钥匙串并载入 `~/.config/apple-signing/env`（见 jiangshu-infra `reports/macos-signing.md`）。外部测试组「公开测试」的公开链接写在 `aboutLinks.ts` 的 `IOS_TESTFLIGHT_URL`（关于页、官网下载区、`/download/ios` 都用它）；新构建加进这个组并提交 Beta 审核后才对测试者生效。App Store Connect API 密钥只能上传构建、写「测试内容」，加测试组、提交 Beta 审核、过期旧构建都返回 403：这些网页步骤**在 MacAir 的 Ego Lite 里操作**（用户 2026-11-23 要求，ego-browser，未登录时 `handOff()` 交给用户登录）。同一 `CFBundleVersion` 只能传一次；TestFlight 构建 90 天过期，随 App 发版上传。隐私政策 `docs/privacy.md`（官网 `privacy.html`），新增联网功能要同步更新。
- 自签 IPA 与 Android 的 5 个资产分开。每次正式发版在同一归档上生成 `LightRead_X.Y.Z_ios_resign.ipa`，清单和发布步骤见 `docs/testing/ios-simulator.md`。使用同一源码的 `ios-vX.Y.Z` 标签，GitHub 发布时指定 `--latest=false`，再运行 `scripts/mirror-cn.sh ios-vX.Y.Z`。官网 `/download/ipa` 指向已发布自签版，`/download/ios` 仍去 TestFlight。不要公开 App Store 签名包、描述文件或私钥。
- iOS 构建不提供影子图书馆书源（Z-Library、Anna's Archive，`webBookSources.ts` 的 `shadowLibrary`），免得审核以版权为由拒绝；其他平台不变。
- iOS 专属内容在 `src-tauri/tauri.ios.conf.json`、`src-tauri/Info.ios.plist`、`src-tauri/plugins/ios-shell/`（Swift 原生壳，对应 Android 的 `MainActivity.kt`；网页经 `services/iosShell.ts` → 主程序 `ios_shell` 命令调用）。
- 「用轻阅打开」的文档类型写在 `tauri.ios.conf.json` 的 `fileAssociations`（iOS 只认类型标识；写进 `Info.ios.plist` 会被 Tauri 生成的那份盖掉）。系统把文件拷进 `Documents/Inbox`，`read_open_file` 读完删除。
- 判断 iOS 用 `isIosApp()`（构建期常量 `__APP_PLATFORM__`），不要用 userAgent：iPad 的 WKWebView 自称 Macintosh。
- iOS 没有应用内更新、音量键翻页、离线语音、CBR。状态栏深浅不能用窗口的 `overrideUserInterfaceStyle`（会改掉网页的 `prefers-color-scheme`）。
- 遥控通道 `src/services/e2eDriver.ts` 只在 `LIGHTREAD_E2E_DRIVER` 构建里存在，能执行任意脚本，发版检查会拒绝它。
- t9 从开发机直连不通时经 MacAir 中转（`ssh macair 'ssh t9 …'`，不支持跳板转发，传文件用 tar 管道）。
- 还没有真机验收：后台听书、大 PDF 内存、手势要靠 TestFlight 读者反馈确认。

## Mac App Store（2026-12-18 起，未上架）

商店版代码只在长期分支 `store/mas` 上，不合进 `main`；每次发版后由 `sync-store-mas.yml` 把 `main` 合并进去（只合并，不强推）。商店版是桌面的另一种构建，只用 `node scripts/build-macos-mas.mjs` 出包（只在 Mac 上跑，做法与主人要做的事见 [Mac App Store 版](docs/mac-app-store.md)）。开关只有前端 `LIGHTREAD_DISTRIBUTION=mas`（读它用 `src/services/distribution.ts`）和 Rust 特性 `mas`。商店版不编译、不显示 Edge 在线朗读（2026-12-18 用户决定，默认系统语音），也没有应用内更新、论文 Agent 本机 CLI、BabelDOC、摸鱼模式、影子书源、自定义书库位置。新增会调用本机程序、写容器外路径或用私有 API 的功能，要同时给商店版做开关。DMG 版不受影响。

## 技术栈

- 前端: Vue 3 `<script setup>` + TypeScript + Vite 8 + Pinia + vue-router (hash 路由，兼容 Tauri file 协议)
- 桌面壳: Tauri 2 (Rust, `src-tauri/`)；网页版部署到 Cloudflare (`wrangler.jsonc`, `relay/`)
- 阅读引擎: foliate-js (EPUB/MOBI/AZW3/FB2/CBZ + 转成内存 EPUB 的 TXT/HTML/MD)，PDF 走 MuPDF / PDFium wasm，DjVu 走 `src/vendor/djvu.js`
- 存储: `src/storage/` 的 `LibraryStorage` 抽象 — 桌面 `tauri.ts` (文件 + SQLite)，网页 `dexie.ts` (IndexedDB)
- 无 UI 组件库、无 Tailwind：样式全部是手写 CSS + `src/styles/main.css` 里的设计令牌

## 构建机（2026-10-22 / 10-23 用户要求）

编译、测试、打包（前端构建、Rust 编译与原生测试、e2e、Android APK）一律放 **t9**（`ssh t9`，本机隧道 127.0.0.1:2203，用户 jiangshu），本机只做编辑、轻量检查和 git。
- 非交互 SSH 先 `source ~/.cargo/env`（或 `bash -lc`）。源码同步到 `~/tokenssh-build/runs/<任务名>/`，不要同步 `node_modules`、`target`、密钥或无关草稿；Rust 缓存用 `~/tokenssh-build/cache/lightread-cargo-target`。
- 重任务串行：`flock /tmp/heavy.lock nice -n 10 …`。桌面前端构建设 `TAURI_ENV_PLATFORM=linux`；无显示器的桌面启动与拖放验证用 `xvfb-run`（GTK 3、WebKitGTK 4.1、Xvfb 已装）。
- Linux 产物不能代替 macOS / Windows 构建，这些仍由 CI 出包。

## 常用命令

```bash
npm run dev                 # vite 开发服务器, 固定 5173 端口 (strictPort)
npm run build               # vue-tsc -b && vite build
npm run android:build       # 本机打 Android APK (正式构建 + 按体积优化 + clean + 固定签名, 打完校验); 不要手敲 tauri android build
npx vue-tsc -b              # 只做类型检查
npm run test:paper-agent    # 论文 Agent 前端契约 (node --test)
npm run test:paper-context / test:keyboard-shortcuts / test:archive
npm run test:sync-merge / test:sync-engine / test:sync-account / test:sync-settings   # 多端同步: 合并纯函数 + 引擎 + 账号 + 设置同步 (假存储/假远端)
npm run test:sync-large-files   # 同步大文件: 分块 SHA-256 / 原生算指纹不读文件 / 暂存文件下载与校验
npm run test:reading-log    # 阅读记录: 计时规则 + 每日统计 + 多端同步往返 + 删除一本书的记录 (墓碑 readingCleared, 删除后新读的保留)
npm run test:book-info      # 书籍信息: 字数规则 (中文按字 / 英文按词, 与原生 book_stats.rs 同一组样例) / 缓存失效 / 大小·数字·剩余时间格式; 原生见 cargo test book_stats
E2E_BASE=http://localhost:<端口> npm run e2e:book-info   # 右键书卡 → 书籍信息 (字数出现) → 删除阅读记录 → 阅读记录页不再列这本、进度保留; E2E_MOBILE=1 测 App
npm run test:compat / test:tts   # 旧 WebView 兼容 (构建目标/polyfill/CSS 回退); 离线听书调度
npm run test:reader-pages / test:listen-eta   # 重排书页码 (实测+推算/双栏/跳页往返); 听书剩余时间 (语速学习/人话时长)
npm run test:cloud-tts       # API 语音 (MiniMax / 豆包 / 阿里云百炼): 音色目录 / 设置到请求的映射 / 错误分类; 原生请求见 cargo test cloud_tts; 百炼真实接口 (要 Key, 花钱) 见 docs/tts-online-voices.md「阿里云百炼」
npm run test:diagnostics     # 诊断日志: 脱敏 / 单行格式 / 环形缓冲 / 反馈链接 + wasm 崩溃判定
npm run test:feedback        # 应用内反馈: 提交前校验 / 请求体 (勾选才带日志) / 错误文案; 后端契约在 sync-server 测试里
node scripts/feedback-digest.mjs   # 拉新反馈 (每三天一次; --all / --since / --logs <目录> / --json / --mark-seen), 令牌读 ~/.config/lightread/stats-admin-token
E2E_BASE=http://localhost:<端口> npm run e2e:pdf-crash   # PDF 引擎崩溃自愈 (注入 trap): 退化不抛错 / 新实例恢复 / MuPDF 回退 PDFium / 诊断包; 需先起 vite dev
npm run test:read-aloud      # 听书: 句子游标断句 + 播放管线 (分块/预取/无缝拼接/回退, 假时钟) + 音色目录 + 本机语音模型 (朗读语言 / 可用规则 / 不可用时回退在线)
npm run test:reading-modes   # 阅读模式: 打字机出字节奏 / 断句 / 按行分组 (纯函数)
npm run test:reading-focus   # 阅读焦点: 舒适区 25%–65% / 焦点线 38% / 长句 / 手动滚动后暂停跟随 (听书跟随与跳转落点, 纯函数)
npm run test:reader-tap-zone # 轻点分区: 横屏左·中·右 / 竖屏上·中·下 / 自动阅读时无翻页区 / 单手翻页 (App 默认: 整屏下一页, 双击呼出菜单, 右滑上一页) 与双击识别 (纯函数)
npm run test:reader-feedback # 读者反馈回归 (发版关卡): MD 书名取文件名 / App 选文件认 azw·azw3 / Android「用轻阅打开」/ 批量标签点选已有标签 / 耳机线控键暂停后能继续 (桌面 + Android) / 阅读字体盖过书自带字体
npm run corpus:fetch && npm run test:format-corpus   # 格式兼容语料 (发版关卡): 公有领域测试书逐本导入、打开、看正文 / 图片 / 目录; 自己重新构建 dist/ 并起预览, 报告在 ~/.cache/lightread-format-corpus/report
npm run test:display-title   # 手机书架短书名 / 短作者: 只去末尾长营销括注, 作者取分号前第一段 (src/services/displayTitle.ts)
npm run test:app-fonts       # App 不打包中文字体: 宋体 / 楷体预设与金句卡片字体对应「更多字体」资源, 没下载时提示下载、先用系统字体 (src/mobile/services/fontPresetsCore.ts); 下载流程 E2E_BASE=<LIGHTREAD_UI=mobile 的 vite dev> npm run e2e:app-fonts
npm run test:about-links      # 关于页全平台下载 (桌面 v / App app-v 各取最新, 镜像只认已校验版本) + 读者群二维码过期 (src/services/aboutLinks.ts)
npm run check:i18n-keys       # 文案 key 两套字典 (桌面 src/i18n、App src/mobile/i18n) 都要有; 棘轮, 补齐后 --update
npm run check:style-tokens    # 样式档位棘轮: 裸 px 字号 / 圆角 / 阴影 / 非 400·500·600 字重只许减少; 替换一批后 node scripts/check-style-tokens.mjs --update
node scripts/publish-community.mjs <二维码.png> --expires YYYY-MM-DD [--wechat ID]   # 换关于页微信群码 (7 天过期, 不打包): 传 R2 lightread-assets/community/v1/ 并回读校验; 先裁到只剩二维码。过期后应用显示作者微信 1796060717 (加好友拉群, --wechat 可远程改)
npm run test:cover-repair     # 损坏封面: 空文件 / 缺失 / 非图片回退文字封面, 从书籍文件重新生成写回, 取不到清标记 (src/services/coverRepair.ts)
npm run test:zh-segment      # 仿生阅读中文分词: 词表切分 / 歧义不上色 / ICU 回退 / 交替规则 / 速度 (<15ms/万字)
npm run test:key-words       # 点睛重点词: 本书新词发现 / 自信息 + 关键度 + 聚集度打分 / 密度与间隔 / AI 词定位与回退 (设计见 docs/research/entropy-keyword-highlighting.md、llm-keyword-selection.md)
npm run test:terminology     # 术语来源完整性 / 22 类路由 / 原文跨度 / 边界与预算
npm run test:concept-recognition # 生产完整概念边界 / 智能碎片扩展 / 失败回退
npm run test:auto-scroll     # 多刷新率速度 / 卡帧与调速 / 亚像素累计
npm run test:local-chat      # 本机对话模型 (Qwen3.5): 用哪一档 / 消息裁进上下文 / 去思考块 (src/services/localChatCore.ts)
npm run test:ai-prompts      # 存的提示词 (issue #34): 保存前检查 / 新建·修改·排序·删除 / 存档与同步来的值整理 / 整组随设置同步 (src/services/aiPrompts.ts)
E2E_BASE=http://localhost:<端口> npm run e2e:ai-prompts   # 设置「AI 服务」新建提示词 → 阅读页 AI 对话点它发出 → 「＋」带入输入框的字 → 「管理」修改·排序·删除 → 重新载入还在; E2E_MOBILE=1 测 App
npm run test:translate       # 划词翻译 (目标语言 / 校验 / relay /v1/translate 按账号每日 100 次 / 账号校验缓存) + 正文简繁转换 (OpenCC 等长替换, CFI 不变) + 本机翻译模型 (提示词 / 逐段拆分 / 用不用本机的规则)
npm run test:bilingual        # 正文翻译的段落规则 (原双语对照, issue #23): 哪些段落要翻 / 目标语言 / 段落指纹 / 其他遍历正文的模块跳过译文 (src/services/bilingualCore.ts)
npm run test:book-translate   # 整本翻译: 占位符协议 (校验 / 重试 / 退化) / 段落 ↔ 原文往返 / 缓存键稳定 / 排队与整本进度 (接着翻) / 电源暂停 / 正文显示 (双语 · 仅译文) / 旧双语缓存迁移 / 译文库契约; 原生译文库 cargo test translations
E2E_BASE=http://localhost:<端口> npm run e2e:book-translate   # 正文翻译端到端 (本机模型替身): 没模型只给下载 → 双语从当前段起、格式套回 (Hy-MT3) → CFI 不变 → 仅译文 → 关掉还原 → 整本进度 / 暂停 / 重开接着 / 译完 → 重新载入全来自译文库 → 只有 Hy-MT2 时纯文字; E2E_MOBILE=1 测 App
E2E_BASE=http://localhost:<端口> npm run e2e:translate   # 选中本段 → 翻译 (未登录引导 / 账号额度 / 超额) → 简繁往返 → 本机翻译模型 (下载入口 / 进度 / 本机出译文, 原生层用替身); E2E_MOBILE=1 测 App 并校验顶栏与浮动听书胶囊按钮一致 (components/ListenCapsule.vue), 以及单手翻页手势
npm run test:stealth         # 摸鱼模式 (桌面): 老板键录制 / 校验 / 显示, 半透明底色, 自选底色·字色 (脏值跟随主题), 阅读字体盖过书自带字体, 传给原生层的选项, 透明窗口配置 (App 窗口保持不透明); 原生窗口命令见 cargo test stealth (src-tauri/src/stealth.rs)
E2E_BASE=http://localhost:<端口> npm run e2e:stealth   # 模拟桌面 IPC: 网页版无入口 → 从「阅读模式」面板进入 (面板内可调浓淡与隐蔽开关) → 只剩正文 + 半透明 → 透明度 / 伪装即时生效 → 自选底色 / 字色 / 字体 (可从屏幕取色, 融进后面的网页; 字体盖过书自带 CSS) → 老板键事件 → Esc 退出 → 打开图书自动进入 → PDF 阅读页 (入口在「视图」, 页外底色透明, 整页按浓淡淡化) → 设置页录制老板键; 两个阅读页共用 composables/useStealth + components/StealthStrip
E2E_BASE=http://localhost:<端口> npm run e2e:highlight-style   # 书里写死 pt / px 字号时调字号仍生效 (services/bookFontSize.ts, foliate 加载样式时换成 rem, issue #22) + 划线风格 色块 / 下划线 / 波浪线 (services/highlightStyle.ts + components/HighlightStylePicker.vue, 标注 style 字段缺省即色块, issue #21); E2E_MOBILE=1 测 App 工具条
E2E_BASE=http://localhost:<端口> npm run e2e:desktop-select   # 桌面正文划词: 左键按住时不弹划线工具条, 松开才弹; 触屏 / 键盘选字仍在选区稳定后自己弹出
E2E_BASE=http://localhost:<端口> npm run e2e:window-chrome   # Windows 自绘窗口 (与 macOS 对齐: 无系统标题栏 / 无深色细边框 / 圆角; 非阅读页为 2026-11-08 用户选定的原型 B「侧栏到顶」, docs/prototypes/windows-shell): 侧栏到顶 + 按钮浮在右上且不压页面标题行, 顶行空白拖动 / 双击最大化, 标题栏按钮 → 窗口命令, 阅读页保留标题条, 最大化去圆角, 摸鱼收起; 原生侧 cargo test window_chrome (src-tauri/src/window_chrome.rs, tauri.windows.conf.json)
npm run audit:keywords       # 离线复现词边界、同形词跨语境和未来新词影响; 不是准确率评测
node scripts/build-terminology.mjs   # 重建开放候选词库与覆盖报告; 方案见 docs/research/keyword-optimization.md
node scripts/build-zh-lexicon.mjs   # 重新生成中文词表 src/data/zh-lexicon.txt + 回退合并表 zhMergeWords.ts (下载 jieba / DeepSeek-R1 词表到 ~/.cache, 校验 SHA-256)
npm run test:book-sources    # 公共书源: 查询归一 / 哲学文库·研辞问典本地索引搜索 / 教材分卷合并与排序 / IA·Open Library·GitHub 相关度
node scripts/build-philosophy-index.mjs   # 重新生成哲学文库离线索引 src/data/philosophy-index.json (限速抓目录页, 约 5 分钟)
node scripts/build-wendian-index.mjs      # 重新生成研辞问典离线书目 src/data/wendian-index.json (sitemap + 分类列表页, ≤1 次/秒, 约 17 分钟; 不碰站内搜索)
npm run test:notes-export / test:quote-card   # 书摘导出: MD / 微信读书纯文本 / JSON / Readwise CSV; 金句卡片纯函数 (句读分行与均衡 / 禁则 / 配色 / 短书名), 绘制见 src/services/quoteCard.ts
E2E_BASE=http://127.0.0.1:<端口> node scripts/e2e-notes-export.mjs   # 书摘端到端 (划线 → 面板 → 复制全部 → 导出 → 15 套卡片出图), 需先起 vite dev; E2E_MOBILE=1 且 LIGHTREAD_UI=mobile 测 App 界面
npm run test:opds-library / test:library-upload   # 自建书库: 连接信息解析·搜索发现·EPUB 优先; 上传协议
npm run test:native-drop    # 桌面原生拖放事件与批次队列; e2e:native-drop 连接 Vite dev, 模拟 IPC 验证导入全流程
cargo test --manifest-path src-tauri/Cargo.toml library_import --lib  # Rust 文件/文件夹扫描与复制暂存 (在 t9 执行)
npm run test:folder-pick / e2e:folder-pick   # 选择文件夹导入 / 上传: 递归找书 + 按格式推荐度去重
E2E_BASE=http://localhost:<端口> node scripts/e2e-page-turn.mjs   # 翻页动画 (issue #30): 横排 / 从右往左 / 竖排各 50 页往返, 每次都是合成线程的位移滑动、落在整页上、与不带动画的落点一致; 手指中途接住、滑动途中重排。格式语料关卡会带着跑。测流畅度用 scripts/perf-page-turn.mjs (App 界面 + CPU 降速, 数据与取舍见 docs/perf-ledger.md)
E2E_BASE=http://localhost:<端口> node scripts/e2e-reopen-position.mjs   # 重新打开书停在原处: 翻页 / 滚动 / 跨章连续滚动 × 手机视口与字号行距, 反复打开离开, 保存的位置与屏幕首行都不能变, 改字号转屏后读到的那行仍在屏幕上; BOOK=<书> 换书。格式语料关卡会带着跑
npm run e2e:continuous-scroll   # 跨章连续滚动: 逐帧触摸 + 惯性跨章, 无回跳 / 预载 / 插入上方不跳 (设计见 docs/continuous-scroll.md)
npm run test:plain-text      # 通用纯文本: 源码/配置/日志/无扩展名文件识别 · 内容嗅探 · 代码视图 (行号/分块), 按 txt 入库 (src/services/plainText.ts)
npm run test:pdf-reflow / e2e:pdf-reflow # PDF 重排契约（两端共用）／App 双形态浏览器测试（用 LIGHTREAD_UI=mobile 构建的预览）
npm run test:pdf-ocr-web     # 扫描 PDF 网页识别: 检测框 / 裁行 / 解码 / 识别包校验; 真实模型见 docs/testing/scan-ocr.md
E2E_BASE=http://localhost:<端口> npm run e2e:scan-ocr   # 扫描 PDF 全流程: 下载识别包 → 识别 → 暂停续转 → 阅读 → 删除识别包 → 重开 → 切回原版; E2E_MOBILE=1 测 App
node scripts/ocr-sdk.mjs     # 直接跑 cargo 前先放好 MNN 静态库 (tauri dev / build 会自动运行); 构建另需 libclang
npm run test:pdf-render     # PDF 页面渲染: Worker 里栅格化 (services/pdfRender, 桌面与 App 共用) 的排队 / 插队 / 崩溃后回退 PDFium + 位图内存预算 (放大后少留页)
npm run test:pdf-text-size   # PDF 文字的字号算上文字矩阵缩放 (字号 1 + 矩阵放大的 PDF 不再取出乱序文字; 真实 PDFium wasm + 手写 PDF)
npm run test:convert-epub    # 格式转换: MOBI/AZW3/FB2/TXT → EPUB 3 (OPF/nav/资源改写)
npm run test:transfer / test:qr   # 互传: 三种通道 (账号 / WebDAV / 取件码) 纯逻辑; 无依赖二维码编码
npm run test:booklists / e2e:booklists   # 书单: 待找匹配·自动归入·分享导入·推荐书单校验; 浏览→找书→加入→分享→导入 (node scripts/build-booklists.mjs 用 Wikidata 重建奖项书单)
npm run e2e:transfer         # 互传端到端: 本地 wrangler sync-server + 内嵌 WebDAV, 预览默认 4186 (E2E_BASE 可改)
npm run e2e:convert-epub / e2e:library-upload / e2e:book-sources   # 对应功能的浏览器端到端 (需先 build + preview)
(cd sync-server && node --test test/api.test.mjs)                  # 账号后端契约 (wrangler 本地运行时)
cargo test --manifest-path src-tauri/Cargo.toml agent   # 论文 Agent 原生契约
cargo test --manifest-path src-tauri/Cargo.toml --lib -- local_llm model_download   # 本机模型: 设备评估 / 模型登记表 / 闪退降级 / 下载续传; 真实模型测试见 docs/local-models.md
cargo test --manifest-path src-tauri/Cargo.toml ipc_contract   # 书库原生命令 IPC 契约: 藏书包原生导出/导入、换书库文件夹、改名 (前端实际 JSON 参数)
npm run test:zh-segment-wasm   # 中文分词核心 Rust/wasm 与 JS 逐位一致 + 整条重点词管线不变; 改 wasm/zh-segment 后先 scripts/build-zh-segment-wasm.sh
node scripts/gen-epub-meta-golden.mjs   # 升级 foliate-js / 改导入取元数据规则后: 重生成 Rust 原生 EPUB 元数据的期望, 再跑 cargo test epub_meta
node scripts/gen-txt-epub-golden.mjs   # 改了 TXT 分章 / 段落规则后: 用前端 convertToEpub 重生成 Rust 原生 TXT→EPUB 的逐字节期望 (需 vite 开发服务器 5180), 再跑 cargo test txt_epub
scripts/build-ui-font.sh   # 重新生成桌面展示字体子集 (霞鹜文楷, 只含界面词典用到的字); 改标题类文案后重跑
npm run tauri dev|build     # 桌面 (需要 Rust 工具链)

# 端到端冒烟 (Playwright): 先构建并起预览, 再跑脚本 (脚本写死 http://localhost:4173)
npm run build && npx vite preview --port 4173 --strictPort &
npm run e2e                 # scripts/e2e-smoke.mjs, ~35 步: 导入 → 书单 → 阅读器 → PDF → 持久化
npm run e2e:mobile          # scripts/e2e-mobile.mjs: 15 款手机竖屏 × 主要页面, 查横向溢出/触控目标/安全区遮挡, 报告 /tmp/lightread-mobile (STRICT=1 有 error 即失败)
npm run e2e:sync            # 内嵌 WebDAV, 两个浏览器上下文互相同步 (协议见 docs/sync.md)
npm run e2e:account         # 本地 wrangler 起 sync-server, 两台设备走邮箱验证码登录并同步
BIG_TXT=… PDF_FIXTURE=… node scripts/perf.mjs   # 性能基准 (打开/翻页/PDF + 长任务), 账本见 docs/perf-ledger.md
```

- 每次 `vite build` 后要**重启** `vite preview`（Cloudflare 插件会缓存资源清单，否则页面空白报 MIME 错误）。
- e2e 首次运行需要 `npx playwright install chromium`。

## 目录速览

```
src/
  App.vue              应用壳: 侧栏 / 平板图标栏 / 手机底部标签栏, 更新按钮
  views/               LibraryView(藏书+论文共用) ReaderView(foliate) PaperReaderView(PDF, 7k 行) DjvuReaderView CatalogView SettingsView
  components/          BookCard TocList ToastHost PaperAgentSidebar BabeldocTaskStatus
  stores/              settings.ts (localStorage, 带 SETTINGS_VERSION 迁移) library.ts
  services/            纯函数 / 平台适配: importer, opds, arxiv, tts, ai, paperAgent*, backup, appearance …
  services/sync/       多端同步: types(契约) merge(纯函数) engine(编排) webdavRemote baseline(IndexedDB lightread-sync)
  i18n/                zh.ts (默认, 缺失回退来源) en.ts; t(key, params) 纯函数, key 为 'area.name' 字符串
  styles/main.css      设计令牌 + 全局组件类 (.btn .input .card .tag .segmented .modal .toast .empty .skeleton)
scripts/               e2e-smoke.mjs e2e-full.mjs perf.mjs 各类 node --test 契约测试
src-tauri/src/         Rust 命令: agent/ babeldoc calibre edge_tts local_llm/ fonts
sync-server/           轻阅账号后端 (Cloudflare Worker + D1 + R2, sync.jiangshu.ai), API 见 docs/account-api.md
```

## 约定

- **能用 Rust 就用 Rust（2026-10-22 用户要求）**：文件读写、哈希、下载、格式解析等重活优先写成 `src-tauri/src/` 的原生命令，提升质量与性能；前端只做界面和编排。安卓 WebView 的 IPC 会把字节数组序列化成 JSON 数字数组，大文件不要整本经 `plugin-fs` 进出 JS（导入走 `library_file_write_chunk`，同步走 `library_file_download` / `library_file_sha256`，见 issue #14）。网页版没有原生层，保留 JS 实现作回退。哪些已原生、哪些留在 JS 及实测依据见 `docs/rust-native-audit.md`，新增候选先对照它。
- **诊断日志（2026-11-06 用户要求）**：桌面与 App 写本机滚动日志 (`src-tauri/src/diagnostics.rs`，`lightread.log` 1MB 一份、留 4 份历史)，前端错误经 `services/diagnostics.ts` 写入，网页版只留内存缓冲。写入和导出各脱敏一次（规则在 `diagnosticsCore.ts`，加规则同时加测试）。**不自动上传**。读者反馈（2026-11-18 用户要求）：应用内「反馈问题或建议」（设置首页「关于」分组 + 关于页「遇到问题」，`components/FeedbackDialog.vue` → `services/feedback.ts` → 账号服务 `POST /v1/feedback`），可写文字与选填联系方式，「同时提交诊断日志」默认勾选；导出 zip 发读者群仍保留，GitHub 只作次要入口。**每三天处理一次**（2026-11-19 用户要求，应用内反馈与逐单队列启用前遗留的 GitHub open issue 一起）：**问题直接修**（独立分支、补测试，不推送不发版，作者看过再合并）；**功能建议**先弄清诉求、查现有能力，写评估（方案 / 工作量 / 风险 / 建议）给用户，**用户确认后才实现**；不在 GitHub 上自动回复，回复草稿写进报告。反馈和许愿箱的原文、联系方式、账号与日志只给作者看（管理员令牌可经反馈接口读取，2026-12-25 用户确认），不得写进提交、代码、测试、文档、issue、PR 或 Release 说明，需要时用自己的话概括。无人值守入口 `scripts/feedback-review/run.sh`（systemd 用户 timer `lightread-feedback-review.timer`，北京时间每月 1/4/7… 日 10:17，报告在 `~/.local/state/lightread-feedback-review/latest/report.md`，修复在本地分支 `feedback-review/<日期>`）；手动看用 `node scripts/feedback-digest.mjs` 或管理页 sync.jiangshu.ai/admin 最下方。处理完在管理页改状态、备注写对应提交。接口与保留期见 `docs/account-api.md`「读者反馈」，隐私说明同步改 `docs/privacy.md`。新功能的失败路径用 `logEvent` 记录；不记录书籍正文、划线和设置内容。
- **本机模型（2026-11-12，见 `docs/local-models.md`）**：llama.cpp 链接进原生层（`src-tauri/src/local_llm/`），用于离线翻译（混元 Hy-MT2 1.8B）和听书的本机语音（产品名 QwenTTS，朗读引擎 `qwen`，界面上是「离线」选项，也是唯一的离线朗读：Qwen3-TTS 1.7B 只在有显卡加速的构建上提供——目前是 12 GB 以上的 Apple 芯片 Mac；手机和其余电脑用 0.6B，见下一条）；模型由用户在应用里下载，不随包分发。引擎只进 macOS / Windows / Android（`build.rs` 的 `llm_engine`）；Linux 桌面还没启用：原先的原因（与预编译的 sherpa-onnx 静态库在 `std::regex` 上冲突）已随 Kokoro 去掉而不存在，但 Linux 上没有重新验证，在验证前不要说 Linux 可用。手机另有轻量翻译档（Hy-MT2 1.25bit，0.44 GB，实验）：它的 STQ1_0 量化还没进 llama.cpp 正式版，`src-tauri/vendor/llama-cpp-sys-2` 是打了补丁的绑定（`scripts/vendor-llama-cpp-sys.mjs` 生成，不要手改；升级 `llama-cpp-2` 时同步，见 `docs/local-models.md`「轻量翻译模型」）。新增模型在 `local_llm/mod.rs` 的登记表里写死大小与 SHA-256，下载前先过 `device.rs` 的设备评估，带不动的设备不出现入口；下载后按实测速度决定用不用，不够快就自动走在线。应用退出时必须先释放模型（`local_llm::shutdown`，否则 Metal 后端在退出时 abort）。构建需要 `cmake` 与 `libclang`；`llama-cpp-2` / `llama-cpp-sys-2` 版本固定，升级后重跑真实模型测试。Windows 必须静态 CRT（根目录 `.cargo/config.toml`），macOS 最低 10.15。发版前用与 CI 相同的 `tauri build` 验证，单跑 `cargo` 发现不了打包时才有的编译条件。Android 只在 K30 上验证过（约 12 token/秒）。
- **本机对话与离线语音（2026-11-14 用户要求，做法参照 `pocketpal-ai-zh`；2026-12-11 用户决定去掉 Kokoro）**：「AI 服务」里的「本机模型」是通义千问 Qwen3.5（0.8B / 2B / 4B 三档，`device::chat_tier` 按设备推荐一档，带不动的不提供下载），由 `services/ai.ts` 的 `chatStream` 转给 `localLlm.ts` 的 `localChat`。Kokoro 离线语音（sherpa-onnx）已从所有平台去掉，离线朗读只有本机语音：以前下载的语音包由 `src-tauri/src/legacy_kokoro.rs` 在启动时删除，保存的 `ttsEngine: 'local'` 由 `services/retiredKokoro.ts` 换成 `qwen`（设备提供本机语音时）或 `edge`；`build-android.mjs` 拒绝仍带 `libsherpa-onnx-c-api.so` / `libonnxruntime.so` 的 APK。带不动本机语音的设备（目前是 Linux 桌面、Intel Mac、Windows ARM64、配置不够的手机、iOS）不显示离线语音；在线语音失败时 App 报告失败、桌面改用系统语音，不再接着用离线语音读。界面按 `services/offlineVoices.ts` 列出音色，目录是 `services/localVoiceCore.ts` 的 `QWEN_VOICE_CATALOG`：Qwen3-TTS 官方 9 个预置音色（2026-12-11 用户决定「直接用音色原始数据」）加 20 个 CC0 社区音色（ExNihilus，10 种语言各一男一女，向量由 0.6B Base 从录音编出；2026-12-12 用户要求加入、试听后定去留；界面每种性别先列 3 个，点「更多音色」看其余），0.6B 把每个音色在官方 CustomVoice 模型里的说话人向量（`src-tauri/voices/qwen3-tts-0.6b-speakers.f32`，Apache-2.0）经 `qtts_set_speaker_embedding` 直接交给 Base 模型，1.7B 用同目录里官方音色合成的录音；默认音色是普通话女声 / 普通话男声（`zh_female` / `zh_male`，2026-12-12 用户要求），`female` / `male` 仍是 2.13 及以前的「女声」「男声」（用户要求保留，向量由 0.6B Base 从原来的录音编出）；读不好某种语言的音色遇到这种语言换成同性别里按目录次序第一个读得好的（`qwenVoiceFor`：普通话音色读英文换成「女声」「男声」，Sohee 读中文换成普通话女声）。送去离线语音的文字先经 `services/speechText.ts` 整理（数字、日期、单位读法，去脚注号，繁转简）。手机上的离线语音是 Qwen3-TTS 0.6B（`qwen3-tts-0.6b-q4`），不走绑定的 llama.cpp，而是走引擎库 libqtts（llama.cpp `a691b23` + `src-tauri/vendor/patches/qtts-llama-a691b23.patch` 的手写 NEON / AVX2 计算程序，`local_llm/qtts.rs` 运行时加载）：Android 的 `libqtts.so` 由 `scripts/build-qtts-android.mjs` 编出，不进 APK，随 0.6B 语音模型下载（`mod.rs` 的 `QTTS_ANDROID_ENGINE`，装过模型的旧用户查语音模型状态时在后台自动补下）；Windows x64 的 `qtts.dll` 与 Apple 芯片 Mac 的 `libqtts.dylib` 由 `scripts/build-qtts-desktop.mjs` 编出，经 `tauri build --config` 放进安装包（`release.yml`、`build-macos-signed.sh`），同一个 0.6B 也给带不动 1.7B 的电脑用（用 0.6B 的地方界面标「实验性功能」，见 `docs/local-models.md`「电脑上的 0.6B」）：一块拆成 4 组句子同步生成，K30 Pro 应用内实测 1.5–1.7 倍、发热后约 1.3 倍，所以分块用 `CHUNK_PROFILES.qwenPhone`（首块约 60 字、够分出几组 20 字以上的句子组，之后放大到 25–40 秒、至少 4 句；每块至少 20 字，见 `listenPlan.ts` 的 `MIN_CHUNK`；合成比播放慢时像在线视频那样缓冲，见 `listenPlayer.ts` 的 `PIPELINE.rebuffer`，低于 0.6 倍才改用在线），且只给有点积指令、4 个大核、6 GB 内存的手机。原来的 mtmd 那条路（1.7B 及同一套调用）在手机上只有播放速度的 0.14 倍，不要放开给手机。数据见 `docs/local-models.md`。
- **安卓后台听书（2026-11-13，红米用户反馈听书约五分钟中断）**：音频由 WebView 播放，系统并不知道应用在放声音；熄屏或切到后台几分钟后进程被冻结，定时器也被压到很低的频率。听书期间由前台服务 `ListenService`（`src-tauri/android/MainActivity.kt` 末尾，类型 `mediaPlayback`，播放中持唤醒锁）保住进程，原生层撤销 wry 对 WebView 的暂停并每 500ms 调 `window.__lightreadListenPump` 推进播放器（`services/audioQueue.ts` 的 `pumpListenTimers`）。阅读页经 `src/mobile/services/listenKeepAlive.ts` 上报播放 / 暂停 / 停止，离线语音提前缓存（不出声、后台合成）时上报 `caching`，同样持唤醒锁；新增会在后台出声或后台合成的功能要同样上报。耳机线控 / 蓝牙耳机 / 锁屏的媒体键（安卓 WebView 没有 `navigator.mediaSession`）由 `ListenService` 的原生 `MediaSession` 接收，经 `window.__lightreadMediaKey` 交给阅读页（`listenKeepAlive.ts` 的 `setListenMediaKeyHandler`），播放 / 暂停与桌面共用 `services/listenMediaKeys.ts` 的规则；会话的播放状态跟着上报的状态走，单击线控键才能正确切换。清单的权限与 `<service>` 由 `scripts/patch-android-project.mjs` 补。播放器里的等待一律用 `audioQueue.ts` 的 `sleep`，直接写 `setTimeout` 的等待在后台不会被推进。
- **打开时下载（2026-12-04，issue #31，见 `docs/sync.md`）**：WebDAV 同步书籍文件有两种下载方式（`settings.webdavFileDownload`，按设备，新安装默认 `onOpen`）。`onOpen` 时同步只建书目与封面，`BookMeta.cloudHash` 有值表示文件还在云端；打开书的唯一关口是 `router/index.ts` 的守卫（`services/bookDownload.ts` + `components/BookDownloadHost.vue`），下载完才进阅读页，阅读页不用关心文件在不在。新增打开书的入口必须走路由；新增要读书籍文件的功能（导出、转换、发送等）要考虑云端书目：`getBookFile` 会抛「还没下载」，`getBookFileRef` 返回 undefined。
- **wasm 实例崩溃后不能复用（2026-11-06）**：abort / trap 后实例状态不可信，之后任何文件都只会报 `memory access out of bounds`。PDFium 的处理在 `services/pdfium.ts`（`retireModule` + 打开重试一次），崩溃判定在 `services/wasmCrash.ts`；清理调用（`destroy` / `close`）放在 `finally` 里时必须自带 try，否则会盖掉回退路径。
- **样式档位（2026-10-26 用户确认收敛方案，见 `docs/design/style-convergence.md`）**：新写或改动的界面只用 `--fs-caption/small/body/subtitle/title/display`、`--fw-regular/medium/semibold`、`--radius-xs/sm/(默认)/lg/pill`、`--space-*`、`--shadow-1/2/3`，不写新的裸 px；`npm run check:style-tokens` 在发版 preflight 里只许裸值减少。桌面藏书页已按用户选定的「书桌」原型（B）改版：继续阅读卡含今日 / 本周、书单像标签页、书卡只有封面 + 短书名 + 「进度 · 作者」，操作收进「⋯」菜单（菜单项保留 `.action.*` 类名并始终在 DOM 里）；其余桌面页面按方案逐页替换。
- **样式只用语义令牌**（`--bg --card --surface-2 --text --text-2 --text-3 --border --brand --brand-light --danger --success …`），不要在组件里写裸色值。深色模式通过 `<html data-theme="dark">` 重定义令牌实现，由 `services/appearance.ts` 依据 `settings.appearance` (system/light/dark) 写入。
- 全局类 `.segmented` 是设置页等的分段控件；阅读器工具栏各自有 scoped 的 `.seg`，不要合并。
- 图标一律内联 SVG（`aria-hidden="true"`），不用 emoji 当图标；图标按钮必须有 `aria-label`/`title`。
- 触屏设备不依赖 hover：`@media (hover: none)` 下提供可点的替代（如 BookCard 的「更多」按钮）。
- 所有用户可见文案走 `t()`，中英两个字典同时加 key，放在对应分区（`// ---- 藏书 ----` 等）。App 构建用的是 `src/mobile/i18n/zh.ts`、`en.ts`（`src/mobile/overrides.json` 换掉桌面那份）：共享组件和服务的新文案四个字典都要加，否则 App 上直接显示 key。`npm run check:i18n-keys` 检查（发版关卡，已有缺口在 `scripts/i18n-keys-baseline.json`，只许减少）。
- UI / UX 需求先从全局检索同类入口，优先统一控件与交互；不只修反馈截图里的单点。应用内选择和确认使用 `AppSelect` / `AppModal` / `askConfirm`，不新增原生 `<select>` 或 `alert` / `confirm` / `prompt`。文件选择、权限和安装器属于系统能力。
- 全局排查不等于扩大改版范围。替换弹窗时保留所在页面原有布局与触发控件尺寸；未明确要求改版的页面不得顺带重排。藏书页手机端 (≤720px) 已按 2026-10-17 用户确认的原型改版：标题 + 今日 + 圆形「＋」/ 吸顶搜索 / 继续阅读卡 / 列表标题 (范围·排序·选择) / `BookCard compact` (封面只留进度条, 「⋯」在作者行, 长按进入选择) / 选择模式底部 4 项操作栏；添加、书卡操作、批量更多都走 `AppModal` 底部面板。论文 / 书源 / 阅读记录 / 设置的手机端 (≤720px) 按 2026-10-17 用户确认的原型改版：论文页为状态 + 标签筛选与列表行 (`services/paperState.ts`)；书源页按 2026-10-18 已确认原型修正为搜索范围选择窗口、公共书源／私人书库／个人书单分组，社区目录折叠；推荐书单按 2026-10-18 用户要求归入藏书 → 书单，放在个人书单下方，不再放在书源页；藏书的「书单」为页内列表，管理独立打开；设置页为账号卡 + 分组列表，二级页复用原分区并由 `?page=` 驱动。桌面布局保持原样，不要把手机改版带到桌面（桌面藏书页 2026-10-26 起按用户选定的「书桌」原型改版，见上方「样式档位」；那是桌面自己的设计，不是手机改版）。
- 手机文案按实际宽度检查换行；超过两行的界面说明逐项审阅，优先精简或按需展开。保留关键风险信息，不截断书籍正文、用户内容和必要错误详情。
- 横竖屏排版由 `services/adaptiveLayout.ts` + `readingViewport.ts` 统一计算，只读 `settings.readerPrefs` / `pdfPrefs` 生效值，不把自动值回写到保存设置。用户输入通过 `setReaderPreference` / `setPdfPreference` 标记显式选择（包括与默认值相同的选择）；手动项优先，旋转和窗口缩放不能覆盖。`layoutOverrides` 与偏好同步，旧存档按自定义值和修改记录迁移。
- 新增设置项：在 `SettingsState` + `defaults` 里加字段即可（load 时自动 merge）；改历史默认值才需递增 `SETTINGS_VERSION` 并写迁移。
- Vue 模板里 `v-for` 变量不要用 `t`（会遮蔽 i18n 函数）。
- 组件样式用 `<style scoped>`；需要覆盖主题的选择器写成 `:root[data-theme='dark'] .x`。

## 边界 / 不要做

- **e2e 依赖的选择器别改语义**：`getByRole('button', { name })`（分段控件按钮不要改成 `role="radio"`），`button[title="目录"]` 等 title 文案，`.book-card` `.booklist-action` `.booklist-chip` `.sidebar-update`（收起 ≤42px、悬停 ≥108px）、`text=书架还是空的` / `这个书单还是空的` 等文案 key。改动后跑一遍 `npm run e2e`。
- `PaperReaderView.vue` 仍有少量硬编码颜色（约 20 处十六进制色值，分布在全屏背景、页面底色、翻译对照与 BabelDOC 面板），深色主题下未完全适配；改这些面板前先看对应样式。
- Z-Library 等需要登录/验证的来源使用外部浏览器；优先接入免登录的公开搜索与下载（2026-10-03 用户要求）。不支持 KFX（见产品设计文档），不引入组件库 / Tailwind。
- 阅读正文主题 (`settings.reader.theme`) 与应用外观 (`settings.appearance`) 是两个设置项，不要把显式选择的正文主题绑到外观上；默认值 `auto` 例外，它经 `resolveReaderTheme()` 跟随外观在浅色/夜间间切换。
- 不要提交 `.env*`、`.corpus`、`dist`、`src-tauri/target`。

## 官网与固定下载链接（2026-11-01 用户要求）

- 官网 https://code.jiangshu.ai/LightRead/ 是对外唯一入口：GitHub 仓库 homepage、README、应用「关于」页与手册的「在网页上看」都指向它；以后 App 的说明页、帮助链接一律跳官网（地址集中在 `src/services/siteLinks.ts`）。页面同时写给人和 AI 看：JSON-LD、`llms.txt` / `llms-full.txt`、每章 `.md` 原文、sitemap。
- 源码 `site/index.html`（手写首页，读书气质 + 磨砂玻璃）+ `scripts/build-site.mjs`（把 `docs/manual` 等渲染成 `manual/*.html`、`docs/*.html`，输出 `site-dist/`）。`.github/workflows/pages.yml` 在 site / 手册 / 版本文件改动后发布到 GitHub Pages。新增站内文档要同时改 `build-site.mjs` 的 `PAGES` 与 `siteLinks.ts`（`npm run test:site-links` 校验）。
- 固定下载链接 `https://code.jiangshu.ai/LightRead/download/<windows|windows-arm64|mac|mac-intel|linux|linux-deb|linux-rpm|linux-arm64|linux-arm64-deb|linux-arm64-rpm|android>` 始终 302 到最新版（大陆访问自动走 CNB，`?mirror=cn|gitcode|github` 指定线路，`/download/latest.json` 给机器读），由 Cloudflare Worker `download-worker/`（路由 `code.jiangshu.ai/LightRead/download*`）提供，版本挑选复用 `src/services/aboutLinks.ts`，发版后无需改动。部署：`cd download-worker && CLOUDFLARE_API_TOKEN=$(cat ~/.config/tokenssh-ai/cloudflare-workers-token) npx wrangler deploy -c wrangler.jsonc`。

## 账号后端部署

- `cd sync-server && npx wrangler deploy -c wrangler.jsonc`（必须带 `-c`，否则会撞上根目录构建留下的 `.wrangler/deploy/config.json`）。用 `~/.config/tokenssh-ai/cloudflare-workers-token` 作 `CLOUDFLARE_API_TOKEN` 即可部署；它没有 D1 权限，改表结构要走 Cloudflare MCP 的 D1 query API。
- `DEV_EXPOSE_CODE` 只用于本地测试，**生产绝不能设**（否则任何人都能拿到任意邮箱的验证码）。

## 发版流程

### 全端共同更新

1. 开始前核对官方 `https://code.jiangshu.ai/LightRead/download/latest.json`、网页版和 TestFlight 公开测试组。按上表同步修改仓库里的桌面和 App 版本。每个端列出本次功能的验证结果，受平台限制的项目写明原因。
2. 用同一批源码准备候选目录。桌面十个安装包放在 `desktop/`，Android 正式签名 APK 与 iOS App Store 签名 IPA 放在 `app/`。单独构建网页 PWA（不设置 `TAURI_ENV_PLATFORM`），将 `dist/` 的静态文件放到 `web/`，排除本机部署配置 `wrangler.json`。在首次公开前运行 `npm run check:release:all -- <候选目录>`。它检查版本递增、各端包名、文件存在和网页版本。签名、校验和、真机验收及发布授权仍按下文执行。
3. 同批发布时，桌面和 App 两个 workflow 都可以传 `-f draft_only=true`，先完成全部检查并保留草稿。确认同一提交、相同版本、两边校验通过且安装包未变，再公开两份 Release（桌面设为 latest，App 用 `--latest=false`），分别触发 `mirror-gitcode.yml` 并为桌面触发 `distribute.yml`。
4. 获得发布授权后分别完成桌面 Release、Android Release、网页版部署及 iOS TestFlight 分发。发布后核对下载清单中全部十个桌面包和 APK，检查已部署网页入口的 `meta[name="lightread-version"]` 与实际“关于”版本，核实 TestFlight 公开测试组已包含目标版本且对外可测。分别报告各端用户可获得的版本和待办，不能用 APK 或上传成功代替 iOS 上线结果。

通用规则：
- 提交信息用 `release: vX.Y.Z`（桌面）或 `release: app-vX.Y.Z`（App），正文写用户可见变化、修复、验证与已知限制，作为 Release 说明。
- **Release 说明和提交信息不写内部开发细节（2026-11-22 用户要求）**：不提构建机、签名机、设备代号与内部流程（t9、MacAir、jiangshuMac、K30 真机、tmux、内部路径等）；验证写成读者能懂的结果，如「已在 Android / macOS 上验证」。
- **发版后图标不能出错（2026-11-22 用户要求，代码强制）**：app-v2.11.0 的 APK 和 2.11.0 及以前的 TestFlight 构建都带着 Tauri 默认图标发了出去，原因是 `gen/android`、`gen/apple` 不入库，`tauri android|ios init` 生成的是默认图标。现在 `build-android.mjs` / `build-ios.mjs` 每次打包都把 `src-tauri/icons/android`、`src-tauri/icons/ios` 整套覆盖进去，并逐字节核对；`check-release.mjs --apk`（本机和 `release-mobile.yml` 都跑）用 `verifyApkIcons` 核对 APK 里的启动器图标，不一致或缺失就拒绝发布。不要绕开这两个脚本打包，也不要删这项检查；换图标只改 `src-tauri/icons/`（`npx tauri icon <源图>`；iOS 图标必须是不透明的无圆角正方形，App Store 拒收带透明通道的，由 `node scripts/build-ios-icons.mjs` 从 `source/ios-icon.svg` 生成，`build-ios.mjs` 会拒绝带透明通道的图标）。桌面安装包直接取 `tauri.conf.json` 的 `bundle.icon`，发版后仍要看一眼安装包里的图标。
- **读者反馈过的问题沉淀为发版关卡（2026-11-23 用户要求）**：每修好一条读者反馈，在 `scripts/test-reader-feedback.mjs`（`npm run test:reader-feedback`）加一组用例，写明反馈日期和现象，并先确认用例在修复前失败。`release.yml`、`release-mobile.yml`、`build-android.mjs`、`build-ios.mjs`（TestFlight 上传不经过 workflow）都会先跑它，不过就不发版；原生部分另有 `cargo test --lib inbox`。用例不删不放宽；行为确实要改时，先问用户。
- **格式兼容语料是发版关卡（2026-11-23 用户要求）**：`scripts/format-corpus/manifest.json` 列各种格式的测试书（EPUB 2/3、kepub、MOBI/KF8/AZW/AZW3、TXT 的 UTF-8/GBK/Big5/UTF-16、HTML、MD、FB2/FBZ、CBZ/CBR、DjVu、各类 PDF），**只收公有领域 / 开放许可的书**（Gutenberg 镜像 gutenberg.pglaf.org、Standard Ebooks、Internet Archive、arXiv、pdf.js 测试集），不从 Z-Library 等影子图书馆取。书不进 git：`npm run corpus:fetch` 按 SHA-256 下载到 `~/.cache/lightread-format-corpus`（t9 已备好）；`npm run test:format-corpus` 在全新浏览器里逐本导入 → 看书卡书名 / 作者 / 封面 → 打开 → 正文、图片、目录、跳章，PDF / DjVu 看页数与首页是否画出内容，报告与失败截图在缓存目录 `report/`。`format-corpus.yml` 被 `release.yml`、`release-mobile.yml` 调用，`build-android.mjs`、`build-ios.mjs` 也先跑它。加书：在 manifest 写 url 与 expect，`node scripts/format-corpus/fetch.mjs --pin` 固定摘要；读者反馈打不开的文件，能找到同类公有领域样本或能派生（`derive`）出同样问题的，就加一本。已知问题写 `known`（修好后测试会提示删掉）；不为让关卡变绿而放宽 expect。
- 推送用 yzfly 账号（`gh auth switch -u yzfly`）。获得发版授权后才创建并推送 annotated tag；只整理发版规范的任务不推送、不发布。
- 仓库变量 `RELEASE_BUILD_MODE=manual`：推 tag 不自动构建，由下面的 `gh workflow run` 显式触发。
- 任一环节失败都保留草稿，修复后用同一 tag 重跑；workflow 只续建草稿，拒绝覆盖已公开版本，也不移动已有 tag。审核脚本取自本次 workflow 的固定 SHA，旧 tag 不必自带新版脚本。格式语料关卡里翻页与重新打开位置两项检查的脚本（`e2e-page-turn.mjs`、`e2e-reopen-position.mjs`）也取自 workflow 的提交：脚本误报在主干修好后，同一 tag 直接重跑（app-v2.16.0 就是这样过的）。

### 桌面 `vX.Y.Z`

1. 修改上表的桌面版本文件，执行 `node scripts/check-release.mjs --self-test` 和 `node scripts/check-release.mjs --platform desktop --tag vX.Y.Z`。
2. 在 t9 跑相关单测、`npm run build`、`npm run e2e` 及改动涉及的 e2e；Rust 变更跑对应 `cargo test`。
3. `git tag -a vX.Y.Z -m "vX.Y.Z"`、`git push origin main vX.Y.Z`，再 `gh workflow run release.yml --ref main -f tag=vX.Y.Z`。触发前先按下方说明上传 jiangshuMac 签好的两个 macOS DMG。`.github/workflows/release.yml`：preflight 校验版本与回归测试并建草稿 → Windows NSIS、Linux x64 / ARM64 的 AppImage、deb、rpm 构建上传，macOS DMG 签名与公证复核，Rust 1.87 最低版本检查 → publish 核对安装包齐全且**不含 APK**，生成并回验 `SHA256SUMS`，公开为 latest → GitCode 镜像。
4. 公开后核对下载链接、版本说明、`SHA256SUMS` 与桌面应用内更新。

**macOS 包在 jiangshuMac 上签名公证（2026-11-13 用户指定，issue #20；2026-12-12 用户补充：MacAir 一样可以签名）**：CI 不构建 macOS。只有链接器自带签名的包，浏览器下载后在 Apple 芯片 Mac 上报「已损坏」且无法放行；v2.10.1 及更早的包全都没签名（应用内更新下载的不带隔离标记，所以长期没暴露）。
- 证书 `Developer ID Application: YUANZHONG LIU (3HNKBKJ59V)` 在 jiangshuMac 登录钥匙串，公证用的 App Store Connect API 密钥与签名身份由该机 `~/.zshrc` 的 `APPLE_*` 环境变量提供；值不入仓库、不输出。
- 推 tag 后把该提交的源码同步到 jiangshuMac，在**桌面会话启动的 tmux** 里跑 `scripts/build-macos-signed.sh <输出目录>`（ssh 直接跑 codesign 拿不到私钥，报 `errSecInternalComponent`；`tmux new-session -d` 借已有 tmux 服务即可）。脚本打 arm64 / x64 两个 DMG，应用与 DMG 都公证并装订，逐项校验后才出包。
- jiangshuMac 连不上时在 MacAir 上做：签名钥匙串里也有同一张 Developer ID 证书，载入 `~/.config/apple-signing/env` 后把 `APPLE_SIGNING_IDENTITY` 改成 Developer ID（那份 env 默认是给 iOS 的 Apple Distribution），用 `keychain-pass` 解锁 `signing.keychain-db`，经 ssh 直接跑脚本即可（不需要 tmux）；源码与缓存放 `~/Agents/work/` 下（`XDG_CACHE_HOME`、`CARGO_TARGET_DIR` 指过去），MacAir 取 GitHub 不稳，可把打好补丁的引擎源码预先放进 `qtts-desktop/<提交>-<补丁摘要>/src` 并写 `src.patched`。MacAir 是有人在用的办公电脑：全程静音，不在它的桌面上开应用窗口做界面测试。
- 把两个 DMG 传回开发机，`gh release create vX.Y.Z --verify-tag --draft`（已有草稿则跳过）后 `gh release upload`，**再**触发 workflow；`macos-signed` job 在 GitHub 的 Mac 上带隔离标记复核签名、团队、公证票据、架构与版本，不过就不公开。
- `tauri.conf.json` 的 `signingIdentity: "-"` 是没有证书时的兜底（整包临时签名，首次打开要到「隐私与安全性」放行），正式包由环境变量里的 Developer ID 覆盖，不要删。强化运行时保持开启（公证要求）。

### App `app-vX.Y.Z`

1. 修改 `tauri.android.conf.json` / `tauri.ios.conf.json` 的版本，执行 `node scripts/check-release.mjs --platform android --tag app-vX.Y.Z`。
2. 在 t9 **只用 `npm run android:build`** 打包（`scripts/build-android.mjs`：正式构建并按体积优化、先 `:app:clean`、要求固定签名；手敲 `tauri android build` 会漏掉这些设置，app-v2.15.0 的 debug 包有 118MB）。对产物执行 `node scripts/check-release.mjs --platform android --tag app-vX.Y.Z --apk LightRead_app-vX.Y.Z_android_arm64.apk --cert <固定证书SHA256>`（`aapt` / `apksigner` 在 PATH 或经 `AAPT` / `APKSIGNER` 指定），校验包名、versionName、versionCode、仅 arm64-v8a、minSdk 24、targetSdk 36、签名证书、ZIP 布局与 `.so` 无 `.debug_*` 段，并生成 `.apk.json` 与 `.apk.sha256`。API 基线升级必须显式审查并更新检查脚本。
3. 手写 `LightRead_app-vX.Y.Z_android_arm64.apk.build.json`（`tag`、`commit`、`sha256`）并生成 `SHA256SUMS`；推送 tag，建 `app-vX.Y.Z` 草稿，**只**上传这五个文件（APK、`.apk.json`、`.apk.sha256`、`.apk.build.json`、`SHA256SUMS`）。再 `gh workflow run release-mobile.yml --ref main -f tag=app-vX.Y.Z`：复核源码提交、版本、身份、签名与 ZIP 布局后以 `latest=false` 公开，并镜像到 GitCode。
4. 真机验收用**验收包**：`LIGHTREAD_ANDROID_WEBVIEW_DEBUG=1 npm run android:build` 打出，与发布的包只差清单里的 `lightread.webview_debug` 标记（应用见到它才打开 WebView 远程调试；正式构建默认不开，K30 上经 DevTools 驱动的验收工具连不上）。验收包不能发布，`check-release.mjs --apk` 拒收；验收通过后去掉这个变量重打发布包，两个包的原生库应逐字节相同。真机记录 Android API、ABI、WebView 版本；用相同固定签名的前一版本覆盖升级，验证藏书 / 阅读进度 / 设置保留、离线启动、导入和阅读，以及点开下载 → 返回应用 → 版本检查。

### Android 身份与签名

- **发布的都是正式包，要小（2026-12-12 用户要求）**：`npm run android:build` 走 Tauri release 构建（Rust 按体积优化 + LTO + 去符号表，R8 精简 dex，原生库在 APK 里压缩存放），`check-release.mjs` 拒收 debuggable 的 APK。应用身份仍是 `com.yzfly.lightread.debug`（release 构建由 `patch-android-project.mjs` 加同样的后缀并用固定签名）；不能去掉 `.debug` 或替换证书，否则装着的轻阅不能覆盖升级。大而可选的部分不进 APK、用到时下载：阅读字体走字体目录（`src/mobile/data/font-catalog.json`，先 GitCode、不通时换 R2 `lightread-assets/fonts/` 上的同一份；加字体或换版本后跑 `node scripts/publish-font-mirrors.mjs` 上传并回写 `mirrors`），手机本机语音引擎 `libqtts.so` 随语音模型下载（R2 `lightread-assets/engines/qtts-android/<提交>-<补丁摘要>/`，补丁变了先 `node scripts/build-qtts-android.mjs --publish`，否则打包脚本拒绝）。**PDF 阅读组件（MuPDF、PDFium）随包，不做按需下载（2026-12-12 用户决定）**；现在的安装包约 21 MB。
- 固定密钥 `~/.config/lightread/signing/lightread-android.jks`，本机备份 `~/.local/share/lightread/signing-backup/lightread-android.jks`，异地备份 R2 私有桶 `yzfly-signing-backup/lightread/lightread-android.jks`（恢复方法见同目录 README.txt）。别名 `androiddebugkey`，store / key password 均为 `android`；GitHub secret `ANDROID_KEYSTORE_B64` 与变量 `ANDROID_CERT_SHA256` 已配置。公开证书 SHA256：`56103db2e518cf800db66d148d45f886e93c12b1afc8944ec668713636c7bada`。不要覆盖密钥文件、复用其他项目签名、提交密钥或打印 secret。
- v1.4.0 之前的 APK 用过 CI 临时密钥，无法承诺跨这些版本覆盖升级。历史用户按 README 的 Android 备份 / 恢复说明迁移；签名不一致时只做经授权的数据迁移，不得默默卸载旧应用、清空数据，也不能用卸载重装充当覆盖升级验收。

### 镜像与保留

- **国内先 CNB，再 GitCode，最后 GitHub（2026-12-26 用户要求，见 `docs/cnb-mirror.md`）**：GitHub Release 公开后在本机运行 `scripts/mirror-cn.sh vX.Y.Z app-vX.Y.Z`，同时传 CNB（`langgpt/LightRead`，本机 `cnb` CLI 已登录）和 GitCode，都逐个回下载校验、可重复执行。CNB 额度用完时下载会怎样官方没写明，所以 `download-worker` 跳转前实际取文件的第一个字节，应用按报错 / 卡住 / 过慢换源，不要改成只认某个错误码。换源规则改动后要重新部署 `download-worker`。CNB 拒绝带 `Origin` 的请求，应用请求它时去掉这个头。
- **GitCode**（`langgpt/LightRead`，GitCode 没有 yzfly 用户；应用内 `MIRROR_REPO` 指向它；上面的 `tts-models` Release 只给已发布的旧版本下载 Kokoro 语音包，新代码不再引用，旧版本没人用之前保留）：公开后由 `mirror-gitcode` job 同步，逐个回下载校验 SHA-256，`SHA256SUMS` 最后上传；更新器只采用带 `SHA256SUMS` 的镜像版本。未配置 secret `GITCODE_TOKEN` 时（当前就是这样），release workflow 结束后**直接**在本机运行 `scripts/mirror-gitcode-cli.sh <tag>`（幂等）：本机 GitCode CLI 已登录 langgpt（`~/.config/gc/auth.json`），缺 tag 时脚本自己推送，不需要再找令牌、查 jiangshu-infra 或等 pull 镜像。桌面和 App 各保留最新版。镜像校验完成后，脚本只列出旧版。清理 GitCode 旧安装包一律通过 MacAir 的 Ego Browser 操作，按完整标签核对后只删旧发行版，保留 Git 标签、字体和语音资源。镜像失败不影响 GitHub Release，不要把镜像变成 publish 的前置条件。详见 `docs/gitcode-mirror.md`。
- **包管理器**（winget `yzfly.LightRead`、Homebrew `lightread`、AUR `lightread-bin`、Flathub `io.github.yzfly.LightRead`）：清单在 `packaging/`，桌面版公开后 `distribute.yml` 用 `packaging/bump.mjs` 换到新版本并推给各渠道，没配 secret 的渠道跳过；只推 GitHub latest。首次上架要主人手动做，步骤与 secret 见 `docs/distribution.md`。Flatpak 构建设 `LIGHTREAD_DISTRIBUTION=flatpak`（前端 `updatesManagedBy()`，不检查更新）并用 Cargo 特性 `portal-dialog`（对话框走 xdg-desktop-portal，清单不申请文件系统权限）；新增更新入口或文件选择时两种构建都要考虑。
- **GitHub**（2026-10-05 用户定）：每条线保留最新版与各小版本的最后一版，其余 Release 删除，git tag 保留。
