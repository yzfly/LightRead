# 安装、升级与常见问题

[返回项目首页](../README.md) · [完整使用手册](manual/README.md)

## 下载与安装

打开[官网下载区](https://code.jiangshu.ai/LightRead/#download)，点击对应设备和架构即可下载。也可以在 [CNB](https://cnb.cool/langgpt/LightRead/-/releases) 或 [GitHub](https://github.com/yzfly/LightRead/releases) 选择版本。

文件名中的 `x.y.z` 是版本号，例如 `1.1.1`。

| 你的设备 | 应下载的文件 | 说明 |
|---|---|---|
| Mac，Apple M 系列芯片 | `LightRead_x.y.z_aarch64.dmg` | Apple Silicon 版 |
| Mac，Intel 处理器 | `LightRead_x.y.z_x64.dmg` | Intel 版 |
| Windows 10 / 11，Intel / AMD x64 | `LightRead_x.y.z_x64-setup.exe` | x64 安装程序 |
| Windows，ARM64 | `LightRead_x.y.z_arm64-installer.exe` | ARM64 原生安装程序 |
| Ubuntu / Debian (x64) | `LightRead_x.y.z_amd64.deb` | Debian 系安装包 |
| Ubuntu / Debian (ARM64) | `LightRead_x.y.z_arm64.deb` | Debian 系安装包 |
| Fedora / RHEL (x64) | `LightRead-x.y.z-1.x86_64.rpm` | RPM 安装包 |
| Fedora / RHEL (ARM64) | `LightRead-x.y.z-aarch64.rpm` | RPM 安装包 |
| 其他 Linux (x64) | `LightRead_x.y.z_amd64.AppImage` | 免安装便携版 |
| 其他 Linux (ARM64) | `LightRead_x.y.z_aarch64.appimage` | 免安装便携版 |
| iPhone / iPad | [TestFlight](https://code.jiangshu.ai/LightRead/download/ios) 或 [IPA](https://code.jiangshu.ai/LightRead/download/ipa) | IPA 需要自行签名，见[安装步骤](#ios-ipa) |
| Android，arm64 | `LightRead_app-vx.y.z_android_arm64.apk` | 实验版本 |

不知道 Mac 是哪种处理器？点击左上角苹果菜单 → **关于本机**：显示“芯片 Apple M…”就下载 `aarch64.dmg`，显示“处理器 Intel”就下载 `x64.dmg`。

### macOS

**用 Homebrew 安装**

在终端运行下方命令，Homebrew 会从[项目的 tap](https://github.com/yzfly/homebrew-tap) 读取版本，自动下载适合本机的 DMG。

```sh
brew install yzfly/tap/lightread
```

后续用 `brew upgrade yzfly/tap/lightread` 升级。tap 的版本可能晚于 GitHub Releases。

**手动安装 DMG**

1. 下载对应的 `.dmg` 文件并双击打开。
2. 把 **LightRead** 拖到 **Applications / 应用程序** 文件夹。
3. 到“应用程序”中打开 LightRead。
4. 2.10.3 起安装包带 Apple 开发者签名并经过公证，可以直接打开。
5. 如果提示“已损坏，无法打开”：这是 2.10.1 及更早的安装包在 Apple 芯片 Mac 上的问题，请下载 2.10.3 或更新的版本。

升级时再次打开新版 DMG，把 LightRead 拖进“应用程序”并选择替换即可，不需要先卸载旧版。

### Windows

1. 打开「设置 → 系统 → 关于」，查看「系统类型」。基于 x64 的处理器下载 `x64-setup.exe`，基于 ARM 的处理器下载 `arm64-installer.exe`。
2. 双击安装程序，按提示完成安装。
3. 如果 SmartScreen 出现提示，先确认发布者文件来自本仓库，再点击“更多信息 → 仍要运行”。
4. 从开始菜单打开 LightRead。

升级时直接运行新版安装程序覆盖安装，藏书和设置不会因为覆盖安装而删除。

### Linux

官网下载按钮会按系统和架构推荐安装包。手动选择时可运行 `uname -m`：输出 `aarch64` 选 ARM64，输出 `x86_64` 选 x64。下方以 x64 为例，ARM64 用户使用上表对应文件名。

Ubuntu / Debian 用户可以双击 `.deb` 安装，也可以在下载目录运行：

```bash
sudo apt install ./LightRead_x.y.z_amd64.deb
```

Fedora / RHEL 用户：

```bash
sudo dnf install ./LightRead-x.y.z-1.x86_64.rpm
```

使用 AppImage 时，先赋予执行权限再运行：

```bash
chmod +x LightRead_x.y.z_amd64.AppImage
./LightRead_x.y.z_amd64.AppImage
```

请把命令里的 `x.y.z` 换成实际下载的版本号，也可以直接输入文件名前几个字母后按 `Tab` 自动补全。

<a id="ios-ipa"></a>
### iPhone / iPad 自签安装包

[下载最新自签用 IPA](https://code.jiangshu.ai/LightRead/download/ipa) · [腾讯 CNB 版本与校验文件](https://cnb.cool/langgpt/LightRead/-/releases) · [GitHub 版本与校验文件](https://github.com/yzfly/LightRead/releases?q=ios-v&expanded=true)

这个文件需要先为自己的设备签名。直接在「文件」里点开 IPA，系统不会安装。只想使用 Apple 提供的测试版，可选下方的 TestFlight。

1. 先备份书库，保留原来的轻阅。自签后的应用标识和存储位置可能不同，请勿假定可以覆盖安装或自动迁移数据。
2. 在 Safari 下载后保存至「文件」。可以在对应的 `ios-vX.Y.Z` 发布页查看 `SHA256SUMS`，核对下载文件。
3. 如果已在设备上配置 [AltStore Classic](https://faq.altstore.io/altstore-classic/your-altstore)，打开 **My Apps**，点 **+**，选中下载的 IPA，按提示签名安装。首次配置需要电脑和 Apple 账户。只在可信工具内操作，不要向他人发送密码、证书或验证码。
4. 免费个人签名通常 7 天到期，需要定期续签。更新时请使用相同签名账户和应用标识，先确认书库有备份。

### iOS / iPadOS（TestFlight 测试版）

轻阅原生版最低支持 iOS 15。TestFlight 本身的系统要求以 [App Store](https://apps.apple.com/cn/app/testflight/id899247664) 为准。

1. 在 App Store 安装苹果官方的 **TestFlight**。
2. 在 iPhone / iPad 上打开 <https://code.jiangshu.ai/LightRead/download/ios>（会跳到 TestFlight 公开链接），点「接受」再点「安装」。
3. 之后的新版本在 TestFlight 里更新。每个测试版 90 天后过期，届时安装更新的版本即可，书库和设置都会保留。

iOS 版没有应用内更新、音量键翻页、离线语音和 CBR 漫画；书源页不提供 Z-Library 与 Anna's Archive。

### Android（实验性）

1. 下载 `android_arm64.apk`，在系统设置中允许浏览器或文件管理器“安装未知应用”。
2. 打开 APK 完成安装。目前仅提供 arm64 架构，界面和交互仍在持续适配。
3. 已安装旧版时先尝试覆盖安装。包名、签名必须与旧版匹配，且安装包版本不能更低；历史实验版签名不统一，**不能保证所有旧版都能直接覆盖升级**。

**遇到“签名不一致”“应用冲突”时，先保留旧 App，不要卸载或清除数据。** 确认备份可恢复后，再按下面的步骤迁移：

1. 在旧版打开 **设置 → 数据 → 藏书导入与导出 → 导出藏书包**。`v1.1.18` 已有这个功能，导出的文件名类似 `lightread-library-日期.okf.zip`。
2. 用系统文件管理器找到这个 ZIP，确认文件非空且能正常打开，将它复制到公共“下载”目录、电脑或网盘等**应用私有目录之外**。仅看到“藏书包已导出”提示不代表文件一定保存成功：Android 的本地导出依赖 WebView 下载行为，部分设备可能不生成文件。最好先在另一台设备的 LightRead 中试导入，核对书籍、阅读进度和标注。
3. 如果找不到 ZIP 或备份失败，继续保留旧 App。`v1.1.18` 也有 **设置 → WebDAV 云备份 → 备份到云端**，可配置已有的 WebDAV 网盘进行整库备份；在网盘中确认 `LightRead/lightread-backup.zip` 已更新，并下载一份到电脑核验。无法取得可恢复的备份时，不要卸载旧版。
4. **确认应用外的备份完整后**，才卸载发生签名冲突的旧版，安装新版。在新版 **设置 → 数据 → 导入藏书包** 选择已保存的 ZIP；使用 WebDAV 的用户也可重新填写原网盘地址与凭据，点击 **从云端恢复**。恢复前不要用新版空书库“备份到云端”覆盖旧备份。
5. 检查藏书、论文、进度和标注是否恢复，保留备份文件。藏书包不是整台应用的快照：应用设置、登录信息、API 密钥、书源密码和论文 Agent 工作目录需要另行保留或重新配置。

## 第一次使用

1. **导入书籍**：进入左侧“藏书”，点击“导入书籍”，或者把文件直接拖进窗口。支持一次选择多个文件。
2. **导入论文**：进入左侧“论文”，点击“导入论文”；也可以在“书源 → arXiv”下载后直接阅读。
3. **开始阅读**：点击书籍或论文封面。阅读页顶部可以切换翻页 / 滚动、适高 / 适宽、双页、自动阅读和听书。
4. **分类整理**：在藏书或论文页点击“管理”，可批量设置标签、移动、置顶或删除。
5. **设置存储与备份**：进入“设置 → 数据”，可以更改书库位置、导入 / 导出开放的 OKF 藏书包，或配置 WebDAV。

桌面版安装后，还可以在系统文件管理器中右键 PDF、EPUB、MOBI、AZW、FB2、CBZ / CBR、DjVu、TXT、HTML、Markdown 等文件，选择 **打开方式 → LightRead**。如果希望以后都用 LightRead 打开，请勾选“始终使用”或在系统中设为默认应用。

导入的文件、封面、进度和批注默认进入 LightRead 的本地数据目录。需要自己管理文件位置时，可在“设置 → 数据 → 存储位置”选择一个专用文件夹。


## 如何更新

推荐使用应用内更新检查：

1. 打开 LightRead，进入左下角 **设置**。
2. 在 **关于** 区域点击 **检查更新**。
3. 发现新版后，点击适合当前系统的下载按钮。桌面版会下载到系统“下载”文件夹并尝试打开安装包。
4. macOS 将新版拖入“应用程序”并覆盖；Windows 运行新版安装程序；Linux 安装新版包或替换 AppImage。
5. Android 在浏览器中下载 APK，再由系统安装器安装；包名、签名匹配且版本不降级时才能覆盖升级。若提示签名或应用冲突，先保留旧 App，按上方 **Android（实验性）** 的迁移步骤取得并验证应用目录外的备份，再处理旧版。

应用启动、返回前台和恢复联网时会检查更新。若新版本尚未提供当前平台的安装包，更新入口会打开发布页并提示等待，不会推荐其他系统的安装包。

也可以随时访问 [GitHub 最新版本](https://github.com/yzfly/LightRead/releases/latest) 手动下载。

桌面端覆盖安装不会删除藏书、论文、进度和设置。重要资料仍建议在更新前进入“设置 → 数据 → 导出藏书包”保存并核实一份 ZIP。不要为了升级而手动删除 LightRead 的应用数据目录。

## 常见问题

### 下载后打不开怎么办？

先确认文件来自 `github.com/yzfly/LightRead`。macOS 提示“已损坏”时请换 2.10.3 或更新的安装包；Windows 可在 SmartScreen 中查看“更多信息”；Linux AppImage 需要先添加执行权限。

### 为什么 AI、翻译或书源无法使用？

这些功能需要网络。可以先到“设置 → AI 助手”测试模型连接，到“设置 → 网络”测试代理；本地阅读、书架、进度和批注不受影响。

### 为什么扫描版 PDF 不能划词或听书？

扫描版通常只有图片，没有可选择的文字层。LightRead 可以正常显示页面，但文字相关功能需要 PDF 自带文本层；目前不内置 OCR。

### 使用论文 Agent 必须安装 Codex、Claude Code 和 Pi 吗？

不需要。不使用 Agent 时三个都不用安装；需要 Agent 时默认只安装 Pi 即可完成对话和论文十问。Codex 与 Claude Code 是可选引擎，缺失或未登录不会阻塞 Pi，也不会影响论文翻译、BabelDOC 或普通 PDF 阅读。Agent 目前仅在桌面版提供。

### Agent 会改坏原论文或我的批注吗？

LightRead 会把原论文复制到独立的 `current-paper` 快照，并把 PDF、全文、笔记和上下文文件标记为只读；Agent 的正常写入位置是同级 `workspace`。原始 PDF 与批注数据库不直接交给 Agent 写入。只读属性主要防止误操作，并不是针对同一系统用户的安全沙箱。

### 支持 Kindle KFX 或带 DRM 的书吗？

不支持 KFX 和 DRM 加密文件。请先使用合法方式在 Calibre 等工具中转换为 EPUB、AZW3 或其他受支持格式。
