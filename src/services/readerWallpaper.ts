import Dexie from 'dexie'
import { ref, watch } from 'vue'
import { photoToJpeg } from './imageFile.ts'

const db = new Dexie('lightread-wallpapers')
db.version(1).stores({ images: '' })
const images = db.table<Blob, string>('images')

export async function storeWallpaper(file: File) {
  return images.add(await photoToJpeg(file, 2048, 0.86), crypto.randomUUID())
}

// A book layout may still point to a previous global image. Keep shared images
// until the last reference disappears, including after reopening the app.
function releaseWallpaper(key: string, globalKey: string) {
  if (!key || key === globalKey) return
  for (const name of Object.keys(localStorage)) {
    if (name.startsWith('lightread.layout.') && localStorage.getItem(name)?.includes(key)) return
  }
  void images.delete(key).catch(() => {})
}

export function useWallpaper(getKey: () => string, globalKey: () => string) {
  const url = ref('')
  watch(getKey, async (key, old, cleanup) => {
    if (old) releaseWallpaper(old, globalKey())
    let cancelled = false
    url.value = ''
    cleanup(() => {
      cancelled = true
      if (url.value) URL.revokeObjectURL(url.value)
    })
    if (!key) return
    const blob = await images.get(key).catch(() => null)
    if (blob && !cancelled) url.value = URL.createObjectURL(blob)
  }, { immediate: true })
  return url
}
