/**
 * Text of a PDF page for reading aloud. A PDF only knows printed lines, and a speech engine pauses at a space, so a
 * line end inside Chinese or Japanese text must disappear and not become a space.
 */
const CJK = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u3000-\\u303f\\uff01-\\uff65“”‘’…—]'
const CJK_GAP = new RegExp(`(${CJK})\\s+(?=${CJK})`, 'gu')

export function pdfSpeechText(page: string): string {
  return page
    // PDFium's mark for a hyphen that only splits a word at the line end
    .replace(/[\u0002\ufffe]\s*/g, '')
    .replace(CJK_GAP, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}
