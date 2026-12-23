import { accountApiBase, accountState } from './account'
import { logEvent } from './diagnostics'
import { saveFileAs, isAndroidApp, shareFile } from './shareOut'
import { t } from '../i18n'

export interface WishFile {
  id: string
  name: string
  size: number
}
export interface WishSummary {
  id: string
  title: string
  state: string
  updated: number
  expires: number | null
  revision: number
  lastAuthor: string
}
export interface Wish extends Pick<WishSummary, 'id' | 'state' | 'expires' | 'revision'> {
  parent: string | null
  messages: { author: string; text: string; at: number; files: WishFile[] }[]
}
export const wishUrl = () => accountApiBase() + '/v1/wishes'

async function request(path: string, method: string, body?: FormData) {
  const token = accountState.token
  if (!token) throw Error(t('wish.login'))
  let r: Response
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 60000)
  try {
    r = await fetch(wishUrl() + path, {
      method,
      headers: { authorization: 'Bearer ' + token },
      body,
      redirect: 'error',
      signal: controller.signal,
    })
  } catch {
    logEvent('warn', 'wishes', 'network failure')
    throw Error(t('feedback.errOffline'))
  } finally {
    clearTimeout(timeout)
  }
  if (token !== accountState.token) throw Error(t('wish.login'))
  if (!r.ok) {
    logEvent('warn', 'wishes', 'request failed', r.status)
    const code = (await r.json().catch(() => ({}))).error
    throw Error(
      t(
        r.status === 401
          ? 'wish.login'
          : r.status === 429
            ? 'feedback.errRateLimited'
            : r.status === 409 || r.status === 404
              ? 'wish.changed'
              : r.status === 413 || code === 'invalid_file'
                ? 'wish.limit'
                : code === 'thread_full'
                  ? 'wish.full'
                  : 'feedback.errServer',
      ),
    )
  }
  return r
}

export async function wishes(offset = 0): Promise<{ items: WishSummary[]; more: boolean }> {
  return (await request('?offset=' + offset, 'GET')).json()
}
export async function getWish(id: string): Promise<Wish> {
  return (await request('/' + id, 'GET')).json()
}
export async function inviteAgent(parent?: string): Promise<{ id: string; secret: string; expires: number }> {
  const form = new FormData()
  if (parent) form.set('parent', parent)
  return (await request('/invite', 'POST', parent ? form : undefined)).json()
}
export async function discard(id: string) {
  await request('/' + id, 'DELETE')
}
export async function sendWish(text: string, files: File[], item?: Wish): Promise<{ id: string }> {
  const form = new FormData()
  form.set('text', text.trim())
  if (item) form.set('revision', String(item.revision))
  for (const file of files) form.append('file', file)
  const path = item ? '/' + item.id + (item.state === 'draft' ? '/confirm' : '/reply') : ''
  return (await request(path, 'POST', form)).json()
}
export async function downloadWish(id: string, file: WishFile) {
  const blob = await (await request('/' + id + '/file/' + file.id, 'GET')).blob()
  if (isAndroidApp()) await shareFile(blob, file.name, blob.type, file.name)
  else await saveFileAs(blob, file.name, { name: file.name, extensions: [file.name.split('.').pop()!] })
}
