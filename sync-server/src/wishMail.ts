import PostalMime from 'postal-mime'
import { bump, sha256Hex, today, type Env } from './index'
import { deliverEmail } from './wishes'
import { formatBeijingDateTime } from './wishMailTime'

/** 每天最多收多少封。发件地址可以随意伪造，按人限流之外还要有总量 */
const DAILY_MAIL_LIMIT = 300
export const WISH_MAILBOX = 'lightread@inbox.jiangshu.ai'

const extensions = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['application/zip', 'zip'],
])

interface IncomingMail {
  to: string
  from: string
  rawSize: number
  raw: ReadableStream<Uint8Array>
  setReject(reason: string): void
}

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

async function forwardToAuthor(
  env: Env,
  sender: string,
  content: string,
  files: File[],
  originalDate: string | undefined,
  receivedAt: number,
): Promise<void> {
  if (!env.RESEND_API_KEY || !env.AUTHOR_EMAIL) return
  try {
    const attachments = await Promise.all(files.map(async (file) => ({
      filename: file.name,
      content: base64(new Uint8Array(await file.arrayBuffer())),
    })))
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: env.MAIL_FROM,
        to: [env.AUTHOR_EMAIL],
        subject: `轻阅许愿箱 · ${formatBeijingDateTime(receivedAt)}`,
        text:
          `反馈时间（邮件声明）：${formatBeijingDateTime(originalDate)}\n` +
          `轻阅收到时间：${formatBeijingDateTime(receivedAt)}\n` +
          `发件人（未验证）：${sender}\n\n${content}`,
        ...(attachments.length ? { attachments } : {}),
      }),
    })
    if (!res.ok) console.warn('wish mail forward failed', res.status)
  } catch (error) {
    console.warn('wish mail forward error', error instanceof Error ? error.message : String(error))
  }
}

// Use the SMTP envelope, never the user-controlled To header. Only the parsed
// plain text and approved file formats are persisted. A copy is forwarded to
// the author's mailbox after the wish is stored.
export async function receiveWishMail(message: IncomingMail, env: Env) {
  if (message.to.toLowerCase() !== WISH_MAILBOX || !message.from)
    return message.setReject('Unknown recipient or missing sender')
  if (message.rawSize > 12 * 1024 * 1024) return message.setReject('Maximum message size is 12 MiB')
  const receivedAt = Date.now()

  let mail
  try {
    mail = await PostalMime.parse(message.raw, {
      maxNestingDepth: 12,
      maxPartCount: 64,
      maxHeadersSize: 128 * 1024,
      forceRfc822Attachments: true,
    })
  } catch {
    return message.setReject('Invalid email. Send a plain text message.')
  }
  // 自己发出的通知若被转回来，再入库会再发通知，形成循环
  const own = (/<([^>]+)>/.exec(env.MAIL_FROM)?.[1] ?? env.MAIL_FROM).trim().toLowerCase()
  if (mail.from?.address?.toLowerCase() === own) return

  const files: File[] = []
  let size = 0
  for (const part of mail.attachments) {
    const ext = extensions.get(part.mimeType)
    const name = part.filename || (ext ? 'attachment-' + (files.length + 1) + '.' + ext : '')
    if (!name || !(part.content instanceof ArrayBuffer)) return message.setReject('Unsupported attachment')
    size += part.content.byteLength
    if (files.length >= 3 || size > 8 * 1024 * 1024)
      return message.setReject('Maximum 3 attachments and 8 MiB combined')
    files.push(new File([part.content], name))
  }
  const sender = (mail.from?.address || message.from).replace(/[\r\n\0]/g, '')
  const body = (mail.text || mail.html?.replace(/<[^<>]*>/g, ' ') || '').trim()
  const content = [mail.subject, body].filter(Boolean).join('\n').trim()
  if (!content && !files.length) return message.setReject('Empty message')
  const text = '发件人（未验证） ' + sender + '\n' + content
  if (text.length > 4000) return message.setReject('Message too long. Shorten the text or use a ZIP attachment.')

  const day = today()
  const senderId = await sha256Hex(day + ':' + message.from.toLowerCase())
  if ((await bump(env.DB, 'wish-mail:' + senderId, day)) > 40 || (await bump(env.DB, 'wish-mail:all', day)) > DAILY_MAIL_LIMIT)
    return message.setReject('Daily limit exceeded')
  const id =
    mail.messageId ||
    JSON.stringify([
      mail.date,
      content,
      await Promise.all(
        files.map(async (file) => [
          file.name,
          Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))),
        ]),
      ),
    ])
  const response = await deliverEmail(env, await sha256Hex(JSON.stringify([sender, id])), text, files, sender)
  if (response.status === 400) return message.setReject('Check message and attachments. Use PNG, JPEG, WebP or ZIP.')
  if (!response.ok) throw Error('Could not save wish email')
  await forwardToAuthor(env, sender, content, files, mail.date, receivedAt)
}
