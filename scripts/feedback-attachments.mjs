// Local file names for attachments that readers sent. Anyone can write to the mailbox, so neither the sender's
// file name nor its extension decides anything here: the type comes from the first bytes.
const has = (b, at, text) => b.subarray(at, at + text.length).equals(Buffer.from(text, 'latin1'))

export function attachmentType(b) {
  if (has(b, 0, '\x89PNG\r\n\x1a\n')) return 'png'
  if (has(b, 0, '\xff\xd8\xff')) return 'jpg'
  if (has(b, 0, 'RIFF') && has(b, 8, 'WEBP')) return 'webp'
  if (has(b, 0, 'PK\x03\x04') || has(b, 0, 'PK\x05\x06')) return 'zip'
  return 'bin'
}

export const attachmentName = (feedbackId, n, bytes) =>
  `feedback-${String(feedbackId).replace(/[^a-f0-9]/gi, '').slice(0, 8)}-${n + 1}.${attachmentType(bytes)}`
