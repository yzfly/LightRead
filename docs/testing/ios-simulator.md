# iOS 模拟器验收

没有 iPhone 时的验收办法：在装了 Xcode 的 Mac 上把 App 装进 iOS 模拟器，用遥控通道按元素操作，用 `simctl` 截图。
整体设计与真机才能验证的项目见 [iOS 版设计](../plans/ios-app.md)。

## 环境（一次性）

- Xcode（含 iOS 模拟器运行时：`xcodebuild -downloadPlatform iOS`）、`brew install xcodegen cocoapods`、`rustup target add aarch64-apple-ios aarch64-apple-ios-sim`。
- Xcode 27 起还要 `rustup component add llvm-tools`：真机（release）构建里 Swift 包导出的符号要靠它改回全局，缺了会在链接时报 `Undefined symbols: _register_plugin …`（`build-ios.mjs` 打真机包前会先检查）；`Cargo.lock` 里的 swift-rs 不能低于 1.0.9。
- `xcode-select -p` 仍指向命令行工具也能构建：`scripts/build-ios.mjs` 会把构建指到 `/Applications/Xcode.app`；`simctl` 命令前自己加 `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`。
- 首次构建要从 GitHub 拉 Swift 依赖，连不上时给构建命令设 `https_proxy`。
- 模拟器包不需要签名和开发者账号。

在 MacAir 的 `~/Agents/work/` 下使用独立构建目录。用 `xcrun --sdk iphonesimulator --show-sdk-version` 与 `xcrun simctl list runtimes` 对照 SDK 和可用运行时。更新 Xcode 后，如果 Tauri 报 Simulator SDK 未安装，用 `xcodebuild -downloadPlatform iOS` 安装匹配的运行时。

## 构建

```bash
npm ci
npm run ios:sim                                   # 普通模拟器包
npm run ios:sim -- --driver http://127.0.0.1:4599 # 带遥控通道, 只用于验收
npm run ios:sim -- --fresh                        # 改了 tauri.ios.conf.json 后重新生成 gen/apple
npm run ios:ipa                                   # 未签名真机包 (release), 见文末「没有开发者账号时的真机包」
```

产物：`src-tauri/gen/apple/build/arm64-sim/LightRead.app`。`gen/apple` 不入库，iOS 专属内容在三处：

| 位置 | 内容 |
|---|---|
| `src-tauri/tauri.ios.conf.json` | 版本、最低系统版本（iOS 15）、文档类型（「用轻阅打开」，iOS 只认类型标识，不能沿用桌面按扩展名写的那份） |
| `src-tauri/Info.ios.plist` | 后台音频、相册「添加」权限说明、外部文件先拷进 `Documents/Inbox` 再交给应用 |
| `src-tauri/plugins/ios-shell/` | Swift 原生壳：状态栏深浅、沉浸、常亮、划词菜单、分享、存相册、触感 |

## iOS 27 启动回归

2026-12-21，App Review 和 TestFlight 反馈打开即闪退。iOS 27 的 UIKit 在创建首个场景时终止了旧版，崩溃栈顶为 `UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption`。只验证 iOS 26 无法发现该问题。Tao 0.35.3 读取 `UIApplicationSupportsMultipleScenes` 决定是否注册代理。`LightReadWindowScene` 在首次激活时将连接参数中的文件交给该代理。升级 Tao 后需要检查它是否已自行转发首个场景的文件，避免重复导入。

在 Mac 上用普通模拟器包测试，无需遥控通道。脚本创建临时模拟器，检查启动进程、书库初始化、冷启动打开 EPUB、运行中打开 TXT 和重启后的书库，退出时删除本次创建的设备。运行时标识与机型可从 `xcrun simctl list` 选择。

```bash
npm run corpus:fetch
npm run ios:sim -- --fresh --release
bash scripts/ios-sim/check-launch.sh com.apple.CoreSimulator.SimRuntime.iOS-27-3
bash scripts/ios-sim/check-launch.sh com.apple.CoreSimulator.SimRuntime.iOS-26-5
```

启动检查必须用 `--release`。2.17.0 到 2.24.0 的 TestFlight 构建启动即闪退，调试包全部正常：Tao 0.35.3 把场景配置交给 UIKit 时返回了已经释放的对象，只有优化构建会读到失效内存（tauri-apps/tao#1245）。仓库用 `src-tauri/vendor/tao` 里打了补丁的 Tao，Tauri 升到带 Tao 0.37 的版本后移除。2026-12-25 打补丁后的优化构建在 iOS 26.5 和 27.3 模拟器上全部通过启动检查。

提交审核前还需在最新系统的实体设备上验证 TestFlight 构建，覆盖全新安装、覆盖升级和从“文件”打开书籍。

## 运行与遥控

```bash
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
xcrun simctl list devices available            # 选一台, 记下 UDID
xcrun simctl boot <UDID> && xcrun simctl bootstatus <UDID>
node scripts/ios-sim/driver-server.mjs 4599 <样书目录> &
xcrun simctl install <UDID> src-tauri/gen/apple/build/arm64-sim/LightRead.app
xcrun simctl launch <UDID> com.yzfly.lightread
curl -X POST --data-binary 'return h.summary()' http://127.0.0.1:4599/run
xcrun simctl io <UDID> screenshot shot.png
```

`/run` 的正文是一段脚本，在应用页面里执行，返回值以 JSON 回来。可用的 `h`：

| 方法 | 作用 |
|---|---|
| `h.summary()` | 路由、视口、主题、可见按钮文字 |
| `h.click(选择器或可见文字)` | 等元素出现后点击 |
| `h.tap(x, y)` | 指针事件轻点（阅读页轻点分区用这个） |
| `h.importBook(文件名)` | 从样书目录取文件，经书架的文件选择框导入 |
| `h.wait(探测函数, 超时)` / `h.sleep(ms)` / `h.q(选择器)` / `h.byText(文字)` | 等待与查找 |

原生壳可以直接调：`window.__TAURI_INTERNALS__.invoke('ios_shell', { command: 'setImmersive', args: { on: true } })`。
同一个遥控端同时只连一台模拟器（两台都在取任务时结果会串）。分享面板等原生界面只能截图看，关不掉时重启应用。

遥控通道能执行任意脚本：只有设了 `LIGHTREAD_E2E_DRIVER` 的构建才带（`vite.config.ts` 的 `__E2E_DRIVER__`），`scripts/check-release.mjs` 发版时拒绝这个环境变量。

## 2026-11-11 首轮结果

iPhone 17 与 iPad Air 11 英寸模拟器（iOS 26.5），样书：《The Republic》EPUB、《紅樓夢》EPUB（Project Gutenberg）、arXiv 论文 PDF。

| 项 | 结果 |
|---|---|
| 启动、书架、底部标签栏、安全区 | 通过 |
| 导入 EPUB / PDF（原生分块写入、SQLite、封面） | 通过 |
| EPUB 阅读：竖屏滚动、工具栏、目录、排版面板、进度恢复 | 通过 |
| PDF 重排与原版（MuPDF wasm） | 通过 |
| 夜间正文 + 状态栏图标变浅，退出后恢复 | 通过（修了两个问题，见下） |
| 沉浸：隐藏状态栏 | 通过（直接调原生壳） |
| 系统分享面板 | 通过（直接调原生壳） |
| 重装后藏书与进度保留 | 通过 |
| 设置页显示「iOS 版」，不提示 APK 更新 | 通过 |
| iPad 布局（平板图标栏） | 通过 |
| 「用轻阅打开」：系统交来 EPUB → 入库并直接打开 → Inbox 副本删除 | 通过（`simctl openurl file://…/Documents/Inbox/x.epub`；系统分享面板里是否列出轻阅要真机看） |

顺带发现并修掉的问题（前两项 Android 也受影响）：

1. App 的夜间主题下，自带 `body { color: black }` 的书（Project Gutenberg）是黑底黑字。桌面早已修过，App 的 `readerTheme.ts` 漏了。
2. 应用浅色 + 正文夜间时，书页底色是纯黑，与上下安全区颜色接不上（iframe 与宿主 `color-scheme` 不一致时浏览器垫的不透明底）。
3. 网络权限 `http://**` 不包含带端口的地址，自建书库用 `http://192.168.x.x:8080` 这类地址会被原生层拒绝；已补 `http://*:*`、`https://*:*`。

还没做的：

- 经界面触发的存相册、划词菜单抑制、左缘右滑返回（手势需要触摸输入，遥控通道模拟不了）。
- 听书（模拟器里无法判断后台与锁屏行为）、同步、书源、互传。
- 内容进程被系统回收后的恢复：Tauri 运行时自带（进程终止即重新加载页面，进度靠已有的持久化恢复），没有在模拟器里专门触发验证。

桌面与 Android 回归（t9，经 MacAir 中转）：`cargo test --lib`（`ios_shell`、`ipc_contract`、Inbox 路径）、桌面 `npm run build`、`npm run e2e`、`cargo check --target aarch64-linux-android`、App 前端构建均通过；普通构建产物里没有遥控通道代码。Android 没有重新出 APK，也没有上 K30。

## 自签用 IPA 和 TestFlight

`npm run ios:appstore -- --upload` 将签名版上传到 Apple，并从同一次真机归档另做一份自签包。只需自签包时运行 `npm run ios:ipa`。自签包与校验清单位于 `src-tauri/gen/apple/build/resign/<版本>/`，只取 `LightRead_<版本>_ios_resign.ipa` 和 `SHA256SUMS`。不要上传描述文件、签名证书、私钥或 App Store 导出包。

发布时为已授权的同一版本建立独立 `ios-vX.Y.Z` 标签，指向对应的 `app-vX.Y.Z` 源码提交。核对包内版本、设备平台、签名状态和校验清单后，在 GitHub 上以 `--latest=false` 发布，说明需要用户自行签名，并运行 `scripts/mirror-cn.sh ios-vX.Y.Z`。保持安卓发布的 5 个附件及桌面 latest 不变。分别验证固定链接 [IPA](https://code.jiangshu.ai/LightRead/download/ipa) 和 [TestFlight](https://code.jiangshu.ai/LightRead/download/ios)。

安装和升级注意事项见[安装指南](../installation.md#ios-ipa)。分别记录实机签名安装、首次启动、续签与书库保留情况；下载校验或模拟器结果不能替代这些检查。
