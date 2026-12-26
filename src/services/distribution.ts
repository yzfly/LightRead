/**
 * 发行渠道: 构建时的 LIGHTREAD_DISTRIBUTION (vite 常量 __APP_DISTRIBUTION__)。
 * 空串是我们自己发的安装包; 'flatpak' 由 Flathub 更新; 'mas' 是 Mac App Store 版
 * (沙盒 + 审核, 构建见 scripts/build-macos-mas.mjs, 原生层对应 Cargo 特性 mas)。
 * 只按构建期常量判断, 不按运行时有没有沙盒猜。没有依赖, 纯函数测试可以直接加载。
 */
export type Distribution = '' | 'flatpak' | 'mas'

export const appDistribution = (): Distribution =>
  (typeof __APP_DISTRIBUTION__ !== 'undefined' ? __APP_DISTRIBUTION__ : '') as Distribution

/** Mac App Store 版 */
export const isMasBuild = (): boolean => appDistribution() === 'mas'

/** Edge 在线朗读: 商店版不提供 (2026-12-18 用户决定, 原生层也不编译), 默认改用系统语音或本机语音 */
export const edgeTtsOffered = (): boolean => !isMasBuild()
