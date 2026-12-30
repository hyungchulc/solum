import { onMicrophoneDenied } from './devicePermissions'

/** What uses the microphone. The meeting assistant only gets what the captions hear, so it is none of them. */
export type MicrophoneUse = 'recording' | 'captions' | 'voice'
/** Why it was taken from who had it: the device is gone, such as unplugged, the computer does not let Solum have it any more, or Solum went incognito or left it. */
export type MicrophoneEnd = 'gone' | 'denied' | 'incognito'
export interface MicrophoneHold {
  /** The one stream of all who hold it. The first one asks for it. Rejects when the hold is over by then. */
  stream: () => Promise<MediaStream>
  release: () => void
}
/**
 * The one owner of the microphone in this window. It is opened once, however many use it, and closed when the last one lets go. It
 * starts nothing: a hold that was taken away stays so, and only a press of the user makes another one.
 *
 * The speech recognition of macOS opens the microphone by itself and takes no stream. It holds it too (`alone`), so that everything that
 * takes the microphone away takes it from both. The user may want help in a meeting that is being recorded, so neither keeps the other out.
 */
export function createMicrophone(ask = () => navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })) {
  interface Holder { use: MicrophoneUse; alone: boolean; ended: (why: MicrophoneEnd) => void }
  const holders = new Set<Holder>(), listeners = new Set<() => void>()
  let opening: Promise<MediaStream> | undefined, stream: MediaStream | undefined, unwatch: (() => void) | undefined
  const tell = () => listeners.forEach(listener => listener())
  const switchOff = (gone: MediaStream) => gone.getTracks().forEach(track => { track.onended = null; track.stop() })
  const close = () => {
    const gone = stream
    opening = stream = undefined
    if (gone) switchOff(gone)
  }
  const unwatchAll = () => { unwatch?.(); unwatch = undefined }
  const end = (why: MicrophoneEnd) => {
    const mine = [...holders]
    // First, so that whoever is told finds a microphone that is closed.
    holders.clear(); close(); unwatchAll()
    mine.forEach(({ ended }) => ended(why))
    if (mine.length) tell()
  }
  function open(): Promise<MediaStream> {
    const mine: Promise<MediaStream> = opening ??= (async () => ask())().then(found => {
      // The answer to the question for the microphone can come after everybody has changed their mind.
      if (opening !== mine) { switchOff(found); throw new DOMException('Nobody wants the microphone any more.', 'AbortError') }
      stream = found
      found.getTracks().forEach(track => { track.onended = () => end('gone') })
      return found
    }, (error: unknown) => { if (opening === mine) opening = undefined; throw error })
    return mine
  }

  return {
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    used: () => holders.size > 0,
    /** Who else has it now while the two cannot share one stream, to say so before anybody presses anything. */
    beside: (use: MicrophoneUse, alone: boolean) => [...holders].find(holder => holder.use !== use && (alone || holder.alone))?.use,
    /** Only after a press of the user. `alone` for what opens the microphone by itself and cannot take this stream. Opens nothing yet. */
    hold(use: MicrophoneUse, alone: boolean, ended: (why: MicrophoneEnd) => void): MicrophoneHold {
      const mine: Holder = { use, alone, ended }
      holders.add(mine)
      unwatch ??= onMicrophoneDenied(() => end('denied'))
      tell()
      return {
        stream: async () => {
          if (holders.has(mine)) { const found = await open(); if (holders.has(mine)) return found }
          throw new DOMException('This hold of the microphone is over.', 'AbortError')
        },
        release() {
          if (!holders.delete(mine)) return
          if (![...holders].some(holder => !holder.alone)) close()
          if (!holders.size) unwatchAll()
          tell()
        },
      }
    },
    /** Takes it from everybody. */
    end,
  }
}

export const microphone = createMicrophone()
