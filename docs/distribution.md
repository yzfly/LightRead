# 包管理器分发（winget · Homebrew · AUR · Flathub）

目前可用的包管理器渠道是 [Homebrew tap](https://github.com/yzfly/homebrew-tap)。其他平台请用[桌面版 Release](https://github.com/yzfly/LightRead/releases/latest) 或官网固定下载链接。

| 渠道 | 包名 | 进度 |
| --- | --- | --- |
| Homebrew Cask（macOS） | `lightread` | 已上架。运行 `brew install yzfly/tap/lightread` 自动选择 Apple 芯片或 Intel DMG |
| winget（Windows） | `yzfly.LightRead` | [首次提交 #510269](https://github.com/microsoft/winget-pkgs/pull/510269) 等待版主审核 |
| AUR（Arch Linux） | `lightread-bin` | 尚未发布，需先完成维护者账号注册 |
| Flathub（Linux） | `io.github.yzfly.LightRead` | 尚未提交，须由维护者本人按现行政策准备清单并提交 |

仓库中的 `packaging/release.json` 记录模板基准版本。分发工作流在运行时生成新清单，保存在 `packaging` 产物中。生成成功不代表渠道更新成功，需单独查看各渠道任务和目标仓库。

## 文件

```
packaging/
  release.json                 当前清单对应的版本、tag 提交、发布日期和各安装包的 SHA-256
  bump.mjs                     发版后把所有清单换到新版本（只换版本号、摘要、提交，metainfo 加一条发布记录）
  bump.test.mjs                bump 的测试（node --test packaging/bump.test.mjs）
  winget/                      yzfly.LightRead 的 4 个清单（版本 / 安装器 / en-US / zh-CN），schema 1.28.0
  homebrew/lightread.rb        Cask，官方库和自己的 tap 用同一份
  aur/PKGBUILD, aur/.SRCINFO   lightread-bin
  flatpak/                     本地测试用文件：清单 .yml、.desktop、.metainfo.xml，
                               以及 generate-sources.sh（生成 node-sources.json、cargo-sources.json，不入库）
```

`.github/workflows/packaging-check.yml` 在改动 `packaging/` 的 PR 上检查清单：

| 检查 | 做了什么 |
| --- | --- |
| bump | `node --test packaging/bump.test.mjs` |
| winget（Windows） | `winget validate`；按清单的地址与摘要下载安装包，用 winget 会传的 `/S` 静默安装，核对卸载键（`ProductCode`）、版本与发布者，再静默卸载。不跑 `winget install`：在托管运行器上它会被 SmartScreen 拦住（见下文） |
| homebrew（macOS） | `brew style`、`brew audit --cask --strict --online`、安装、核对版本、`--zap` 卸载 |
| aur（Arch 容器） | `.SRCINFO` 与 PKGBUILD 一致、`makepkg`、`namcap`、安装后没有缺失的动态库 |
| flatpak-lint | `appstreamcli validate`、`desktop-file-validate`、`flatpak-builder-lint manifest` |
| flatpak-build | 手动运行并勾选 `flatpak_build` 时才跑：生成离线源，从源码完整构建一次。`flatpak_source=checkout` 用本次运行的提交代替 tag（发版前先确认下一版能构建） |
| linux-bundle | 手动运行并勾选 `linux_bundle` 时才跑：打 deb / rpm，确认 `.desktop` 是 `Exec=lightread %F` |

## 发版后自动更新

`.github/workflows/distribute.yml` 在 `release.yml` 的 publish 成功后自动运行（和 GitCode 镜像并列），也可以手动补跑：

```bash
gh workflow run distribute.yml -R yzfly/LightRead --ref main -f tag=vX.Y.Z            # 全部渠道
gh workflow run distribute.yml -R yzfly/LightRead --ref main -f tag=vX.Y.Z -f channels="homebrew"
```

它先确认这个 tag 已公开、不是预发布、而且是 GitHub 上的 latest（补跑旧版本会让各渠道回退，所以拒绝），从 Release 的 `SHA256SUMS` 取摘要，用 `bump.mjs` 生成新清单，再分发给每个渠道。哪个渠道的 secret 没配置就跳过它，在运行摘要里写明；一个渠道失败不影响别的渠道，也不改动 GitHub Release。

| 渠道 | 自动做什么 | secret | 之后还要人做的 |
| --- | --- | --- | --- |
| winget | `vedantmgoyal9/winget-releaser`（komac）在 `yzfly/winget-pkgs` fork 上建分支，向 `microsoft/winget-pkgs` 开 PR | `WINGET_TOKEN`：yzfly 的 classic PAT，勾 `public_repo`（fine-grained 令牌开不了跨仓库 PR） | 检查校验结果，跟进版主审核 |
| Homebrew tap | 把新 Cask 推到 `yzfly/homebrew-tap` 的 `Casks/lightread.rb` | `HOMEBREW_TAP_TOKEN`：只授权 `yzfly/homebrew-tap` 的 fine-grained PAT，Contents 读写 | 无。进了官方 homebrew/cask 以后，官方的 autobump 会按 `livecheck` 自己更新，tap 可以停更 |
| AUR | 校验下载摘要、重新生成 `.SRCINFO` 并核对，推送到 `aur.archlinux.org/lightread-bin.git` | `AUR_SSH_PRIVATE_KEY`：一把专用的 ed25519 私钥，公钥登记在 AUR 账号里 | 无 |
| Flathub | 暂勿启用，见下文。现有任务生成新版本的离线 npm / cargo 源，在 `flathub/io.github.yzfly.LightRead` 开 `update-X.Y.Z` 分支的 PR | `FLATHUB_TOKEN`：yzfly 的 PAT，`public_repo`（上架后 yzfly 是该仓库的维护者） | Flathub 的构建机器人在 PR 上试构建，**主人看过构建结果后合并**，合并后几小时内推送给用户 |

可选的仓库变量：`HOMEBREW_TAP_REPO`（默认 `yzfly/homebrew-tap`）、`WINGET_FORK_USER`（默认 `yzfly`）。

令牌只放在仓库 Settings → Secrets and variables → Actions 里，不写进任何文件。建议每个令牌只给它那一个用途，设一年有效期，到期前换。

## 各渠道的进度和启用条件

### winget

首次提交 [#510269](https://github.com/microsoft/winget-pkgs/pull/510269) 的版本是 2.15.0。等版主批准、合并并可在源中查到后，再配置 `WINGET_TOKEN`，按上面的命令用 `channels=winget` 补跑当时最新的桌面版。不要重复提交首版。

注意：
- **Windows 安装包没有 Authenticode 代码签名，这是 winget 上架的主要风险。** 2026-12-18 在 GitHub 的 Windows 运行器上实测：直接运行 `LightRead_2.15.0_x64-setup.exe /S` 几秒装完，注册表里是 `LightRead 2.15.0 / yzfly`，和清单一致；但 `winget install --manifest packaging/winget --silent` 在「Starting package install」之后一直不结束，安装包进程根本没起来，同时 SmartScreen 在运行（关掉 SmartScreen 策略也一样）。winget 下载的文件带「来自网络」标记，未签名、下载量少的 exe 会被 SmartScreen 拦下等人确认。读者在自己电脑上用 winget 时会看到「Windows 已保护你的电脑」，点「更多信息 → 仍要运行」即可；winget-pkgs 的校验机器人如果也卡在这里，PR 会被标成安装失败或超时。遇到时先在 PR 里说明情况请审核员看；根本解决是给 exe 签名，例如开源项目可申请的 SignPath Foundation 免费证书，或 Azure Trusted Signing（按月收费）。签名不在本 PR 范围内。
- 包标识 `yzfly.LightRead` 一旦合并就不要改；`ProductCode: LightRead` 对应 Tauri 安装器写的卸载注册表键，winget 靠它认出已装的轻阅。
- 如果改用全机安装（`installMode` 改成 `perMachine` 或 `both`），清单的 `Scope` 要跟着改。

### Homebrew

[项目 tap](https://github.com/yzfly/homebrew-tap/blob/main/Casks/lightread.rb) 已公开。配置 `HOMEBREW_TAP_TOKEN` 后，分发流程会直接推送默认分支。启用前可从分发产物取 `homebrew/lightread.rb`，与 tap 中的 `Casks/lightread.rb` 比对，按需开更新 PR。检查两个 DMG 的 SHA-256 和 macOS 安装测试结果后再合并。

### AUR

2026-12-18 [Arch 论坛](https://bbs.archlinux.org/viewtopic.php?pid=2316829) 仍报告注册关闭。确认官网恢复注册后再操作。

1. 注册 [AUR 账号](https://aur.archlinux.org/register)，在 My Account 里填入一把专用 SSH 公钥（`ssh-keygen -t ed25519 -f aur_lightread`）。
2. 在 Arch（或 `archlinux:base-devel` 容器）里：
   ```bash
   git clone ssh://aur@aur.archlinux.org/lightread-bin.git   # 新包名会得到空仓库
   cp packaging/aur/PKGBUILD packaging/aur/.SRCINFO lightread-bin/
   cd lightread-bin && makepkg -si && namcap PKGBUILD *.pkg.tar.zst
   git add PKGBUILD .SRCINFO && git commit -m "Initial import" && git push
   ```
   推送即上架，没有审核。
3. 把同一把私钥加成 secret `AUR_SSH_PRIVATE_KEY`。

说明：
- 包名 `lightread-bin` 表示重打官方二进制；2026-12-17 查过 AUR 上没有同名或 `lightread` 包。
- v2.16.2 的 deb 已包含 `Exec=lightread %F`。PKGBUILD 中为旧版补 `%F` 的命令不会再匹配。
- 现在只有 x86_64；Release 里有 aarch64 Linux 包以后再加 `arch`。

### Flathub

**暂勿启用自动分发。** [Flathub 生成式 AI 政策](https://docs.flathub.org/docs/for-app-authors/requirements#generative-ai-policy) 禁止清单包含 AI 生成或辅助内容。现有文件来自有 AI 共同署名的 [#35](https://github.com/yzfly/LightRead/pull/35) 和 [#37](https://github.com/yzfly/LightRead/pull/37)，仅用于内部测试。维护者需要独立编写合规清单，避免后续工作流覆盖它。

维护者本人需按[提交指南](https://docs.flathub.org/docs/for-app-authors/submission)和[最新模板](https://github.com/flathub/flathub/blob/master/.github/pull_request_template.md) 向 `new-pr` 提交，附 Linux 上运行 Flatpak 的演示视频，披露应用和打包材料中已知或合理怀疑由 AI 生成的部分及大致范围。提交、提交信息、说明和审查互动均不得交给 AI。上架后还需接受维护邀请，并重新核对更新流程和权限。

提交前还需核对桌面版 CBR 解包依赖 `unrar` 的许可与分发说明，以及中文界面截图是否符合当时的[元数据指引](https://docs.flathub.org/docs/for-app-authors/metainfo-guidelines)。

以下是本仓库的测试配置。

- **应用 ID `io.github.yzfly.LightRead`**：Flathub 要求 ID 对应你能证明控制的域名或代码托管账号。`com.yzfly.lightread`（Tauri 的 identifier）需要控制 yzfly.com，`ai.jiangshu.*` 需要在 jiangshu.ai 放验证文件；`io.github.yzfly` 用 GitHub 登录就能验证，最省事。ID 上架后不能随便改。
- **从源码构建**：开源应用必须从源码构建，不接受重打 deb。清单检出 tag，`npm ci --offline` + `npm run build` 构建前端，`cargo build --release --offline --no-default-features --features tauri/custom-protocol,portal-dialog` 编译 Rust。构建时不能联网，所以 npm 和 cargo 依赖都要预先列成 `node-sources.json`、`cargo-sources.json`（`generate-sources.sh` 用 flatpak-builder-tools 生成，固定了工具的提交）。
- **扫描识别引擎 MNN 目前链接上游预编译的静态库**（`scripts/ocr-sdk.mjs` 按 SHA-256 取用，清单里列为同一份 file 源）。Flathub 审核可能要求从源码编译，提交前要先改成源码模块或取得例外。
- **运行时用 GNOME 51**，扩展 node22、rust-stable、llvm22（bindgen 要用 libclang）。GNOME 运行时提供 GTK 3、WebKitGTK 4.1 和 libsoup 3 等依赖。
- **metainfo** 写了英文与中文简介、截图（指向 tag 下的 `docs/screenshots/*.png`）、发布记录；`appstreamcli validate` 通过。
- **已实际构建过（2026-12-18）**：用 Flathub 官方构建镜像（GNOME 51）离线构建 v2.15.0 源码成功，导出包约 17 MB；装上后在 Xvfb 里启动，藏书页正常显示。`flatpak-builder-lint` 对构建结果只报截图没有镜像到 Flathub（`appstream-external-screenshot-url`），这一项由 Flathub 自己的构建流程处理，本地构建都会报。
- 应用数据在沙箱里：`~/.var/app/io.github.yzfly.LightRead/data/com.yzfly.lightread/`。从 deb / AppImage 换到 Flatpak 的读者要先用「藏书包」导出、再导入（或用同步）。

**沙箱里的行为**

1. **不自己更新。** 构建时设 `LIGHTREAD_DISTRIBUTION=flatpak`（清单的 `build-options.env`），前端的 `__APP_DISTRIBUTION__` 为 `flatpak`：不检查更新、不显示更新提示，关于页写「通过 Flathub 更新」（`services/updater.ts` 的 `updatesManagedBy`）。
2. **不申请文件系统权限。** Cargo 特性 `portal-dialog` 让 Tauri 的对话框插件走 xdg-desktop-portal（`tauri-plugin-dialog` 的 `xdg-portal`），选文件、选文件夹、另存为都经文件选择门户，选中的文件经文档门户交给应用；清单因此没有任何 `--filesystem`。拖放和「用轻阅打开」（`.desktop` 的 `%F`，flatpak 会改写成 `--file-forwarding`）同样经文档门户。deb / rpm / AppImage 仍默认用 GTK 对话框（`gtk-dialog` 特性），行为不变。
3. **其余权限。** 网络用于书源、语音、AI 和同步，PulseAudio 用于朗读，Wayland、回退 X11、IPC 和 DRI 用于图形显示。

[v2.16.2](https://github.com/yzfly/LightRead/releases/tag/v2.16.2) 已包含以上改动。用 `packaging-check.yml` 验证该版本时选 `flatpak_build=true` 和 `flatpak_source=checkout`，并核对运行提交与版本标签一致。`release` 选项读取模板基准版本，v2.15.0 尚无 `portal-dialog` 特性。

## 新渠道上线后

在干净环境中确认公开源已能安装，再同步更新中英文 README、官网 `site/index.html` 下载区、`docs/installation.md` 和 `llms.txt`。用 `node scripts/build-site.mjs` 检查生成的页面和 `llms-full.txt`。

## 已知问题

- v2.15.0 及更早的 Linux 包（deb / rpm / AppImage）的 `.desktop` 没有 `%F`，之后的版本由 `src-tauri/linux/lightread.desktop` 模板补上。
- 用包管理器装的轻阅仍会在应用内提示更新。winget 下无害：装的是同一个安装包，winget 从注册表读到新版本。Homebrew 下也能用，只是 brew 仍记着旧版本，下次 `brew upgrade` 会把同一版本再装一遍。Flatpak 版不检查更新（见上文）。AUR 包装的是 deb，应用内仍会提示下载 deb / AppImage，读者应改用 `yay -Syu` 升级；需要时可再给 AUR 构建设同样的 `LIGHTREAD_DISTRIBUTION`，但那要从源码构建（另起 `lightread` 包），重打的 `-bin` 包做不到。
