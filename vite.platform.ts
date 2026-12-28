import type { Plugin } from 'vite'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** A native desktop target always wins over a preview override. Never infer UI from window size. */
export function uiTarget(env: Record<string, string | undefined>): 'desktop' | 'mobile' {
  if (env.TAURI_ENV_PLATFORM) return ['android', 'ios'].includes(env.TAURI_ENV_PLATFORM) ? 'mobile' : 'desktop'
  return env.LIGHTREAD_UI === 'mobile' ? 'mobile' : 'desktop'
}

export function mobileUi(root = fileURLToPath(new URL('.', import.meta.url))): Plugin {
  const src = resolve(root, 'src')
  const entries: string[] = JSON.parse(readFileSync(resolve(src, 'mobile/overrides.json'), 'utf8'))
  const overrides = new Map(entries.map(file => [resolve(src, file), resolve(src, 'mobile', file)]))
  return {
    name: 'lightread:mobile-ui',
    enforce: 'pre',
    resolveId(source, importer) {
      const [id, query] = source.split('?')
      const absolute = id.startsWith('.') && importer ? resolve(dirname(importer.split('?')[0]!), id)
        : id.startsWith('/src/') ? resolve(root, id.slice(1)) : id
      for (const candidate of [absolute, `${absolute}.ts`, `${absolute}.vue`, resolve(absolute, 'index.ts')]) {
        const mobile = overrides.get(candidate)
        if (mobile) return mobile + (query ? `?${query}` : '')
      }
      return null
    },
    // The App bundles no font files: 宋体 / 楷体 / 得意黑 download on demand with their licenses (src/mobile/data/font-catalog.json).
  }
}

/** The native speech client (src-tauri/src/mobile/edge_gec.rs, LGPL-3.0 port of edge-tts) ships in every
 *  native build, desktop and App alike, so its license texts go into every bundle. */
export function nativeLicenses(root = fileURLToPath(new URL('.', import.meta.url)), { desktopFonts = false } = {}): Plugin {
  return {
    name: 'lightread:native-licenses',
    apply: 'build',
    generateBundle() {
      for (const name of ['edge-tts-LICENSE.txt', 'edge-tts-COPYING.txt']) {
        this.emitFile({ type: 'asset', fileName: `licenses/${name}`, source: readFileSync(resolve(root, 'src-tauri/src/mobile', name)) })
      }
      this.emitFile({ type: 'asset', fileName: 'licenses/ocr.txt', source: readFileSync(resolve(root, 'src-tauri/src/pdf_ocr/LICENSE.txt')) })
      // 桌面界面的展示字体子集 (src/assets/fonts) 的许可; App 不带字体文件, 许可随下载的字体包一起 (src/mobile/data/font-catalog.json)
      if (desktopFonts) {
        // 桌面原生 CBR 解包链接了 RARLAB UnRAR (src-tauri/src/comic.rs)
        this.emitFile({ type: 'asset', fileName: 'licenses/unrar-LICENSE.txt', source: readFileSync(resolve(root, 'src-tauri/src/unrar-LICENSE.txt')) })
        this.emitFile({ type: 'asset', fileName: 'fonts/WenKai-LICENSE.txt', source: readFileSync(resolve(root, 'src/assets/fonts/WenKai-LICENSE.txt')) })
        this.emitFile({ type: 'asset', fileName: 'fonts/NotoSerif-LICENSE.txt', source: readFileSync(resolve(root, 'src/assets/fonts/NotoSerif-LICENSE.txt')) })
        this.emitFile({ type: 'asset', fileName: 'fonts/Inter-LICENSE.txt', source: readFileSync(resolve(root, 'src/assets/fonts/Inter-LICENSE.txt')) })
        this.emitFile({ type: 'asset', fileName: 'fonts/SmileySans-LICENSE.txt', source: readFileSync(resolve(root, 'src/assets/fonts/SmileySans-LICENSE.txt')) })
      }
    },
  }
}
