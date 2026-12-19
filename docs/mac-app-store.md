# Mac App Store 版

Mac App Store（MAS）版是桌面版的另一种构建：同一份代码，开沙盒，去掉审核不收或沙盒里用不了的功能，出签名的 `.pkg` 传 App Store Connect。Developer ID 签名公证的 DMG（`scripts/build-macos-signed.sh`）照旧发，两条线互不影响。iOS 与中国大陆区这次不上（2026-12-18 用户决定）。

## 分支

商店版代码只在长期分支 **`store/mas`** 上，不合进 `main`（2026-12-18 用户决定）。`main` 照常开发和发版；`store/mas` = `main` + 商店版的改动，每次发版后把 `main` 合并进来。商店包只从 `store/mas` 打。

- 只合并，不变基、不强推：`store/mas` 的历史一直往前走，冲突在合并提交里解决一次。
- 商店版自己的修改直接提交到 `store/mas`（或开 PR 到 `store/mas`）。改的是两边共用的代码、普通版也该有的，先进 `main`，再随同步进来。
- `mas-check.yml` 在 `store/mas` 的推送和指向它的 PR 上运行。

### 每次发版后的同步

`sync-store-mas.yml` 把发版的那个提交合并进 `store/mas`：

1. 没有冲突：直接推送合并提交，再跑 `mas-check`（Actions 自己的推送不会触发推送事件，所以由它显式调用）。
2. 有冲突：`store/mas` 不动；发版提交推成 `sync/store-mas-<版本>` 分支，开 PR 到 `store/mas`，打标签 `store-mas-sync`。仓库没允许 Actions 开 PR 时（设置 → Actions → General →「Allow GitHub Actions to create and approve pull requests」），改开同标签的 issue，附开 PR 的链接。
3. 解决冲突：`git switch store/mas && git pull && git merge origin/sync/store-mas-<版本>`，解决后跑 `npm run test:mas`，推送 `store/mas`（不强推），关掉 PR / issue，删掉 sync 分支。

触发：release 发布或推 `v*` / `app-v*` tag 时自动运行。GitHub 只运行默认分支上的 workflow 文件，所以 `sync-store-mas.yml` 在 `main` 上也有一份（只这一个文件，不含商店版代码，2026-12-18 用户同意），两份内容保持一致。要手动补一次：

```bash
gh workflow run sync-store-mas.yml -R yzfly/LightRead -f source=vX.Y.Z
```

## 和 DMG 版的差别

构建开关只有一个：前端 `LIGHTREAD_DISTRIBUTION=mas`（常量 `__APP_DISTRIBUTION__`，读它用 `src/services/distribution.ts`），Rust `--features mas`。两者都由 `scripts/build-macos-mas.mjs` 设好，不要按运行时有没有沙盒判断。

| 功能 | MAS 版 | 位置 |
| --- | --- | --- |
| Edge 在线朗读 | 不编译、不显示；默认系统语音，存着的 `edge` 换成系统语音，本机语音没准备好时也用系统语音（2026-12-18 用户决定） | `edge_tts.rs`、`distribution.ts` 的 `edgeTtsOffered`、`retiredKokoro.ts`、`tts.ts` |
| 应用内更新 | 不编译下载命令，不检查更新，设置页写「通过 Mac App Store 更新」，关于页不列各平台安装包 | `app_update.rs`、`updater.ts` 的 `updatesManagedBy`、`AboutLinks.vue` |
| 论文 Agent（本机 Claude Code / Codex / pi） | 不编译，阅读页没有入口；走 HTTP 的 AI 服务照常 | `agent/`、`paperAgent.ts` |
| BabelDOC 整本翻译 | 不编译，没有入口 | `babeldoc.rs`、`babeldoc.ts` |
| 摸鱼模式 | 没有入口：半透明窗口要用私有 API（`macOSPrivateApi`），审核不收 | `stealth.ts` 的 `stealthSupported` |
| 影子图书馆书源 | 不提供（和 iOS 一样） | `webBookSources.ts` |
| 书库位置 | 固定在沙盒容器里，设置页没有「更改位置」，存着的位置不用 | `storage/types.ts` 的 `getLibraryRoot` |
| Calibre 书库 | 每次运行在对话框里选一次，重启后要重选 | `App.vue` |
| 文件权限 | 只启用 `capabilities/mas.json`：默认那份去掉 `$HOME/**`、`/Volumes/**` 和打开本机路径 | `tauri.mas.conf.json` |

书库和 Calibre 选了「固定在容器里 / 每次重选」，没有做 security-scoped bookmark：改动小，沙盒里一定能用。用户在打开面板里选的文件和文件夹、拖进来的文件、Finder 里「用轻阅打开」的文件，系统都会在这次运行期间放行，导入是复制进书库，不受影响。要记住容器外的文件夹时，再用书签（Rust 调 `NSURL bookmarkDataWithOptions:` 存书签，启动时 `startAccessingSecurityScopedResource`），并给 entitlements 加 `com.apple.security.files.bookmarks.app-scope`。

## 文件

```
src-tauri/tauri.mas.conf.json     覆盖配置: macOSPrivateApi=false、窗口不透明、只用 mas capability、
                                  entitlements / Info.mas.plist / 隐私清单
src-tauri/capabilities/mas.json   MAS 版的权限 (default.json 的子集; 普通构建两份都加载, 并集不变)
src-tauri/Entitlements.mas.plist  沙盒、出站网络、用户选择的文件读写; 应用与团队标识要和描述文件一致
src-tauri/Info.mas.plist          ITSAppUsesNonExemptEncryption=false
src-tauri/PrivacyInfo.xcprivacy   隐私清单, 放进 Contents/Resources; 改联网或收集数据的功能时同步 docs/privacy.md 与 ASC 问卷
scripts/build-macos-mas.mjs       打包入口 (只在 Mac 上跑)
scripts/mas-build-core.mjs        打包脚本的纯函数, scripts/test-mas-build.mjs 测 (npm run test:mas)
.github/workflows/mas-check.yml   store/mas 的推送与 PR 上, 在 GitHub 的 Mac 上打一次不签名的 MAS 包, 在沙盒里启动 20 秒
.github/workflows/sync-store-mas.yml  发版后把 main 合并进 store/mas (见「分支」)
```

`tauri.conf.json` 的 `macOSPrivateApi` 和 Cargo.toml 里 tauri 的 `macos-private-api` 特性留给 DMG 版。tauri-build 逐字核对这两处，Cargo 特性关不掉依赖的特性，所以打包脚本在构建期间临时从 Cargo.toml 去掉它，结束后还原。

## 打包

在 MacAir 上，检出 `store/mas`（签名钥匙串先解锁，见 jiangshu-infra `reports/macos-signing.md`）：

```bash
export MAS_APP_IDENTITY="Apple Distribution: …"                 # iOS 在用的那张
export MAS_INSTALLER_IDENTITY="3rd Party Mac Developer Installer: …"   # 新建的 Mac Installer Distribution
export MAS_PROVISION_PROFILE=~/…/LightRead_Mac_App_Store.provisionprofile
node scripts/build-macos-mas.mjs --out ~/out            # 出包并核对
node scripts/build-macos-mas.mjs --out ~/out --upload   # 另要 APPLE_API_KEY / APPLE_API_ISSUER / APPLE_API_KEY_PATH（在 ~/.config/apple-signing/env）
```

脚本先跑读者反馈、文案、格式语料三个关卡（和 `build-ios.mjs` 一样），编本机语音引擎库，再 `tauri build --bundles app --features mas` 出 universal 包。出 `.pkg` 前核对：包名、版本、构建号、隐私清单、描述文件、主程序架构、主程序里没有 Edge 的地址、签名、entitlements 只有上面那几项、包里每个 Mach-O 都是本团队签名。上传前先 `altool --validate-app`。

- 构建号（`CFBundleVersion`）默认取当前时间的分钟数，每次都比上次大；要指定用 `--build-number`。版本号跟桌面的 `tauri.conf.json`。
- 本机语音引擎库 `libqtts.dylib` 只有 Apple 芯片版，universal 包里 Intel 那一半不加载它。2.15.0 的 universal 包带着它通过了 `altool --validate-app`；万一以后被拒，用 `--arch arm64` 只出 Apple 芯片版（最低 macOS 11）。
- 不签名的检查构建：`node scripts/build-macos-mas.mjs --unsigned --arch arm64 --skip-qtts --skip-gates --launch-check`，CI 就跑这个。

## 账号侧（2026-12-18 已完成）

- 签名钥匙串里有 Apple Distribution（签应用）和 3rd Party Mac Developer Installer（签 `.pkg`，2027-12-19 到期）。
- macOS 描述文件「LightRead Mac App Store」：MacAir `~/.config/apple-signing/mas/LightRead_Mac_App_Store.provisionprofile`（2027-11-14 到期）。
- App Store Connect 的「轻阅 LightRead」（6834682317）已加 macOS 平台，销售地区不含中国大陆。

## 上传记录

| 构建 | 日期 | 结果 |
| --- | --- | --- |
| 2.15.0 (29960685)，universal，`store/mas` @ 564c243 | 2026-12-18 | `altool --validate-app` 通过（只有 arm64 的 `libqtts.dylib` 也接受）；上传成功，ASC 里状态 VALID；没有提交审核 |
| 2.15.0 (29961052)，universal，`store/mas` @ c619b26 | 2026-12-19 | 带 PDF 取文字的修复 (#40)；校验与上传成功，ASC 里状态 VALID，已换到 2.15.0 版本上；没有提交审核 |
| 2.15.0 (29961139)，universal，`store/mas` @ d2724ab | 2026-12-19 | 隐私清单改成与 App 隐私问卷一致；校验与上传成功，状态 VALID，2.15.0 版本现在挂的是这个构建；没有提交审核 |

## 沙盒验收（2026-12-18，MacAir）

商店签名的包（Apple Distribution + 发布用描述文件）不能在本机直接打开，只能从 App Store / TestFlight 装。所以用同一份 `store/mas` 出一个**验收包**：bundle id 换成 `com.yzfly.lightread.mastest`（单独的沙盒容器，碰不到装着的轻阅），带模拟器验收的遥控通道（`LIGHTREAD_E2E_DRIVER`，见 docs/testing/ios-simulator.md），用同一团队的 Developer ID 签名、开同样的沙盒权限（去掉描述文件那两项）。团队相同，所以加载 `libqtts.dylib` 的库校验与商店包一致。遥控端是 `scripts/ios-sim/driver-server.mjs`；WebDAV 用 `scripts/e2e-sync.mjs` 里那个最小服务。窗口要真的显示出来：用 `open -j` / `open -g` 藏在后面时 WebKit 会冻结定时器，遥控通道收不到脚本。验收包不能上传，用完删掉应用和容器。

| 项 | 结果 |
| --- | --- |
| 在沙盒里启动 | 通过：建了容器，诊断日志写在容器里 |
| 沙盒挡住容器外的路径 | 通过：直接读容器外的 Calibre `metadata.db` 报「unable to open database file」；导入命令对容器外路径报 access denied |
| 商店版不带的命令 | 通过：`edge_tts_synthesize`、`agent_engine_status`、`update_finish` 都是「Command … not found」 |
| Finder「用轻阅打开」（`open -a`） | 通过：两本容器外的 EPUB 复制进容器里的书库，阅读页打开并排版（486 页） |
| 第二次打开 | 通过：`open -a` 交给已经运行的那个，不起第二个进程 |
| 出站网络 | 通过：本机 WebDAV 与 `https://code.jiangshu.ai` 都能连 |
| WebDAV 同步 | 通过：上传 2 本书、封面与设备记录 |
| 本机语音 0.6B | 通过：两个模型文件（约 760 MB）下载进容器；从 `Contents/Frameworks` 加载 `libqtts.dylib`，2.2 秒语音 0.9 秒合成完（只合成成 WAV，没有播放） |
| 选文件 / 选文件夹导入、拖放导入、Calibre（在对话框里选书库）、导出 | **没验证**：要在系统对话框里点选或真的拖动，遥控通道做不到 |
| 账号同步、系统语音朗读、本机语音 1.7B、PDF | **没验证** |

## 提交审核前还差

- App Store Connect 里 macOS 的版本号还是「1.0」：改成 2.15.0，才能选上这个构建。
- 价格（免费）、App 隐私问卷（按 `PrivacyInfo.xcprivacy`）、年龄分级、出口合规（选豁免）、Mac 截图、描述与关键词、审核备注与演示账号。
- 在真机上补上表里没验证的几项：可以把这个构建加进 TestFlight 内部测试，从 TestFlight 装到 Mac 上点一遍（装的是真正的商店签名包）。

## 要在 Mac 上验证

- 用 Xcode 的隐私报告核对 `PrivacyInfo.xcprivacy` 的 UserDefaults 一项。
- 本机字体：沙盒里读不到 `~/Library/Fonts`，只列系统字体，确认能接受。
