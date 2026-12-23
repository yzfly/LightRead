import Dexie from 'dexie'
import { ref, watch } from 'vue'

const db = new Dexie('lightread-wallpapers')
db.version(1).stores({ images: '' })
const images = db.table<Blob, string>('images')

export async function storeWallpaper(file: File) {
  const image = new Image()
  image.src = URL.createObjectURL(file)
  try {
    await image.decode()
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 2048 / Math.max(image.width, image.height))
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', .86))
    if (!blob) throw new Error('image')
    return await images.add(blob, crypto.randomUUID())
  } finally { URL.revokeObjectURL(image.src) }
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
