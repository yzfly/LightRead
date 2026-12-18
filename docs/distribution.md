# 包管理器分发（winget · Homebrew · AUR · Flathub）

轻阅桌面版除了 GitHub Release、官网固定链接和应用内更新，还准备上架四个免费的包管理器渠道。清单都在仓库的 `packaging/`，以 `packaging/release.json` 记录的版本为准（当前 v2.15.0）。

| 渠道 | 包名 | 装的是什么 | 安装命令（上架后） |
| --- | --- | --- | --- |
| winget（Windows） | `yzfly.LightRead` | Release 里的 `x64-setup.exe` / `arm64-installer.exe`，静默装到当前用户 | `winget install yzfly.LightRead` |
| Homebrew Cask（macOS） | `lightread` | Release 里签名公证过的 `aarch64.dmg` / `x64.dmg` | 先用自己的 tap：`brew install --cask yzfly/tap/lightread`；进官方库后：`brew install --cask lightread` |
| AUR（Arch Linux） | `lightread-bin` | Release 里的 `amd64.deb` 解包重打 | `yay -S lightread-bin`（或 `paru -S lightread-bin`） |
| Flathub（各 Linux 发行版） | `io.github.yzfly.LightRead` | 从 tag 源码离线构建 | `flatpak install flathub io.github.yzfly.LightRead` |

上架之前这些命令都不能用，所以 README 和官网暂时不放它们；每个渠道上架后按文末「上架后要改的地方」加上。

## 文件

```
packaging/
  release.json                 当前清单对应的版本、tag 提交、发布日期和各安装包的 SHA-256
  bump.mjs                     发版后把所有清单换到新版本（只换版本号、摘要、提交，metainfo 加一条发布记录）
  bump.test.mjs                bump 的测试（node --test packaging/bump.test.mjs）
  winget/                      yzfly.LightRead 的 4 个清单（版本 / 安装器 / en-US / zh-CN），schema 1.28.0
  homebrew/lightread.rb        Cask，官方库和自己的 tap 用同一份
  aur/PKGBUILD, aur/.SRCINFO   lightread-bin
  flatpak/                     Flathub 仓库的全部内容：清单 .yml、.desktop、.metainfo.xml，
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
gh workflow run distribute.yml -R yzfly/LightRead --ref main -f tag=vX.Y.Z -f channels="aur flathub"
```

它先确认这个 tag 已公开、不是预发布、而且是 GitHub 上的 latest（补跑旧版本会让各渠道回退，所以拒绝），从 Release 的 `SHA256SUMS` 取摘要，用 `bump.mjs` 生成新清单，再分发给每个渠道。哪个渠道的 secret 没配置就跳过它，在运行摘要里写明；一个渠道失败不影响别的渠道，也不改动 GitHub Release。

| 渠道 | 自动做什么 | secret | 之后还要人做的 |
| --- | --- | --- | --- |
| winget | `vedantmgoyal9/winget-releaser`（komac）在 `yzfly/winget-pkgs` fork 上建分支，向 `microsoft/winget-pkgs` 开 PR | `WINGET_TOKEN`：yzfly 的 classic PAT，勾 `public_repo`（fine-grained 令牌开不了跨仓库 PR） | 无；winget 机器人校验通过后自动合并。偶尔有人工审核意见要回复 |
| Homebrew tap | 把新 Cask 推到 `yzfly/homebrew-tap` 的 `Casks/lightread.rb` | `HOMEBREW_TAP_TOKEN`：只授权 `yzfly/homebrew-tap` 的 fine-grained PAT，Contents 读写 | 无。进了官方 homebrew/cask 以后，官方的 autobump 会按 `livecheck` 自己更新，tap 可以停更 |
| AUR | 校验下载摘要、重新生成 `.SRCINFO` 并核对，推送到 `aur.archlinux.org/lightread-bin.git` | `AUR_SSH_PRIVATE_KEY`：一把专用的 ed25519 私钥，公钥登记在 AUR 账号里 | 无 |
| Flathub | 生成新版本的离线 npm / cargo 源，在 `flathub/io.github.yzfly.LightRead` 开 `update-X.Y.Z` 分支的 PR | `FLATHUB_TOKEN`：yzfly 的 PAT，`public_repo`（上架后 yzfly 是该仓库的维护者） | Flathub 的构建机器人在 PR 上试构建，**主人看过构建结果后合并**，合并后几小时内推送给用户 |

可选的仓库变量：`HOMEBREW_TAP_REPO`（默认 `yzfly/homebrew-tap`）、`WINGET_FORK_USER`（默认 `yzfly`）。

令牌只放在仓库 Settings → Secrets and variables → Actions 里，不写进任何文件。建议每个令牌只给它那一个用途，设一年有效期，到期前换。

## 首次上架：主人要做的事

下面每一步都会向外部仓库或网站提交东西，需要主人自己操作或明确同意后再做。顺序上没有依赖，可以分开进行。

### winget

1. 在 GitHub 上 fork [microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs) 到 yzfly。
2. 在 Windows 上装 [wingetcreate](https://github.com/microsoft/winget-create)（`winget install wingetcreate`），或者手动提交：
   - 手动：把 `packaging/winget/` 的 4 个文件放到 fork 的 `manifests/y/yzfly/LightRead/2.15.0/`，开 PR 到 microsoft/winget-pkgs。
   - 或者：`wingetcreate submit --token <令牌> packaging\winget`（命令只在本机用令牌，不保存）。
3. 首个 PR 需要签微软的 CLA（机器人会在 PR 里提示，回复一次即可）。校验机器人会在沙箱里静默安装一遍；轻阅只装到当前用户、不申请管理员权限，应能通过。
4. 合并后（通常 1–3 天），在仓库里加 secret `WINGET_TOKEN`。之后每次发版自动开 PR。

注意：
- **Windows 安装包没有 Authenticode 代码签名，这是 winget 上架的主要风险。** 2026-12-18 在 GitHub 的 Windows 运行器上实测：直接运行 `LightRead_2.15.0_x64-setup.exe /S` 几秒装完，注册表里是 `LightRead 2.15.0 / yzfly`，和清单一致；但 `winget install --manifest packaging/winget --silent` 在「Starting package install」之后一直不结束，安装包进程根本没起来，同时 SmartScreen 在运行（关掉 SmartScreen 策略也一样）。winget 下载的文件带「来自网络」标记，未签名、下载量少的 exe 会被 SmartScreen 拦下等人确认。读者在自己电脑上用 winget 时会看到「Windows 已保护你的电脑」，点「更多信息 → 仍要运行」即可；winget-pkgs 的校验机器人如果也卡在这里，PR 会被标成安装失败或超时。遇到时先在 PR 里说明情况请审核员看；根本解决是给 exe 签名，例如开源项目可申请的 SignPath Foundation 免费证书，或 Azure Trusted Signing（按月收费）。签名不在本 PR 范围内。
- 包标识 `yzfly.LightRead` 一旦合并就不要改；`ProductCode: LightRead` 对应 Tauri 安装器写的卸载注册表键，winget 靠它认出已装的轻阅。
- 如果改用全机安装（`installMode` 改成 `perMachine` 或 `both`），清单的 `Scope` 要跟着改。

### Homebrew

官方 [homebrew/cask](https://github.com/Homebrew/homebrew-cask) 要求「有一定知名度」：仓库主人自己提交时需要 225 星、90 fork 或 90 关注者之一（[Acceptable Casks](https://docs.brew.sh/Acceptable-Casks)、[Package Acceptance Policy](https://docs.brew.sh/Package-Acceptance-Policy#notability)）。2026-12-17 时轻阅有 219 星，还差一点，所以分两步：

1. **现在：自己的 tap。** 在 GitHub 新建公开仓库 `yzfly/homebrew-tap`，把 `packaging/homebrew/lightread.rb` 放到 `Casks/lightread.rb` 提交。用户即可 `brew install --cask yzfly/tap/lightread`。然后加 secret `HOMEBREW_TAP_TOKEN`。
2. **满 225 星以后：官方库。** fork homebrew-cask，把同一个文件放到 `Casks/l/lightread.rb`，先在 Mac 上跑 `brew audit --cask --new --online lightread` 和 `brew style --fix`，再开 PR。合并后官方的 autobump 会按 `livecheck`（GitHub latest）自动跟进版本，不需要我们的令牌；tap 里的 Cask 可以改成提示用户迁到官方库。

DMG 已经由 Developer ID 签名并公证，满足 Homebrew 对 Gatekeeper 的要求。Intel 包不需要 Rosetta，不受 Homebrew 对 `requires_rosetta` 的限制。

### AUR

1. 注册 [AUR 账号](https://aur.archlinux.org/register)，在 My Account 里填入一把专用 SSH 公钥（`ssh-keygen -t ed25519 -f aur_lightread`）。
2. 在 Arch（或 `archlinux:base-devel` 容器）里：
   ```bash
   git clone ssh://aur@aur.archlinux.org/lightread-bin.git   # 新包名会得到空仓库
   cp packaging/aur/PKGBUILD packaging/aur/.SRCINFO lightread-bin/
   cd lightread-bin && makepkg -si && namcap PKGBUILD *.pkg.tar.zst
   git add PKGBUILD .SRCINFO && git commit -m "Initial import: 2.15.0" && git push
   ```
   推送即上架，没有审核。
3. 把同一把私钥加成 secret `AUR_SSH_PRIVATE_KEY`。

说明：
- 包名 `lightread-bin` 表示重打官方二进制；2026-12-17 查过 AUR 上没有同名或 `lightread` 包。
- PKGBUILD 只做了一处改动：Release 里的 `.desktop` 写的是 `Exec=lightread`，没带 `%F`，从文件管理器「用轻阅打开」时文件不会传进来；AUR 包补上了 `%F`。v2.15.0 之后的版本已在 `src-tauri/linux/lightread.desktop` 模板里修好，届时这行 `sed` 不再起作用，可以删掉。
- 现在只有 x86_64；Release 里有 aarch64 Linux 包以后再加 `arch`。

### Flathub

Flathub 是审核最严的渠道。按 [Flathub 要求](https://docs.flathub.org/docs/for-app-authors/requirements)，这份清单做了这些选择：

- **应用 ID `io.github.yzfly.LightRead`**：Flathub 要求 ID 对应你能证明控制的域名或代码托管账号。`com.yzfly.lightread`（Tauri 的 identifier）需要控制 yzfly.com，`ai.jiangshu.*` 需要在 jiangshu.ai 放验证文件；`io.github.yzfly` 用 GitHub 登录就能验证，最省事。ID 上架后不能随便改。
- **从源码构建**：开源应用必须从源码构建，不接受重打 deb。清单检出 tag，`npm ci --offline` + `npm run build` 构建前端，`cargo build --release --offline --no-default-features --features tauri/custom-protocol,portal-dialog` 编译 Rust。构建时不能联网，所以 npm 和 cargo 依赖都要预先列成 `node-sources.json`、`cargo-sources.json`（`generate-sources.sh` 用 flatpak-builder-tools 生成，固定了工具的提交）。
- **运行时用 GNOME 51**（提交时要求最新版），扩展 node22、rust-stable。轻阅在 Linux 上只依赖 GTK 3、WebKitGTK 4.1、libsoup 3，GNOME 运行时都有。
- **metainfo** 写了英文与中文简介、截图（指向 tag 下的 `docs/screenshots/*.png`）、发布记录；`appstreamcli validate` 通过。
- **已实际构建过（2026-12-18）**：用 Flathub 官方构建镜像（GNOME 51）离线构建 v2.15.0 源码成功，导出包约 17 MB；装上后在 Xvfb 里启动，藏书页正常显示。`flatpak-builder-lint` 对构建结果只报截图没有镜像到 Flathub（`appstream-external-screenshot-url`），这一项由 Flathub 自己的构建流程处理，本地构建都会报。
- 应用数据在沙箱里：`~/.var/app/io.github.yzfly.LightRead/data/com.yzfly.lightread/`。从 deb / AppImage 换到 Flatpak 的读者要先用「藏书包」导出、再导入（或用同步）。

**沙箱里的行为**（Flathub 审核的两个硬要求，代码已就绪）：

1. **不自己更新。** 构建时设 `LIGHTREAD_DISTRIBUTION=flatpak`（清单的 `build-options.env`），前端的 `__APP_DISTRIBUTION__` 为 `flatpak`：不检查更新、不显示更新提示，关于页写「通过 Flathub 更新」（`services/updater.ts` 的 `updatesManagedBy`）。
2. **不申请文件系统权限。** Cargo 特性 `portal-dialog` 让 Tauri 的对话框插件走 xdg-desktop-portal（`tauri-plugin-dialog` 的 `xdg-portal`），选文件、选文件夹、另存为都经文件选择门户，选中的文件经文档门户交给应用；清单因此没有任何 `--filesystem`。拖放和「用轻阅打开」（`.desktop` 的 `%F`，flatpak 会改写成 `--file-forwarding`）同样经文档门户。deb / rpm / AppImage 仍默认用 GTK 对话框（`gtk-dialog` 特性），行为不变。

**这两项从 v2.15.0 之后的第一个桌面版开始才有**，v2.15.0 的源码里没有 `portal-dialog` 特性，按现在的清单构建会失败。所以首次提交要等下一个桌面版发布：发版后 `distribute.yml` 的 prepare 会用 `bump.mjs` 把 `packaging/` 换到新版本（也可以手动 `node packaging/bump.mjs --version X.Y.Z --sums SHA256SUMS --commit <tag 提交> --date <日期>`），再用新 tag 运行 `generate-sources.sh`。

首次提交步骤（在上面说的新版本发布之后）：

1. 按 [Submission](https://docs.flathub.org/docs/for-app-authors/submission) 流程：fork [flathub/flathub](https://github.com/flathub/flathub)，从 `new-pr` 分支建新分支，放入 `packaging/flatpak/` 的 `io.github.yzfly.LightRead.yml`、`.desktop`、`.metainfo.xml`（都已换到新版本），以及运行 `packaging/flatpak/generate-sources.sh vX.Y.Z` 生成的两个 json，开 PR 到 `new-pr` 分支，标题 `Add io.github.yzfly.LightRead`。
2. PR 里评论 `bot, build` 触发试构建。审核员会看权限、截图、文案、ID 验证，来回几轮很常见，常见需要一到几周。
3. 合并后 Flathub 新建 `flathub/io.github.yzfly.LightRead` 仓库并邀请 yzfly 为维护者。接受邀请，然后在 [Flathub 开发者页](https://flathub.org/developer-portal) 用 GitHub 登录完成 ID 验证（得到「已验证」标记）。
4. 加 secret `FLATHUB_TOKEN`。之后每次发版自动开更新 PR，主人看构建结果后合并。

其他审核时可能被问到的：
- 截图界面是中文。Flathub 的质量指引希望截图是英文界面；可以补几张英文界面的截图（轻阅有英文界面）。
- 许可证：轻阅是 AGPL-3.0-or-later；桌面版为 CBR 编进了 UnRAR 源码（`unrar` crate），它的许可证限制用途（不能用来重建 RAR 压缩）。如审核员问到，在 metainfo 的 `project_license` 里写成 `AGPL-3.0-or-later AND LicenseRef-proprietary=https://www.rarlab.com/license.htm` 之类，按审核员意见定。
- 网络权限（`--share=network`）用于书源、在线语音、AI 与同步；`--socket=pulseaudio` 用于听书。

## 上架后要改的地方

每个渠道真正能装以后，再把安装命令加到对外的地方（现在不加，免得读者照着命令装不上）：

1. `README.md` 与 `README.en.md` 的「下载与安装 / Install」表格下面加一段「用包管理器安装」，只列已经上架的渠道，例如：
   ```bash
   winget install yzfly.LightRead                 # Windows
   brew install --cask yzfly/tap/lightread        # macOS（进官方库后改为 brew install --cask lightread）
   yay -S lightread-bin                           # Arch Linux
   flatpak install flathub io.github.yzfly.LightRead
   ```
2. 官网 `site/index.html` 的 `#download` 区，在 Windows / macOS / Linux 三张卡片里各加一行命令（`<code>`），并在下方「所有版本」那行加上 Flathub 页面链接 `https://flathub.org/apps/io.github.yzfly.LightRead`；同步更新 `llms.txt` / `llms-full.txt` 里的安装说明（`scripts/build-site.mjs` 生成的部分会随 README / 手册更新）。
3. `docs/installation.md` 对应平台加上包管理器安装与升级方式；提醒包管理器装的轻阅用包管理器升级。

## 已知问题

- v2.15.0 及更早的 Linux 包（deb / rpm / AppImage）的 `.desktop` 没有 `%F`，之后的版本由 `src-tauri/linux/lightread.desktop` 模板补上。
- 用包管理器装的轻阅仍会在应用内提示更新。winget 下无害：装的是同一个安装包，winget 从注册表读到新版本。Homebrew 下也能用，只是 brew 仍记着旧版本，下次 `brew upgrade` 会把同一版本再装一遍。Flatpak 版不检查更新（见上文）。AUR 包装的是 deb，应用内仍会提示下载 deb / AppImage，读者应改用 `yay -Syu` 升级；需要时可再给 AUR 构建设同样的 `LIGHTREAD_DISTRIBUTION`，但那要从源码构建（另起 `lightread` 包），重打的 `-bin` 包做不到。
