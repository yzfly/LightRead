# Mac App Store 商店资料

App Store Connect 里「轻阅 LightRead」（6834682317）macOS 版本的文案、审核备注与截图源文件。改资料先改这里，再填进 App Store Connect；API 密钥没有写权限，这些都在网页上填（MacAir 的 ego-browser）。

| 文件 | 内容 | ASC 里的状态 |
| --- | --- | --- |
| `zh-Hans.md` | 简体中文：副标题、宣传文本、关键词、描述、网址 | 2.15.0 已填（副标题在 App 信息，iOS 与 macOS 共用） |
| `en-US.md` | 英文（美国） | 还没有加：新增语言会改动 iOS 与 macOS 共用的 App 信息，等主人确认 |
| `review-notes.md` | 审核备注（英文）与是否需要演示账号 | 备注已填；联系人已填，「需要登录」已取消（联系人信息只在 ASC 里，不入库） |
| `screenshots/zh-Hans/` | Mac 截图 6 张，2560×1600：书库、点睛阅读、PDF、听书、书源、AI 助手（本机模型） | 已上传，ASC 里 6 张均为 COMPLETE |

截图取自 `store/mas` 构建的商店版界面（验收包只多了遥控通道、bundle id 不同，界面与商店包相同），用公版书：古登堡计划的《西遊記》《紅樓夢》《道德經》《羅生門》《爱丽丝漫游奇境》、Standard Ebooks 的 *Pride and Prejudice*（CC0），PDF 是美国政府出版物 NIST SP 800-63-3（不受版权保护）。不出现 Edge 朗读、更新器、个人信息。做法见 `docs/mac-app-store.md`「沙盒验收」：窗口外框 1280×800 点（`tauri` 的 `height` 在 macOS 上按外框算），`screencapture -o -l<窗口号>` 只截应用窗口。

AI 助手那张用的是本机模型 Qwen3.5 4B（离线）：拍摄时内置 AI 试用通道被上游限流（`429 RPM limit exceeded`），试用通道只接受一个模型，换不了。

文案只写商店版真实具备的功能。PDF 取文字乱序的问题已在构建 29961052 修好（#40），沙盒里验证过 PDF 翻译，文案已把 PDF 逐页对照翻译写回去。

## 问卷与 App 信息（2026-12-19 按主人确认的草稿填写）

- App 隐私：收集 7 类数据，都不用于追踪。邮箱、用户 ID、其他用户内容、客户支持、其他诊断数据用于 App 功能、关联身份；设备 ID 用于分析与 App 功能、不关联；产品交互用于分析、不关联。隐私政策网址已填。**还没有点「发布」**。与 `src-tauri/PrivacyInfo.xcprivacy` 一致，改一处要同时改另一处。
- 年龄分级：各项都答「无 / 否」，算出 4+。
- 内容版权：包含第三方内容并拥有必要权利。
- 类别：主要类别「图书」。版权行「2026 云中江树」。
- 出口合规：构建里有 `ITSAppUsesNonExemptEncryption=false`，ASC 没有再问。
