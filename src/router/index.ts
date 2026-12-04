import { createRouter, createWebHashHistory } from 'vue-router'

// Tauri 生产环境走 file 协议, 统一使用 hash 路由
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/library' },
    { path: '/library', component: () => import('../views/LibraryView.vue') },
    { path: '/papers', component: () => import('../views/LibraryView.vue'), meta: { kind: 'paper' } },
    { path: '/read-paper/:id', component: () => import('../views/PaperReaderView.vue') },
    { path: '/read/:id', component: () => import('../views/ReaderView.vue') },
    // 旧版 /read-pdf 已并入论文阅读器 (PDF 统一引擎)
    { path: '/read-pdf/:id', redirect: to => `/read-paper/${to.params.id}` },
    { path: '/read-djvu/:id', component: () => import('../views/DjvuReaderView.vue') },
    { path: '/catalogs', component: () => import('../views/CatalogView.vue') },
    { path: '/stats', component: () => import('../views/StatsView.vue') },
    // 互传 (设备间发送文字 / 链接 / 文件; ?code=123456 直接取件)
    { path: '/transfer', component: () => import('../views/TransferView.vue') },
    { path: '/settings', component: () => import('../views/SettingsView.vue') },
    { path: '/manual', component: () => import('../views/ManualView.vue') },
  ],
})

// 打开时下载 (issue #31): 所有打开书的入口都经过这里, 书籍文件还在云端时先下载, 下完再进阅读页
const READER_PATH = /^\/read(?:-paper|-djvu)?\//
router.beforeEach(async to => {
  const id = to.params.id
  if (!READER_PATH.test(to.path) || typeof id !== 'string' || !id) return
  const { prepareBookForReading } = await import('../services/bookDownload')
  return prepareBookForReading(id)
})
