# Mac App Store 版

Mac App Store（MAS）版是桌面版的另一种构建：同一份代码，开沙盒，去掉审核不收或沙盒里用不了的功能，出签名的 `.pkg` 传 App Store Connect。Developer ID 签名公证的 DMG（`scripts/build-macos-signed.sh`）照旧发，两条线互不影响。iOS 与中国大陆区这次不上（2026-12-18 用户决定）。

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
.github/workflows/mas-check.yml   PR 上在 GitHub 的 Mac 上打一次不签名的 MAS 包, 在沙盒里启动 20 秒
```

`tauri.conf.json` 的 `macOSPrivateApi` 和 Cargo.toml 里 tauri 的 `macos-private-api` 特性留给 DMG 版。tauri-build 逐字核对这两处，Cargo 特性关不掉依赖的特性，所以打包脚本在构建期间临时从 Cargo.toml 去掉它，结束后还原。

## 打包

在 MacAir 上（签名钥匙串先解锁，见 jiangshu-infra `reports/macos-signing.md`）：

```bash
export MAS_APP_IDENTITY="Apple Distribution: …"                 # iOS 在用的那张
export MAS_INSTALLER_IDENTITY="3rd Party Mac Developer Installer: …"   # 新建的 Mac Installer Distribution
export MAS_PROVISION_PROFILE=~/…/LightRead_Mac_App_Store.provisionprofile
node scripts/build-macos-mas.mjs --out ~/out            # 出包并核对
node scripts/build-macos-mas.mjs --out ~/out --upload   # 另要 APPLE_API_KEY / APPLE_API_ISSUER / APPLE_API_KEY_PATH
```

脚本先跑读者反馈、文案、格式语料三个关卡（和 `build-ios.mjs` 一样），编本机语音引擎库，再 `tauri build --bundles app --features mas` 出 universal 包。出 `.pkg` 前核对：包名、版本、构建号、隐私清单、描述文件、主程序架构、主程序里没有 Edge 的地址、签名、entitlements 只有上面那几项、包里每个 Mach-O 都是本团队签名。上传前先 `altool --validate-app`。

- 构建号（`CFBundleVersion`）默认取当前时间的分钟数，每次都比上次大；要指定用 `--build-number`。版本号跟桌面的 `tauri.conf.json`。
- 本机语音引擎库 `libqtts.dylib` 只有 Apple 芯片版，universal 包里 Intel 那一半不加载它。App Store 若拒收只有 arm64 的库，用 `--arch arm64` 先只出 Apple 芯片版（最低 macOS 11）。
- 不签名的检查构建：`node scripts/build-macos-mas.mjs --unsigned --arch arm64 --skip-qtts --skip-gates --launch-check`，CI 就跑这个。

## 主人要做的

1. 开发者网站新建 **Mac Installer Distribution** 证书（CSR 在 MacAir 上生成，导入签名钥匙串）。
2. 确认 App ID `com.yzfly.lightread` 勾了 macOS；新建 **Mac App Store Connect** 类型的 macOS 描述文件（选 Apple Distribution 证书），放到 MacAir。
3. App Store Connect 的「轻阅 LightRead」加 **macOS 平台**；上架地区先不选中国大陆；隐私问卷按 `PrivacyInfo.xcprivacy` 填。

## 要在 Mac 上验证

- 签名包能过 `altool --validate-app`，包括只有 arm64 的 `libqtts.dylib`。
- 沙盒里：选文件导入、选文件夹导入、拖放导入、Finder「用轻阅打开」、各格式阅读与 PDF、WebDAV 与账号同步、导出、Calibre 书库（重启后重选）。
- 本机模型下载与本机语音、系统语音朗读。
- 第二次从 Finder 打开时回到已有窗口（`tauri-plugin-single-instance` 在沙盒里的表现没核实）。
- 用 Xcode 的隐私报告核对 `PrivacyInfo.xcprivacy` 的 UserDefaults 一项。
- 本机字体：沙盒里读不到 `~/Library/Fonts`，只列系统字体，确认能接受。
