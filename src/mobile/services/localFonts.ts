/**
 * App 的「导入本机字体」(issue #30): 选文件 → 校验 → 存进应用数据 → 加入字体列表并选用; 也负责删除。
 * 排版面板的「导入字体…」和「更多字体」里的本机字体分组都走这里。
 */
import { t } from '../../i18n'
import { logEvent } from '../../services/diagnostics'
import type { useSettings } from '../../stores/settings'
import { toast } from './toast'
import { deleteFontFile, importFontFile, NotAFontError, pickFontFile, type CustomFont } from './fonts'
import { withImportedFont } from './fontImportCore'

type Settings = ReturnType<typeof useSettings>

/** 选一个字体文件导入并设为正文字体; 取消返回 null, 失败已提示 */
/** onPicked: 选好文件、开始导入时调用 (旧 WebView 取消选择时没有任何事件, 调用方不能在选择期间就进入忙碌状态) */
export async function importLocalFont(settings: Settings, onPicked?: () => void): Promise<CustomFont | null> {
  try {
    const file = await pickFontFile()
    if (!file) return null
    onPicked?.()
    const font = await importFontFile(file)
    const { list, replaced } = withImportedFont(settings.customFonts, font)
    settings.customFonts = list
    if (replaced && !list.some(item => item.file === replaced.file)) await deleteFontFile(replaced).catch(error => logEvent('warn', 'fonts', 'old font file not removed', error))
    settings.setReaderPreference('fontFamily', `custom:${font.name}`)
    toast(t('reader.fontImported', { name: font.name }), 'success')
    return font
  } catch (error) {
    logEvent('warn', 'fonts', 'import failed', error instanceof NotAFontError ? 'not a font' : error)
    toast(error instanceof NotAFontError ? error.message : t('reader.fontImportFailed', { msg: error instanceof Error ? error.message : String(error) }), 'error', 5000)
    return null
  }
}

/** 从字体列表移除并删除文件; 正在用它时正文换回默认字体 */
export async function removeLocalFont(settings: Settings, font: CustomFont) {
  settings.customFonts = settings.customFonts.filter(item => item !== font && item.name !== font.name)
  if (settings.readerPrefs.fontFamily === `custom:${font.name}`) settings.setReaderPreference('fontFamily', '')
  // 同一个文件改名再导入时两项共用文件: 还有别的项在用就留着
  if (settings.customFonts.some(item => item.file === font.file)) return
  try {
    await deleteFontFile(font)
  } catch (error) {
    logEvent('warn', 'fonts', 'font file not removed', error)
  }
}
