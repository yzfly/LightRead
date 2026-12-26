# 国内下载：先 CNB，再 GitCode，最后 GitHub

国内读者默认从腾讯 CNB 下载（`https://cnb.cool/langgpt/LightRead/-/releases`，2026-12-26 用户要求）。CNB 下不动时自动换到原来的 GitCode 镜像，再不行用 GitHub。读者不用自己选。

## 谁来选线路

| 入口 | 规则 |
|---|---|
| 官网固定链接 `code.jiangshu.ai/LightRead/download/<平台>` | 大陆访问走国内线路，其他地区走 GitHub。`?mirror=cn`、`?mirror=gitcode`、`?mirror=github` 可以指定 |
| 应用内更新 | 国内时区：CNB → GitCode → GitHub。其他地区：GitHub → CNB → GitCode → GitHub |
| 「关于」页的安装包链接 | 国内打开 `/download/file/<tag>/<文件名>?mirror=cn`，由固定链接服务选线路 |

已发布的旧版本应用只认 GitHub 和 GitCode，所以 **GitCode 每次发版仍要同步**。

## 额度用完怎么换线路

CNB 组织每月有 100 GiB 免费对象存储。官方文档只说用尽后「相关能力将受限」，没写下载会返回什么，也没列下载流量限制，所以不按某个错误码判断，而是看能不能真的下载：

- **固定链接**：跳转前向 CNB 取这个文件的第一个字节，同时确认 `SHA256SUMS` 在。取不到、4 秒没回应或返回网页都算不可用，改走 GitCode。结果缓存 1 分钟。
- **应用内**：报错、连不上、中途停住，或开始 10 秒后平均不到 256 KB/s，就换下一个源。CNB 和 GitCode 的安装包必须通过 `SHA256SUMS` 校验。

CNB 的附件地址拒绝带 `Origin` 头的请求（403）。网页脚本因此不能直接探测 CNB，应用的原生请求对 CNB 去掉了这个头（`src/services/net.ts`，Cargo 特性 `unsafe-headers`）。

## 发版时

GitHub Release 公开后，在本机运行：

```bash
scripts/mirror-cn.sh vX.Y.Z app-vX.Y.Z ios-vX.Y.Z
```

自签 IPA 用独立的 `ios-vX.Y.Z` 标签发布，见[打包和校验步骤](testing/ios-simulator.md)。官网 `/download/ipa` 取最新已发布且包含自签 IPA 和清单的版本，`/download/ios` 仍指向 TestFlight。

脚本同时传 CNB 和 GitCode，逐个回下载校验 SHA-256，可以重复执行。只看 CNB 是否完整：`python3 scripts/mirror-cnb-cli.py vX.Y.Z`（只读）。

CNB 脚本先建草稿，文件齐全且摘要都与 GitHub 一致才公开，不覆盖已有附件。CNB 仓库只放下载说明，不含源码，标签指向说明文档的提交。

查看用量：`cnb charge get-volume --slug langgpt`。免费额度按整个组织计算，和其他仓库共用。
