import { watchWorkspace, WorkspaceGone, type Api } from './api'
import type { OneDbRecord } from '../../../packages/core/src/types'

/** The same as `AUDIO` and `RECORDING_LIMITS` in the core, which needs Node. */
export const RATE = 16_000
const BYTES_PER_SECOND = RATE * 2, MOST_BYTES = 4 * 3600 * BYTES_PER_SECOND, PIECE_BYTES = 2 * 1024 * 1024
const SEND_EVERY_MS = 2000, HERE_EVERY_MS = 15_000, QUIET_MS = 10_000
/** What waits here while solumd cannot be reached. After this much, the microphone is closed instead of losing more and more. */
const WAITING_BYTES = 10 * 60 * BYTES_PER_SECOND
/** A request without an answer is made again after this. solumd is on this computer, so it has hung. */
const ANSWER_MS = 10_000

/** Gives out samples from -1 to 1 until it is closed, or until the signal, which can come while it opens. `ended` when the microphone is gone, such as unplugged. */
export type OpenMicrophone = (samples: (samples: Float32Array) => void, ended: () => void, signal: AbortSignal) => Promise<{ rate: number; close: () => void }>

export const openMicrophone: OpenMicrophone = async (samples, ended, signal) => {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') throw new RecorderProblem('This app cannot use a microphone here.')
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } }).catch((error: DOMException) => {
    throw new RecorderProblem(error.name === 'NotAllowedError' ? 'Solum may not use the microphone. Allow it in the settings of your computer, and try again.'
      : error.name === 'NotFoundError' ? 'No microphone was found.' : 'The microphone could not be opened.')
  })
  let context: AudioContext | undefined
  const close = () => { stream.getTracks().forEach(track => { track.onended = null; track.stop() }); void context?.close().catch(() => undefined) }
  // The answer to the question for the microphone can come after the user has changed their mind.
  if (signal.aborted) close()
  signal.throwIfAborted()
  signal.addEventListener('abort', close, { once: true })
  try {
    context = new AudioContext({ sampleRate: RATE })
    // The system suspends it, such as when the computer sleeps, and then no sound comes any more until it is told to go on.
    const sound = context
    sound.onstatechange = () => { if (sound.state !== 'running' && sound.state !== 'closed') void sound.resume().catch(() => undefined) }
    await context.audioWorklet.addModule('/recorder-worklet.js')
    const node = new AudioWorkletNode(context, 'recorder', { numberOfOutputs: 0 })
    node.port.onmessage = ({ data }) => samples(data as Float32Array)
    context.createMediaStreamSource(stream).connect(node)
    stream.getTracks().forEach(track => { track.onended = ended })
    await context.resume()
    return { rate: context.sampleRate, close }
  } catch {
    close()
    throw new RecorderProblem('The microphone could not be opened.')
  }
}

const PROBLEMS = [
  'This app cannot use a microphone here.', 'Solum may not use the microphone. Allow it in the settings of your computer, and try again.', 'No microphone was found.',
  'The microphone could not be opened.', 'The microphone is gone. What was recorded until then is kept.', 'solumd could not be reached for too long. What was recorded until then is kept.',
  'Another workspace was opened. What was recorded until then is kept in the one from before.', 'A recording can be 4 hours long. What was recorded until then is kept.',
  'solumd did not answer, so nothing was recorded.',
] as const
const GONE = 'Another workspace was opened. What was recorded until then is kept in the one from before.'
/** One of the texts above, for the user to read in their language. */
export class RecorderProblem extends Error {
  constructor(readonly key: typeof PROBLEMS[number]) { super(key) }
}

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

export interface RecorderState {
  /** 'ending' until everything is kept, also after a problem. */
  step: 'off' | 'starting' | 'recording' | 'paused' | 'ending'
  /** Of which workspace it is. */
  workspace?: string
  record?: OneDbRecord
  /** How much was recorded, and how much of it solumd has. */
  ms: number
  keptMs: number
  /** Nothing was heard for a while, such as from a microphone that is turned off. */
  quiet: boolean
  /** solumd does not answer. It is tried again on its own. */
  waiting: boolean
  problem?: unknown
  /** With a problem: how much at the end solumd did not say that it has. */
  lostMs?: number
}
const OFF: RecorderState = { step: 'off', ms: 0, keptMs: 0, quiet: false, waiting: false }

const base64 = (bytes: Uint8Array) => {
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
    record?: OneDbRecord
    /** solumd was asked to end it, and the answer was lost. */
    asked?: boolean
    /** Explicit normal user Stop, never a microphone fault or abandoned startup. */
    completed?:boolean
    language?: string
    unwatch: () => void
    ended?: (record: OneDbRecord | null) => void
  }
  /** Whatever comes late, from a microphone or from solumd, belongs to a run that is not this one any more. */
  let state = OFF, run: Run | undefined
  let microphone: { close: () => void } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined, sending = false, heardAt = 0, toldAt = 0, tries = 0
  const listeners = new Set<() => void>()
  const set = (next: Partial<RecorderState>) => { state = { ...state, ...next }; listeners.forEach(listener => listener()) }
  const msOf = (bytes: number) => Math.floor(bytes / BYTES_PER_SECOND * 1000)

  const closeMicrophone = () => { microphone?.close(); microphone = undefined }
  const finish = (record: OneDbRecord | null, problem?: unknown) => {
    const mine = run
    run = undefined; sending = false
    closeMicrophone(); clearTimeout(timer); mine?.unwatch(); mine?.stop.abort()
    const lostMs = mine ? msOf(mine.made - mine.sent) : 0
    state = OFF
    set({ problem, ...(problem !== undefined && lostMs > 0 && { lostMs }) })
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
    sending = true
    try {
      const waiting = mine.made - mine.sent
      if (waiting || Date.now() - toldAt > HERE_EVERY_MS) {
        const piece = take(mine.pieces, PIECE_BYTES)
        const { bytes } = await call(mine, signal => mine.api.addRecording(mine.lease, mine.sent, base64(piece), signal))
        if (run !== mine) return
        toldAt = Date.now(); tries = 0
        drop(mine.pieces, piece.length)
        mine.sent = bytes
        set({ keptMs: msOf(bytes), waiting: false })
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
      else if ((error as { status?: number }).status) finish(null, error)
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

  return {
    get: () => state,
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    /** Asks for the microphone first, so nothing is made when it is refused. `ended` gets the record, or nothing when there was no sound. */
    async start(api: Api, workspace: string, title: string, ended?: (record: OneDbRecord | null) => void, language?: string) {
      if (state.step !== 'off') return
      const stop = new AbortController()
      const mine: Run = {
        api, workspace, stop, ended, language, pieces: [], sent: 0, made: 0, lease: crypto.randomUUID() + crypto.randomUUID(),
        // Not with the next request, because the microphone would stay open until that has an answer.
        unwatch: watchWorkspace(key => { if (run === mine && key !== workspace) finish(null, new RecorderProblem(GONE)) }),
      }
      run = mine
      state = OFF
      set({ step: 'starting', workspace })
      let convert: ReturnType<typeof createConverter> | undefined
      try {
        const opened = await new Promise<Awaited<ReturnType<OpenMicrophone>>>((resolve, reject) => {
          // The question for the microphone can stay open for as long as nobody answers it.
          stop.signal.addEventListener('abort', () => reject(new Error('Stopped.')), { once: true })
          open(samples => {
            if (run !== mine || !convert || state.step !== 'recording') return
            const now = Date.now()
            if (samples.some(value => Math.abs(value) > 0.002)) heardAt = now
            // Here, and not where it is sent, so that it holds also while a request hangs.
            const room = Math.min(MOST_BYTES - mine.made, waitingBytes - (mine.made - mine.sent))
            const bytes = new Uint8Array(convert(samples).slice().buffer).subarray(0, room)
            mine.pieces.push(bytes)
            mine.made += bytes.length
            set({ ms: msOf(mine.made), quiet: now - heardAt > QUIET_MS })
            if (mine.made >= MOST_BYTES) end(new RecorderProblem('A recording can be 4 hours long. What was recorded until then is kept.'))
            else if (bytes.length === room) end(new RecorderProblem('solumd could not be reached for too long. What was recorded until then is kept.'))
          }, () => {
            if (run !== mine) return
            if (state.step === 'starting') giveUpStarting(new RecorderProblem('The microphone could not be opened.'))
            else end(new RecorderProblem('The microphone is gone. What was recorded until then is kept.'))
          }, stop.signal).then(found => { if (run !== mine) found.close(); resolve(found) }, reject)
        })
        if (run !== mine) return
        microphone = opened
        const { record } = await call(mine, signal => api.startRecording(title, mine.lease, signal))
        if (run !== mine) return
        convert = createConverter(opened.rate)
        mine.record = record
        heardAt = toldAt = Date.now(); tries = 0
        set({ step: 'recording', record })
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
    pause() { if (state.step === 'recording') set({ step: 'paused', quiet: false }) },
    resume() { if (state.step === 'paused') { heardAt = Date.now(); set({ step: 'recording' }) } },
    /** Ends it when solumd has everything. While it starts, that is at once. */
    stop: () => { if (state.step === 'starting') giveUpStarting(); else end(undefined,true) },
    /** Ends it without what solumd does not have, when it does not answer. */
    leaveRest: () => { if (state.step === 'ending' && state.waiting) finish(null, state.problem ?? new RecorderProblem('solumd could not be reached for too long. What was recorded until then is kept.')) },
    seen: () => { if (state.problem && state.step === 'off') set({ problem: undefined, lostMs: undefined }) },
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
