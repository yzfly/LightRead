// Checks for the iOS app icons in src-tauri/icons/ios. They are made by scripts/build-icons.mjs.
// iOS icons must be opaque squares (the system rounds them); the App Store rejects a large icon with an alpha channel.
// build-ios.mjs checks again before packaging.

/** IHDR 颜色类型带 alpha (4 / 6) 或有 tRNS 块都算透明 */
export function pngHasAlpha(png) {
  const colorType = png[25]
  return colorType === 4 || colorType === 6 || png.includes(Buffer.from('tRNS'))
}

/** AppIcon-60x60@3x.png → 180; AppIcon-512@2x.png → 1024 */
export function iconPixels(name) {
  const match = name.match(/^AppIcon-([\d.]+)(?:x[\d.]+)?@(\d)x(?:-\d)?\.png$/)
  if (!match) throw new Error(`认不出图标尺寸: ${name}`)
  return Math.round(Number(match[1]) * Number(match[2]))
}
