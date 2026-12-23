import PostalMime from 'postal-mime'
import { bump, sha256Hex, today, type Env } from './index'
import { deliverEmail } from './wishes'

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

// Use the SMTP envelope, never the user-controlled To header. Only the parsed
// plain text and approved file formats are persisted. No auto-reply or forwarding.
export async function receiveWishMail(message: IncomingMail, env: Env) {
  if (message.to.toLowerCase() !== WISH_MAILBOX || !message.from)
    return message.setReject('Unknown recipient or missing sender')
  if (message.rawSize > 12 * 1024 * 1024) return message.setReject('Maximum message size is 12 MiB')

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
  const senderId = await sha256Hex(day + ':' + sender.toLowerCase())
  if ((await bump(env.DB, 'wish-mail:' + senderId, day)) > 40) return message.setReject('Daily limit exceeded')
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
  const response = await deliverEmail(env, await sha256Hex(JSON.stringify([sender, id])), text, files)
  if (response.status === 400) return message.setReject('Check message and attachments. Use PNG, JPEG, WebP or ZIP.')
  if (!response.ok) throw Error('Could not save wish email')
}
