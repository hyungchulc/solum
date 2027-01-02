import { watchWorkspace, WorkspaceGone, type Api } from './api'
import type { ComputerAbilities } from '../../../packages/core/src/onboarding/computer'
import type { OthersState } from '../../../packages/core/src/meetings/meetingWatch'
import type { OneDbRecord } from '../../../packages/core/src/types'
import { microphone as owner, type MicrophoneEnd, type MicrophoneMoved, type MicrophoneUse } from './microphone'

/** The same as `AUDIO` and `RECORDING_LIMITS` in the core, which needs Node. */
export const RATE = 16_000, BYTES_PER_SECOND = RATE * 2
const MOST_BYTES = 4 * 3600 * BYTES_PER_SECOND, PIECE_BYTES = 2 * 1024 * 1024
const SEND_EVERY_MS = 2000, HERE_EVERY_MS = 15_000, QUIET_MS = 10_000
/** So many looks in a row without a single sample, not even silence, and the microphone is opened once more. */
const EMPTY_LOOKS = 5
/** What waits here while solumd cannot be reached. After this much, the microphone is closed instead of losing more and more. */
const WAITING_BYTES = 10 * 60 * BYTES_PER_SECOND
/** A request without an answer is made again after this. solumd is on this computer, so it has hung. */
const ANSWER_MS = 10_000
/** Less than this between the time that has passed and what came from the microphone is only how sound comes, in pieces and by another clock. */
const GAP_MS = 5000

/** Gives out samples from -1 to 1 until it is closed, or until the signal, which can come while it opens. `ended` when it was taken away, which is the end of it. */
export type OpenMicrophone = (samples: (samples: Float32Array) => void, ended: (why?: MicrophoneEnd) => void, signal: AbortSignal, use?: Exclude<MicrophoneUse, 'captions'>,
  /** Another microphone took the place of the one that is gone. Without this, that is an end. */ moved?: (name?: string) => void) => Promise<{ rate: number; close: () => void; again?: () => void }>

/** Hands on the samples of a stream, and of the one that takes its place. */
export async function samplesOf(stream: MediaStream, samples: (samples: Float32Array) => void) {
  const context = new AudioContext({ sampleRate: RATE }), close = () => { void context.close().catch(() => undefined) }
  try {
    // The system suspends it, such as when the computer sleeps, and then no sound comes any more until it is told to go on.
    context.onstatechange = () => { if (context.state !== 'running' && context.state !== 'closed') void context.resume().catch(() => undefined) }
    await context.audioWorklet.addModule('/recorder-worklet.js')
    const node = new AudioWorkletNode(context, 'recorder', { numberOfOutputs: 0 })
    node.port.onmessage = ({ data }) => samples(data as Float32Array)
    let source = context.createMediaStreamSource(stream)
    source.connect(node)
    await context.resume()
    return { rate: context.sampleRate, close, follow(next: MediaStream) {
      source.disconnect(); node.port.postMessage('another'); source = context.createMediaStreamSource(next); source.connect(node)
      void context.resume().catch(() => undefined)
    } }
  } catch (error) { close(); throw error }
}

export const openMicrophone: OpenMicrophone = async (samples, ended, signal, use = 'recording', moved) => {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') throw new RecorderProblem('This app cannot use a microphone here.')
  signal.throwIfAborted()
  let sound: Awaited<ReturnType<typeof samplesOf>> | undefined, stream: MediaStream | undefined, over = false, heard = false
  const follow: MicrophoneMoved | undefined = moved && ((next, name) => { stream = next; heard = false; sound?.follow(next); moved(name) })
  const hold = owner.hold(use, false, ended, follow)
  // Zeros are no sign of a microphone: an engine gives them before the first sound, and for one that has ended.
  const hear = (piece: Float32Array) => { if (!heard && piece.some(value => value !== 0)) { heard = true; hold.heard() } samples(piece) }
  const close = () => { over = true; hold.release(); sound?.close() }
  // At once, also while the user is still asked for the microphone.
  signal.addEventListener('abort', close, { once: true })
  const first = stream = await hold.stream().catch((error: DOMException) => {
    close()
    throw new RecorderProblem(error.name === 'NotAllowedError' ? MICROPHONE_DENIED
      // WebKitGTK says the second one when there is none. Solum asks for nothing that a microphone could fail to have.
      : error.name === 'NotFoundError' || error.name === 'OverconstrainedError' ? 'No microphone was found.' : 'The microphone could not be opened.')
  })
  try {
    sound = await samplesOf(first, hear)
    // Both can have happened while it was set up.
    if (over) sound.close(); else if (stream !== first) sound.follow(stream)
    return { rate: sound.rate, close, again: hold.again }
  } catch {
    close()
    throw new RecorderProblem('The microphone could not be opened.')
  }
}

/** macOS, or the computer, does not allow Solum to use the microphone. */
export const MICROPHONE_DENIED = 'Solum may not use the microphone. Allow it in the settings of your computer, and try again.'
/** It was opened, and ended each time before anything came from it. */
export const MICROPHONE_SILENT = 'No sound came from the microphone of your computer. Choose another one in its sound settings, and try again.'
const PROBLEMS = [
  'This app cannot use a microphone here.', MICROPHONE_DENIED, MICROPHONE_SILENT, 'No microphone was found.',
  'The microphone could not be opened.', 'The microphone is gone. What was recorded until then is kept.', 'solumd could not be reached for too long. What was recorded until then is kept.',
  'Another workspace was opened. What was recorded until then is kept in the one from before.', 'A recording can be 4 hours long. What was recorded until then is kept.',
  'solumd did not answer, so nothing was recorded.',
  'Solum may not use the microphone any more. What was recorded until then is kept.',
] as const
const GONE = 'Another workspace was opened. What was recorded until then is kept in the one from before.'
/** One of the texts above, for the user to read in their language. */
export class RecorderProblem extends Error {
  constructor(readonly key: typeof PROBLEMS[number]) { super(key) }
}

/** On Linux Solum asks by itself, so no settings of the computer have a place for it. */
export const problemOn = (system: ComputerAbilities['system'], key: RecorderProblem['key']) =>
  system === 'linux' && key === MICROPHONE_DENIED ? 'Solum may not use the microphone. Try again and choose “Allow”.' : key

/** 16-bit samples at 16 kHz. Between two samples of another rate, a straight line. What does not fill a sample yet is kept for the next call. */
export function createConverter(rate: number) {
  const step = rate / RATE
  let position = 0, last = 0
  return (samples: Float32Array): Int16Array<ArrayBuffer> => {
    const out = new Int16Array(Math.max(0, Math.ceil((samples.length - position) / step)))
    let count = 0
    // Index -1 is the last sample of the call before.
    for (; position < samples.length; position += step) {
      const at = Math.floor(position), part = position - at
      const a = at === 0 ? last : samples[at - 1]!, b = samples[at]!
      const value = Math.max(-1, Math.min(1, a + (b - a) * part))
      out[count++] = Math.round(value * (value < 0 ? 0x8000 : 0x7fff))
    }
    position -= samples.length
    last = samples.at(-1) ?? last
    return out.subarray(0, count)
  }
}

/** Not while it only starts again, or another program has its database for a moment. On a full disk it has ended the recording itself. */
const saidNo = (error: unknown) => { const { status = 500 } = error as { status?: number }; return status < 500 || status === 507 }

export interface RecorderState {
  /** 'ending' until everything is kept, also after a problem. */
  step: 'off' | 'starting' | 'recording' | 'paused' | 'ending'
  /** Of which workspace it is. */
  workspace?: string
  record?: OneDbRecord
  /** The call that it was begun for by itself. It ends with that. */
  own?: string
  /** The sound of the call app under the microphone, where the user wants it. */
  others?: OthersState
  /** How much was recorded, and how much of it solumd has. */
  ms: number
  keptMs: number
  /** The microphone that took the place of one that was gone, or nothing when it has no name. Until the end, because nobody may have looked. */
  moved?: string
  /** Nothing was heard for a while, such as from a microphone that is turned off. */
  quiet: boolean
  /** solumd does not answer. It is tried again on its own. */
  waiting: boolean
  /** For how long the microphone gave nothing at all, such as while the computer slept. It is not in the sound, so what comes after it is that much too early. */
  gapMs?: number
  /** So little is free on the disk that everything else waits. The recording goes on, and solumd ends it before nothing is left. */
  freeBytes?: number
  problem?: unknown
  /** With a problem: how much at the end solumd did not say that it has. */
  lostMs?: number
}
const OFF: RecorderState = { step: 'off', ms: 0, keptMs: 0, quiet: false, waiting: false }

export const base64 = (bytes: Uint8Array) => {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}

/**
 * The one recording of this window. It lives beside the pages, so it goes on while the user looks at another one, and it is bound to
 * the workspace in which it began. solumd gets it in pieces, so that at most the last seconds can be lost.
 */
export function createRecorder(open: OpenMicrophone = openMicrophone, waitingBytes = WAITING_BYTES) {
  interface Run {
    api: Api; workspace: string
    /** Chosen here, so that what was started can be ended also when the answer never came. */
    lease: string
    /** Closes the microphone and lets go of every request at once, also of those that never answer. */
    stop: AbortController
    pieces: Uint8Array<ArrayBuffer>[]; sent: number; made: number
    /** When the last sample of `made` was heard, and the same for every rest that solumd has not come past yet. No piece goes over one. */
    at: number; rests: { made: number; at: number }[]
    /** Another microphone has taken over, and nothing has come from it yet. */
    moved?: boolean
    record?: OneDbRecord
    /** solumd was asked to end it, and the answer was lost. */
    asked?: boolean
    /** Explicit normal user Stop, never a microphone fault or abandoned startup. */
    completed?:boolean
    /** How long it has recorded without the pauses: until it was paused or began to end, and since when it goes on. */
    ran: number; since?: number
    language?: string
    /** solumd puts the sound of the call app under this one, so what it keeps is not what was sent. */
    others?: boolean
    unwatch: () => void
    ended?: (record: OneDbRecord | null) => void
  }
  /** Whatever comes late, from a microphone or from solumd, belongs to a run that is not this one any more. */
  let state = OFF, run: Run | undefined
  let microphone: Awaited<ReturnType<OpenMicrophone>> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined, sending = false, loud = false, heardAt = 0, cameAt = 0, toldAt = 0, tries = 0, empty = 0
  const listeners = new Set<() => void>()
  const set = (next: Partial<RecorderState>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()) }
  const msOf = (bytes: number) => Math.floor(bytes / BYTES_PER_SECOND * 1000)

  const rest = (mine: Run) => { if (mine.since !== undefined) { mine.ran += Date.now() - mine.since; mine.since = undefined; mine.rests.push({ made: mine.made, at: mine.at }) } }
  /** The first sound of another microphone, with silence for the moment without any: what the others said in it has its place there. A longer one is said, and nothing goes on over it. */
  const afterMove = (mine: Run, bytes: Uint8Array<ArrayBuffer>, now: number) => {
    if (!mine.moved) return bytes
    mine.moved = false
    const missing = now - Math.max(mine.at, mine.since!) - msOf(bytes.length)
    if (missing > GAP_MS) mine.rests.push({ made: mine.made, at: mine.at })
    if (missing <= 0 || missing > GAP_MS) return bytes
    const quiet = Math.round(missing * RATE / 1000) * 2, both = new Uint8Array(quiet + bytes.length)
    both.set(bytes, quiet)
    return both
  }
  const gapOf = (mine: Run) => {
    const gapMs = mine.ran + (mine.since === undefined ? 0 : Date.now() - mine.since) - msOf(mine.made)
    return { gapMs: gapMs > GAP_MS ? gapMs : undefined }
  }

  const closeMicrophone = () => { microphone?.close(); microphone = undefined }
  const finish = (record: OneDbRecord | null, problem?: unknown) => {
    const mine = run
    run = undefined; sending = false
    closeMicrophone(); clearTimeout(timer); mine?.unwatch(); mine?.stop.abort()
    const lostMs = mine ? msOf(mine.made - mine.sent) : 0
    state = OFF
    set({ problem, ...(problem !== undefined && lostMs > 0 && { lostMs }), ...(mine?.made && gapOf(mine)) })
    if (mine?.record) mine.ended?.(record)
  }
  const plan = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => void send(), ms) }

  /** An answer within the time for it, or an error, whatever becomes of the request itself. */
  function call<T>(mine: Run, ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const one = new AbortController(), abort = () => one.abort()
    const deadline = setTimeout(abort, ANSWER_MS)
    mine.stop.signal.addEventListener('abort', abort)
    return new Promise<T>((resolve, reject) => {
      one.signal.addEventListener('abort', () => reject(new Error('No answer from solumd.')), { once: true })
      ask(one.signal).then(resolve, reject)
    }).finally(() => { clearTimeout(deadline); mine.stop.signal.removeEventListener('abort', abort) })
  }

  /** Everything that is there by now, a piece at a time. One at once, because the order counts. */
  async function send() {
    const mine = run
    if (!mine || sending) return
    // Here too, because a microphone that hands on nothing at all says nothing either.
    if (state.step === 'recording' && !state.quiet && Date.now() - heardAt > QUIET_MS) set({ quiet: true })
    // Counted in looks and not in time, because a computer that slept wakes up here with an old `cameAt` and a microphone that is well.
    empty = state.step === 'recording' && Date.now() - cameAt > SEND_EVERY_MS ? empty + 1 : 0
    if (empty === EMPTY_LOOKS) { empty = 0; microphone?.again?.() }
    sending = true
    try {
      const waiting = mine.made - mine.sent
      if (waiting || Date.now() - toldAt > HERE_EVERY_MS) {
        while (mine.rests[0] && mine.rests[0].made < mine.sent) mine.rests.shift()
        const resumed = mine.rests[0]?.made === mine.sent, until = mine.rests.find(({ made }) => made > mine.sent) ?? mine
        const piece = take(mine.pieces, Math.min(PIECE_BYTES, until.made - mine.sent))
        // From when it was heard and not from what waits here, because after a rest nothing comes any more, and an answer can take its time.
        const behind = until.made - mine.sent - piece.length + Math.max(0, Date.now() - until.at) * BYTES_PER_SECOND / 1000
        const mixed = mine.others ? [{ others: true as const, behind, ...(resumed && { resumed }) }] as const : []
        const { bytes, freeBytes, others } = await call(mine, signal => mine.api.addRecording(mine.lease, mine.sent, base64(piece), signal, ...mixed))
        if (run !== mine) return
        toldAt = Date.now(); tries = 0
        drop(mine.pieces, piece.length)
        mine.sent = bytes
        set({ keptMs: msOf(bytes), waiting: false, freeBytes, others })
      }
      if (mine.made > mine.sent) { sending = false; plan(0); return }
      if (state.step === 'ending') {
        const record = await over(mine)
        if (run === mine) finish(record, state.problem)
        return
      }
      plan(SEND_EVERY_MS)
    } catch (error) {
      if (run !== mine) return
      // solumd said no, so trying again would not help. What it has is kept there.
      if (error instanceof WorkspaceGone) finish(null, new RecorderProblem(GONE))
      else if (saidNo(error)) finish(null, error)
      else {
        set({ waiting: true })
        plan(Math.min(10_000, 1000 * 2 ** tries++))
      }
    } finally {
      if (run === mine) sending = false
    }
  }

  async function over(mine: Run): Promise<OneDbRecord | null> {
    try {
      return (await call(mine, signal => mine.api.endRecording({ lease: mine.lease, completed:mine.completed===true&&mine.made===mine.sent, ...(mine.language && { language: mine.language }) }, signal))).record
    } catch (error) {
      const { status } = error as { status?: number }
      // It was ended the last time, and only the answer was lost.
      if (mine.asked && status === 409 && !(error instanceof WorkspaceGone)) return (await call(mine, () => mine.api.recordsOf([mine.record!.id]))).records[0] ?? null
      if (!status) mine.asked = true
      throw error
    }
  }

  function end(problem?: unknown, completed=false) {
    if (!run || state.step === 'ending') return
    run.completed=completed&&problem===undefined
    rest(run)
    closeMicrophone()
    set({ step: 'ending', quiet: false, problem })
    plan(0)
  }

  /** Nothing was recorded yet, so nothing stays. */
  function giveUpStarting(problem?: unknown) {
    const mine = run!
    finish(null, problem)
    try { mine.api.endRecording({ lease: mine.lease }).catch(() => undefined) } catch { /* The workspace is gone. Without sound, solumd forgets it with the next recording. */ }
  }

  const stopNow = () => { if (state.step === 'starting') giveUpStarting(); else end(undefined,true) }

  return {
    get: () => state,
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    /** Asks for the microphone first, so nothing is made when it is refused. `ended` gets the record, or nothing when there was no sound. */
    async start(api: Api, workspace: string, title: string, ended?: (record: OneDbRecord | null) => void, language?: string, own?: string) {
      if (state.step !== 'off') return
      const stop = new AbortController()
      const mine: Run = {
        api, workspace, stop, ended, language, pieces: [], sent: 0, made: 0, at: 0, rests: [], ran: 0, lease: crypto.randomUUID() + crypto.randomUUID(),
        // Not with the next request, because the microphone would stay open until that has an answer.
        unwatch: watchWorkspace(key => { if (run === mine && key !== workspace) finish(null, new RecorderProblem(GONE)) }),
      }
      run = mine
      state = OFF
      set({ step: 'starting', workspace, own })
      let convert: ReturnType<typeof createConverter> | undefined
      try {
        const opened = await new Promise<Awaited<ReturnType<OpenMicrophone>>>((resolve, reject) => {
          // The question for the microphone can stay open for as long as nobody answers it.
          stop.signal.addEventListener('abort', () => reject(new Error('Stopped.')), { once: true })
          open(samples => {
            const now = cameAt = Date.now()
            if (run !== mine || !convert || state.step !== 'recording') return
            if (samples.some(value => Math.abs(value) > 0.002)) { heardAt = now; loud = true }
            // Here, and not where it is sent, so that it holds also while a request hangs.
            const room = Math.min(MOST_BYTES - mine.made, waitingBytes - (mine.made - mine.sent))
            const bytes = afterMove(mine, new Uint8Array(convert(samples).slice().buffer), now).subarray(0, room)
            mine.pieces.push(bytes)
            mine.made += bytes.length; mine.at = now
            set({ ms: msOf(mine.made), quiet: now - heardAt > QUIET_MS, ...gapOf(mine) })
            if (mine.made >= MOST_BYTES) end(new RecorderProblem('A recording can be 4 hours long. What was recorded until then is kept.'))
            else if (bytes.length === room) end(new RecorderProblem('solumd could not be reached for too long. What was recorded until then is kept.'))
          }, why => {
            if (run !== mine) return
            // solumd has ended it already, and says so.
            if (why === 'incognito') stopNow()
            else if (state.step === 'starting') giveUpStarting(new RecorderProblem(why === 'denied' ? MICROPHONE_DENIED : why === 'silent' ? MICROPHONE_SILENT : 'The microphone could not be opened.'))
            else end(new RecorderProblem(why === 'denied' ? 'Solum may not use the microphone any more. What was recorded until then is kept.' : why === 'silent' && !loud ? MICROPHONE_SILENT : 'The microphone is gone. What was recorded until then is kept.'))
          }, stop.signal, 'recording', name => { if (run === mine) { mine.moved = true; set({ moved: name ?? state.moved }) } }).then(found => { if (run !== mine) found.close(); resolve(found) }, reject)
        })
        if (run !== mine) return
        microphone = opened
        const { record, others } = await call(mine, signal => own ? api.startRecording(title, mine.lease, signal, own) : api.startRecording(title, mine.lease, signal))
        if (run !== mine) return
        convert = createConverter(opened.rate)
        mine.record = record; mine.others = others
        heardAt = cameAt = toldAt = mine.since = Date.now(); tries = empty = 0; loud = false
        set({ step: 'recording', record, ...(others && { others: { state: 'waiting' } }) })
        plan(SEND_EVERY_MS)
      } catch (error) {
        if (run !== mine) return
        if (error instanceof WorkspaceGone) finish(null, new RecorderProblem(GONE))
        // Without a yes or no from solumd, it may have started.
        else if (microphone && !(error as { status?: number }).status) giveUpStarting(new RecorderProblem('solumd did not answer, so nothing was recorded.'))
        else finish(null, error)
      }
    },
    /** The microphone stays open, so that going on needs no question for it, and what it hears is dropped. */
    pause() { if (state.step === 'recording') { rest(run!); set({ step: 'paused', quiet: false }) } },
    resume() { if (state.step === 'paused') { heardAt = cameAt = run!.since = Date.now(); set({ step: 'recording' }) } },
    /** Ends it when solumd has everything. While it starts, that is at once. */
    stop: stopNow,
    /** Ends it without what solumd does not have, when it does not answer. */
    leaveRest: () => { if (state.step === 'ending' && state.waiting) finish(null, state.problem ?? new RecorderProblem('solumd could not be reached for too long. What was recorded until then is kept.')) },
    seen: () => { if ((state.problem || state.gapMs) && state.step === 'off') set({ problem: undefined, lostMs: undefined, gapMs: undefined }) },
  }
}

/** The first bytes of the pieces, which stay there until they are kept. */
function take(pieces: Uint8Array<ArrayBuffer>[], most: number): Uint8Array {
  const out = new Uint8Array(Math.min(most, pieces.reduce((sum, piece) => sum + piece.length, 0)))
  let filled = 0
  for (const piece of pieces) {
    if (filled === out.length) break
    const part = piece.subarray(0, out.length - filled)
    out.set(part, filled)
    filled += part.length
  }
  return out
}
function drop(pieces: Uint8Array<ArrayBuffer>[], bytes: number) {
  while (bytes > 0) {
    const first = pieces[0]!
    if (first.length <= bytes) { pieces.shift(); bytes -= first.length }
    else { pieces[0] = first.subarray(bytes); bytes = 0 }
  }
}

export const recorder = createRecorder()
