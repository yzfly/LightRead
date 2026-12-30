import type { BookMeta } from '../storage/types.ts'

interface ReaderView {
  init(options: { lastLocation?: string | { fraction: number } }): Promise<void>
  goToFraction(progress: number): Promise<void>
}

/** Restore the saved position for a reflowable or fixed-layout book. */
export async function restoreReaderLocation(
  view: ReaderView, saved: Pick<BookMeta, 'format' | 'location' | 'progress'>, staleTextLocation: boolean,
) {
  // Relocation during init may update the stored reading progress.
  const { format, location, progress } = saved
  if (staleTextLocation || (!location && progress)) {
    await view.init({})
    if (progress) await view.goToFraction(progress)
    return
  }
  try {
    await view.init({ lastLocation: location })
  } catch (error) {
    // Correcting a TXT's encoding can shorten a text node or remove it entirely.
    // The DOM exception may come from the chapter iframe's realm.
    const { name, message } = (error ?? {}) as { name?: string; message?: string }
    const invalidRange = name === 'IndexSizeError'
      || (name === 'TypeError' && /set(?:Start|End).*Range|Range\.set(?:Start|End)/.test(message ?? ''))
    if (format !== 'txt' || !location?.startsWith('epubcfi(') || !invalidRange) throw error
    // Foliate's empty init advances one page if the chapter already mounted.
    await view.init({ lastLocation: { fraction: progress || 0 } })
  }
}
