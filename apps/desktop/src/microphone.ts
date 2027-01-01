import { onMicrophoneDenied } from './devicePermissions'
import { requestMicrophonePermission, type MicrophonePermission } from './microphonePermission'

/** What uses the microphone. The meeting assistant only gets what the captions hear, so it is none of them. `talk` is a conversation without hands. */
export type MicrophoneUse = 'recording' | 'captions' | 'voice' | 'talk'
/** Why it was taken from who had it: the device is gone, such as unplugged, the computer does not let Solum have it any more, or Solum went incognito or left it. */
export type MicrophoneEnd = 'gone' | 'denied' | 'incognito'
export interface MicrophoneHold {
  /** The one stream of all who hold it. The first one asks for it. Rejects when the hold is over by then. */
  stream: () => Promise<MediaStream>
  /** The one from before is gone, and another one is being looked for. */
  moving: () => boolean
  /** Opens it once more, for when it gives nothing at all any more, such as after the computer slept. */
  again: () => void
  release: () => void
}
/** Goes on with another microphone. `name` is not there when it is the same one again. */
export type MicrophoneMoved = (stream: MediaStream, name?: string) => void
/** After one was unplugged, a computer needs a moment for the next one, and a Bluetooth one after sleep a few. */
const TRIES = 6, TRY_MS = 1000
/** A question for the microphone that nobody answers would leave everybody with nothing and without a word. */
const ANSWER_MS = 20_000
/**
 * The one owner of the microphone in this window. It is opened once, however many use it, and closed when the last one lets go. It
 * starts nothing: a hold that was taken away stays so, and only a press of the user makes another one. A conversation makes one for each
 * of its turns after the one press that began it, and none after it has ended.
 *
 * When the device itself goes away, such as a headset that is unplugged, whoever can (`moved`) goes on with the one that the computer has
 * now, on the same hold. Everybody else, and everybody when there is none, is told that it is gone.
 *
 * The speech recognition of macOS opens the microphone by itself and takes no stream. It holds it too (`alone`), so that everything that
 * takes the microphone away takes it from both. The user may want help in a meeting that is being recorded, so neither keeps the other out.
 *
 * A conversation listens while the computer speaks, so its stream has the sound of the speakers taken out as far as the engine can. That
 * also changes what else is heard, so it is not for a recording: the stream goes with the conversation, and whoever comes gets a new one.
 */
export function createMicrophone(ask = (echoless: boolean) => navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, ...(echoless && { echoCancellation: true, noiseSuppression: true }) } }), askPermission: () => Promise<MicrophonePermission | undefined> = requestMicrophonePermission) {
  interface Holder { use: MicrophoneUse; alone: boolean; ended: (why: MicrophoneEnd) => void; moved?: MicrophoneMoved; streams?: boolean }
  const holders = new Set<Holder>(), listeners = new Set<() => void>()
  let opening: Promise<MediaStream> | undefined, stream: MediaStream | undefined, moving: Promise<void> | undefined, unwatch: (() => void) | undefined
  const tell = () => listeners.forEach(listener => listener())
  const switchOff = (gone: MediaStream) => gone.getTracks().forEach(track => { track.onended = null; track.stop() })
  const deviceOf = (of?: MediaStream) => of?.getTracks()[0]?.getSettings?.().deviceId
  /** An engine can go on with a device that is not there any more, and then gives only silence. */
  const look = () => {
    const mine = stream, id = deviceOf(mine)
    if (mine && id) void navigator.mediaDevices.enumerateDevices().then(all => {
      const inputs = all.filter(({ kind, deviceId }) => kind === 'audioinput' && deviceId)
      if (inputs.length && !inputs.some(({ deviceId }) => deviceId === id)) follow(mine)
    }).catch(() => undefined)
  }
  const close = () => {
    const gone = stream
    opening = stream = moving = undefined
    navigator.mediaDevices?.removeEventListener?.('devicechange', look)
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
  /**
   * The Mac app asks macOS first, so that the web engine gets its one yes without a question of its own. Where there is no native answer,
   * the browser or the system asks for itself as before.
   */
  const permitted = async () => {
    const answer = await askPermission().catch(() => undefined)
    if (answer === 'denied' || answer === 'restricted' || answer === 'prompt') {
      throw new DOMException('Solum may not use the microphone.', 'NotAllowedError')
    }
  }
  function open(echoless: boolean): Promise<MediaStream> {
    const mine: Promise<MediaStream> = opening ??= (async () => { await permitted(); return ask(echoless) })().then(found => {
      // The answer to the question for the microphone can come after everybody has changed their mind.
      if (opening !== mine) { switchOff(found); throw new DOMException('Nobody wants the microphone any more.', 'AbortError') }
      stream = found
      found.getTracks().forEach(track => { track.onended = () => follow(found) })
      navigator.mediaDevices?.addEventListener?.('devicechange', look)
      return found
    }, (error: unknown) => { if (opening === mine) opening = undefined; throw error })
    return mine
  }
  /** Not a new yes: only for the holds that are there, and it ends with the last of them. */
  function follow(old: MediaStream) {
    if (stream !== old) return
    const before = deviceOf(old)
    close()
    for (const holder of [...holders]) if (holder.streams && !holder.moved) { holders.delete(holder); holder.ended('gone') }
    if (![...holders].some(({ alone }) => !alone)) { if (!holders.size) unwatchAll(); tell(); return }
    const echoless = [...holders].some(({ use }) => use === 'talk')
    const search = async () => {
      for (let tries = 1; ; tries++) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new DOMException('Nobody answered.', 'NotAllowedError')), ANSWER_MS) })
          const found = await Promise.race([open(echoless), late])
          if (moving !== mine) return
          moving = undefined
          const track = found.getTracks()[0], name = before && deviceOf(found) === before ? undefined : track?.label
          for (const holder of [...holders]) if (holder.streams) holder.moved?.(found, name)
          return
        } catch (error) {
          if (moving !== mine) return
          if (tries >= TRIES || (error as DOMException).name === 'NotAllowedError') { end('gone'); return }
        } finally { clearTimeout(timer) }
        await new Promise(resolve => setTimeout(resolve, TRY_MS))
        if (moving !== mine) return
      }
    }
    const mine: Promise<void> = moving = search()
    tell()
  }

  return {
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    used: () => holders.size > 0,
    has: (use: MicrophoneUse) => [...holders].some(holder => holder.use === use),
    /** Whether anybody has it for something else than this. */
    others: (use: MicrophoneUse) => [...holders].some(holder => holder.use !== use),
    /** Who else has it now while the two cannot share one stream, to say so before anybody presses anything. */
    beside: (use: MicrophoneUse, alone: boolean) => [...holders].find(holder => holder.use !== use && (alone || holder.alone))?.use,
    /** Only after a press of the user. `alone` for what opens the microphone by itself and cannot take this stream. Opens nothing yet. */
    hold(use: MicrophoneUse, alone: boolean, ended: (why: MicrophoneEnd) => void, moved?: MicrophoneMoved): MicrophoneHold {
      const mine: Holder = { use, alone, ended, moved }
      holders.add(mine)
      unwatch ??= onMicrophoneDenied(() => end('denied'))
      tell()
      return {
        stream: async () => {
          if (moving) await moving
          if (holders.has(mine)) { const found = await open(use === 'talk'); if (holders.has(mine)) { mine.streams = true; return found } }
          throw new DOMException('This hold of the microphone is over.', 'AbortError')
        },
        moving: () => moving !== undefined,
        again: () => { if (holders.has(mine) && stream) follow(stream) },
        release() {
          if (!holders.delete(mine)) return
          const left = [...holders].filter(holder => !holder.alone), last = !left.length || use === 'talk' && !left.some(holder => holder.use === 'talk')
          if (last) close()
          // Whoever listens to a stream that is gone has to hear of it. One that has only just come asks for its own.
          if (last) for (const holder of left) if (holder.streams) { holders.delete(holder); holder.ended('gone') }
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
