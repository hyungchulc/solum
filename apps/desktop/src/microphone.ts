import { onMicrophoneDenied } from './devicePermissions'

/** What uses the microphone. The meeting assistant only gets what the captions hear, so it is none of them. */
export type MicrophoneUse = 'recording' | 'captions'
/** Why it was taken from who had it: the device is gone, such as unplugged, the computer does not let Solum have it any more, or Solum went incognito or left it. */
export type MicrophoneEnd = 'gone' | 'denied' | 'incognito'
export interface MicrophoneHold {
  /** The one stream of all who hold it. The first one asks for it. Rejects when the hold is over by then. */
  stream: () => Promise<MediaStream>
  release: () => void
}
/** Somebody else has it, and the two cannot share it. Nothing was opened. */
export class MicrophoneBusy extends Error {
  constructor(readonly by: MicrophoneUse) { super('The microphone is used for: ' + by) }
}

/**
 * The one owner of the microphone in this window. It is opened once, however many use it, and closed when the last one lets go. It
 * starts nothing: a hold that was taken away stays so, and only a press of the user makes another one.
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
    unwatch?.(); unwatch = undefined
  }
  const end = (why: MicrophoneEnd) => {
    const mine = [...holders]
    // First, so that whoever is told finds a microphone that is closed.
    holders.clear(); close()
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
  /** Each use begins only once at a time, which who uses it sees to, so nobody is in the way of itself. */
  const blocks = (use: MicrophoneUse, alone: boolean) => [...holders].find(holder => holder.use !== use && (alone || holder.alone))?.use

  return {
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    used: () => holders.size > 0,
    /** Who has it now and would be in the way, to say so before anybody presses anything. */
    blocks,
    /** Only after a press of the user. `alone` for what opens the microphone by itself and cannot take this stream. Opens nothing yet. */
    hold(use: MicrophoneUse, alone: boolean, ended: (why: MicrophoneEnd) => void): MicrophoneHold {
      const by = blocks(use, alone)
      if (by) throw new MicrophoneBusy(by)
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
          if (!holders.size) close()
          tell()
        },
      }
    },
    /** Takes it from everybody. */
    end,
  }
}

export const microphone = createMicrophone()
