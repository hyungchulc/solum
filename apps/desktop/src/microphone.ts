import { onMicrophoneDenied } from './devicePermissions'
import { requestMicrophonePermission, type MicrophonePermission } from './microphonePermission'

/** What uses the microphone. The meeting assistant only gets what the captions hear, so it is none of them. `talk` is a conversation without hands. */
export type MicrophoneUse = 'recording' | 'captions' | 'voice' | 'talk'
/** Why it was taken from who had it: the device is gone, such as unplugged, it opened and never gave a sound, the computer does not let Solum have it any more, or Solum went incognito or left it. */
export type MicrophoneEnd = 'gone' | 'silent' | 'denied' | 'incognito'
export interface MicrophoneHold {
  /** The one stream of all who hold it. The first one asks for it. Rejects when the hold is over by then. */
  stream: () => Promise<MediaStream>
  /** The one from before is gone, and another one is being looked for. */
  moving: () => boolean
  /** Opens it once more, for when it gives nothing at all any more, such as after the computer slept. */
  again: () => void
  /** Sound came from it, be it silence. One that ends before that never worked, and is opened in another way. */
  heard: () => void
  release: () => void
}
/** Goes on with another microphone. `name` is not there when it is the same one again. */
export type MicrophoneMoved = (stream: MediaStream, name?: string) => void
/** After one was unplugged, a computer needs a moment for the next one, and a Bluetooth one after sleep a few. */
const TRIES = 6, TRY_MS = 1000
/** One that was open this long works, also when nobody has said anything yet. One that macOS refuses ends at once. */
const WORKS_MS = 5000
/** A question for the microphone that nobody answers would leave everybody with nothing and without a word. */
const ANSWER_MS = 20_000
/**
 * The one owner of the microphone in this window. It is opened once, however many use it, and closed when the last one lets go. It
 * starts nothing: a hold that was taken away stays so, and only a press of the user makes another one. A conversation makes one for each
 * of its turns after the one press that began it, and none after it has ended.
 *
 * When the device itself goes away, such as a headset that is unplugged, whoever can (`moved`) goes on with the one that the computer has
 * now, on the same hold. Everybody else, and everybody when there is none, is told that it is gone. A conversation goes on only when its
 * microphone never worked: after that, a part of a sentence would be missing.
 *
 * The speech recognition of macOS opens the microphone by itself and takes no stream. It holds it too (`alone`), so that everything that
 * takes the microphone away takes it from both. The user may want help in a meeting that is being recorded, so neither keeps the other out.
 *
 * A conversation listens while the computer speaks, so its stream has the sound of the speakers taken out as far as the engine can. That
 * also changes what else is heard, so it is not for a recording: the stream goes with the conversation, and whoever comes gets a new one.
 *
 * Everybody else has to say no to that, because an engine that is not asked does it. On a Mac, WebKit then opens the microphone as one
 * unit with the speakers, which macOS refuses for a device that was put together in Audio MIDI Setup (error -10851): the stream is there
 * and ends at once. A conversation with such a microphone goes on without it (`echoes`).
 */
export function createMicrophone(ask = (echoless: boolean) => navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: echoless, noiseSuppression: true, autoGainControl: true } }), askPermission: () => Promise<MicrophonePermission | undefined> = requestMicrophonePermission) {
  interface Holder { use: MicrophoneUse; alone: boolean; ended: (why: MicrophoneEnd) => void; moved?: MicrophoneMoved; streams?: boolean }
  const holders = new Set<Holder>(), listeners = new Set<() => void>()
  let opening: Promise<MediaStream> | undefined, stream: MediaStream | undefined, moving: Promise<void> | undefined, unwatch: (() => void) | undefined
  /** Of the stream that is there: whether the speakers are taken out of it, whether anything came from it, and since when it is open. */
  let echoless = false, sounded = false, openedAt = 0
  /** How often in a row one was not there or never gave a sound. */
  let tries = 0
  /** The device that gives nothing with the speakers taken out. */
  let plain: { device?: string } | undefined
  const tell = () => listeners.forEach(listener => listener())
  const switchOff = (gone: MediaStream) => gone.getTracks().forEach(track => { track.onended = null; track.stop() })
  const deviceOf = (of?: MediaStream) => of?.getTracks()[0]?.getSettings?.().deviceId
  /** An engine can go on with a device that is not there any more, and then gives only silence. */
  const look = () => {
    const mine = stream, id = deviceOf(mine)
    if (mine && id) void navigator.mediaDevices.enumerateDevices().then(all => {
      const inputs = all.filter(({ kind, deviceId }) => kind === 'audioinput' && deviceId)
      // It was unplugged, which says nothing about whether it works.
      if (stream === mine && inputs.length && !inputs.some(({ deviceId }) => deviceId === id)) { sounded = true; follow(mine) }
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
  function open(wanted: boolean): Promise<MediaStream> {
    const find = async () => {
      await permitted()
      const found = await ask(wanted && !plain)
      if (!wanted || !plain || deviceOf(found) === plain.device || opening !== mine) return found
      // Another one than the one that could not, and nobody knows that before it is open.
      plain = undefined; switchOff(found)
      return ask(true)
    }
    const mine: Promise<MediaStream> = opening ??= find().then(found => {
      // The answer to the question for the microphone can come after everybody has changed their mind.
      if (opening !== mine) { switchOff(found); throw new DOMException('Nobody wants the microphone any more.', 'AbortError') }
      stream = found; echoless = wanted && !plain; sounded = false; openedAt = Date.now()
      found.getTracks().forEach(track => { track.onended = () => follow(found) })
      navigator.mediaDevices?.addEventListener?.('devicechange', look)
      return found
    }, (error: unknown) => { if (opening === mine) opening = undefined; throw error })
    return mine
  }
  /** Not a new yes: only for the holds that are there, and it ends with the last of them. `dead` when it is open and gives nothing at all. */
  function follow(old: MediaStream, dead = false) {
    if (stream !== old) return
    const before = deviceOf(old), silent = !sounded && (dead || Date.now() - openedAt < WORKS_MS), refused = silent && echoless
    if (!silent) tries = 0
    // At once, because nothing was wrong with the microphone itself.
    else if (refused) plain = { device: before }
    else tries++
    close()
    for (const holder of [...holders]) if (holder.streams && (!holder.moved || holder.use === 'talk' && !silent)) { holders.delete(holder); holder.ended(silent ? 'silent' : 'gone') }
    if (![...holders].some(({ alone }) => !alone)) { if (!holders.size) unwatchAll(); tell(); return }
    const wanted = [...holders].some(({ use }) => use === 'talk')
    const search = async () => {
      for (; tries < TRIES; tries++) {
        if (tries) { await new Promise(resolve => setTimeout(resolve, TRY_MS)); if (moving !== mine) return }
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new DOMException('Nobody answered.', 'NotAllowedError')), ANSWER_MS) })
          const found = await Promise.race([open(wanted), late])
          if (moving !== mine) return
          moving = undefined
          const track = found.getTracks()[0], name = before && deviceOf(found) === before ? undefined : track?.label
          for (const holder of [...holders]) if (holder.streams) holder.moved?.(found, name)
          return
        } catch (error) {
          if (moving !== mine) return
          const { name } = error as DOMException
          if (name === 'NotAllowedError') break
          // There is none at all, so it was unplugged, and nothing is known about how it works.
          if (refused && name === 'NotFoundError') plain = undefined
        } finally { clearTimeout(timer) }
      }
      end(silent ? 'silent' : 'gone')
    }
    const mine: Promise<void> = moving = search()
    tell()
  }

  return {
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    used: () => holders.size > 0,
    /** The speakers cannot be taken out of this microphone, so it also hears what the computer says. Known once it was tried. */
    echoes: () => plain !== undefined,
    has: (use: MicrophoneUse) => [...holders].some(holder => holder.use === use),
    /** Whether anybody has it for something else than this. */
    others: (use: MicrophoneUse) => [...holders].some(holder => holder.use !== use),
    /** Who else has it now while the two cannot share one stream, to say so before anybody presses anything. */
    beside: (use: MicrophoneUse, alone: boolean) => [...holders].find(holder => holder.use !== use && (alone || holder.alone))?.use,
    /** Only after a press of the user. `alone` for what opens the microphone by itself and cannot take this stream. Opens nothing yet. */
    hold(use: MicrophoneUse, alone: boolean, ended: (why: MicrophoneEnd) => void, moved?: MicrophoneMoved): MicrophoneHold {
      const mine: Holder = { use, alone, ended, moved }
      // Without the id of a device, nobody knows later whether it is the same one.
      if (!holders.size) { tries = 0; if (!plain?.device) plain = undefined }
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
        again: () => { if (holders.has(mine) && stream) follow(stream, true) },
        heard: () => { if (holders.has(mine) && mine.streams) sounded = true },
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
