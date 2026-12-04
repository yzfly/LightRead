/**
 * 打开云端书目 (issue #31): 路由守卫 (router/index.ts) 进阅读页之前调用. 书籍文件还在云端时
 * 弹出下载窗口 (components/BookDownloadHost.vue), 下完再进阅读页; 失败可重试, 取消则留在原页面.
 * 所有打开书的入口都经过路由, 阅读页本身不用管文件在不在本机.
 */
import { nextTick, reactive } from 'vue'
import { getStorage } from '../storage'
import { t } from '../i18n'
import { errorText } from './errorText'
import { logEvent } from './diagnostics'

export const bookDownload = reactive({
  open: false,
  title: '',
  /** 0–1; null 为进度未知 (网页版 / 服务器没给文件大小) */
  progress: null as number | null,
  /** 失败原因 (已翻译); 有值时窗口显示「重试」 */
  error: '',
})

let decide: ((retry: boolean) => void) | null = null
/** 当前这次打开; 新的打开开始后, 旧的不再改窗口 */
let active: object | null = null

export const retryBookDownload = () => decide?.(true)
export const cancelBookDownload = () => decide?.(false)

/** 书可以打开了返回 true; 用户取消返回 false (导航中止). 取消后已开始的下载在后台继续, 下完就是本机的书 */
export async function prepareBookForReading(id: string): Promise<boolean> {
  const book = await (await getStorage()).getBook(id)
  if (!book?.cloudHash) return true
  const { ensureBookFile } = await import('./sync')
  const me = {}
  active = me
  Object.assign(bookDownload, { open: true, title: book.title, progress: null, error: '' })
  try {
    for (;;) {
      const userChoice = new Promise<boolean>(resolve => { decide = resolve })
      try {
        const downloaded = ensureBookFile(id, fraction => {
          if (active === me) bookDownload.progress = fraction
        }).then(() => true)
        downloaded.catch(() => { /* 取消之后才失败: 没人等了 */ })
        // 下载中只有「取消」: userChoice 在这里只会是 false
        if (await Promise.race([downloaded, userChoice])) return true
        return false
      } catch (err) {
        logEvent('warn', 'sync', `book download failed code=${(err as { code?: string })?.code ?? 'other'}`, err)
        if (active !== me) return false
        bookDownload.error = errorText(err, t('sync.failed'))
        bookDownload.progress = null
        if (!(await userChoice)) return false
        bookDownload.error = ''
      }
    }
  } finally {
    if (active === me) {
      active = null
      decide = null
      bookDownload.open = false
      // 先让窗口卸载 (它的导航拦截随之移除), 再放行这次导航
      await nextTick()
    }
  }
}
