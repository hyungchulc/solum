import { askMac, whyOf, type Mac } from './macSpeech'
import { BYTES_PER_SECOND, createConverter, samplesOf } from './recorder'
import type { Recognition, RecognitionEngine, Said } from './speech'
import { createEar, type Ear } from './voiceEar'
import { joinSpoken } from './voiceText'

/** A piece of what is said ends with a pause between two sentences, with a short one after this long, and at the latest after `MOST_MS`. */
const LEAST_MS = 4000, SHORT_PAUSE_MS = 300, MOST_MS = 15_000
/** What was heard right before it counted as speech, so that no word begins in its middle. */
const BEFORE_MS = 800
/** Where a piece has to be cut without a pause, the quietest moment of its last seconds is taken. */
const CUT_WITHIN_MS = 5000
/** How many pieces wait for a Mac that is busy or too slow. After that, the oldest one is left out, and that is seen. */
const WAITING = 8, BUSY_MS = 2000, FAILURES = 3
/** Something was said there, and nobody knows what. */
export const NOT_UNDERSTOOD = '[…]'

interface Piece { bytes: Uint8Array; level: number; /** When it came. */ at: number }
interface Sentence { bytes: Uint8Array[]; said: Said }
const msOf = (pieces: readonly Piece[]) => pieces.reduce((sum, { bytes }) => sum + bytes.length, 0) / BYTES_PER_SECOND * 1000
/** Sound can only come late, so the earliest guess of when it began is the best one. */
const saidIn = (pieces: readonly Piece[]): Said => { let ms = 0; return { from: Math.min(...pieces.map(({ bytes, at }) => at - (ms += bytes.length / BYTES_PER_SECOND * 1000))), to: pieces.at(-1)!.at } }
const words = (text: string, isFinal: boolean, said?: Said) => Object.assign([{ transcript: text }], { isFinal, said })

/**
 * The helper of the Mac app, for the captions, in the shape of the engine of a browser. That one opens a microphone of its own on macOS and
 * may send the sound to Apple. This one listens to the stream that a recording has too, so there is one microphone, and nothing leaves the
 * Mac. The helper takes finished sound only, so the words come after each pause, a piece at a time.
 */
export function macEngine(api: Mac['api'], listen = samplesOf): RecognitionEngine {
  return class implements Recognition {
    static readonly takesTrack = true
    /** What is said waits for one that is busy. */
    static async available({ langs }: { langs: string[] }) { const { reason } = await api.checkSpoken(langs[0]!); return reason && reason !== 'busy' ? 'unavailable' : 'available' }

    lang = ''; continuous = true; interimResults = true; processLocally = true
    onstart: Recognition['onstart'] = null; onend: Recognition['onend'] = null
    onresult: Recognition['onresult'] = null; onerror: Recognition['onerror'] = null
    /** For everything that waits for somebody else. */
    private readonly over = new AbortController()
    private sound?: Awaited<ReturnType<typeof samplesOf>>
    private track?: MediaStreamTrack
    private ear?: Ear
    private convert?: ReturnType<typeof createConverter>
    private pieces: Piece[] = []
    /** Somebody has said something in `pieces`. */
    private said = false
    private queue: Sentence[] = []
    private asking = false; private stopping = false; private left = false; private failures = 0

    start(track?: MediaStreamTrack) {
      this.track = track
      void listen(new MediaStream([track!]), samples => this.hear(samples)).then(sound => {
        if (this.over.signal.aborted || this.stopping) { sound.close(); return }
        this.sound = sound; this.ear = createEar(sound.rate); this.convert = createConverter(sound.rate)
        if (this.track !== track) sound.follow(new MediaStream([this.track!]))
        this.onstart?.()
      }, () => this.fail('broken'))
    }
    follow(track: MediaStreamTrack) { this.track = track; this.sound?.follow(new MediaStream([track])) }
    /** Closes its ear, and ends once all that was said is written down. */
    stop() {
      if (this.stopping) return
      this.stopping = true
      this.sound?.close()
      this.cut(this.pieces.length)
      void this.work()
    }
    abort() { this.over.abort(); this.sound?.close(); this.pieces = []; this.queue = [] }
    private fail(error: string) { if (this.over.signal.aborted) return; this.abort(); this.onerror?.({ error }); this.onend?.() }

    private hear(samples: Float32Array) {
      const { ear, convert, pieces } = this
      if (!ear || !convert || this.stopping || this.over.signal.aborted) return
      const happened = ear.hear(samples)
      pieces.push({ bytes: new Uint8Array(convert(samples).slice().buffer), level: samples.reduce((sum, value) => sum + value * value, 0) / samples.length, at: Date.now() })
      if (happened === 'begins') { this.said = true; this.tell() }
      if (happened === 'ends') { this.cut(pieces.length); return }
      if (!ear.speaks()) { while (pieces.length && msOf(pieces) - msOf(pieces.slice(0, 1)) >= BEFORE_MS) pieces.shift(); return }
      this.said ||= ear.quietMs() === 0
      const ms = msOf(pieces)
      if (ms >= LEAST_MS && ear.quietMs() >= SHORT_PAUSE_MS) this.cut(pieces.length)
      else if (ms >= MOST_MS) {
        let at = pieces.length - 1
        for (let i = at; i > 0 && msOf(pieces.slice(i)) < CUT_WITHIN_MS; i--) if (pieces[i]!.level < pieces[at]!.level) at = i
        this.cut(at + 1)
        // What is behind the cut is speech too.
        this.said = true
      }
    }
    private cut(count: number) {
      const piece = this.pieces.splice(0, count), said = this.said
      this.said = false
      if (!said || !piece.length) { this.tell(); return }
      this.queue.push({ bytes: piece.map(({ bytes }) => bytes), said: saidIn(piece) })
      if (this.queue.length > WAITING) { this.queue.shift(); this.left = true }
      void this.work()
    }
    /** What is settled now, and whether more of it is coming. An answer waits for that. */
    private tell(text = '', said?: Said) {
      const more = this.said || this.asking || this.queue.length > 0
      this.onresult?.({ resultIndex: 0, results: [...(text ? [words(text, true, said)] : []), ...(more ? [words('…', false)] : [])] })
    }
    /** One at a time, as the helper takes them, and so in their order. */
    private async work() {
      if (this.asking) return
      this.asking = true
      while (this.queue.length) {
        const piece = this.queue.shift()!, { signal } = this.over
        let text = '', busy = false
        try {
          const answer = await askMac(api, this.lang, piece.bytes, signal)
          this.failures = 0
          if ('lines' in answer) text = joinSpoken([...answer.lines, ...(answer.gaps ? [NOT_UNDERSTOOD] : [])])
          else {
            const why = whyOf(answer.reason)
            busy = why === 'busy'
            if (!signal.aborted && why && !busy) { this.fail(why === 'language' ? 'language-not-supported' : 'not-allowed'); return }
            // Noise, such as a door, has no words.
            if (!busy && answer.reason !== 'emptyTranscript') text = NOT_UNDERSTOOD
          }
        } catch {
          if (signal.aborted) return
          if (++this.failures === FAILURES) { this.fail('broken'); return }
          text = NOT_UNDERSTOOD
        }
        if (signal.aborted) return
        // It writes down a recording, or a message for the chat. What was said waits for that.
        if (busy) { this.queue.unshift(piece); await new Promise(resolve => setTimeout(resolve, BUSY_MS)); if (signal.aborted) return; continue }
        if (this.left) { this.left = false; text = joinSpoken([NOT_UNDERSTOOD, text]) }
        this.asking = this.queue.length > 0
        this.tell(text, piece.said)
        this.asking = true
      }
      this.asking = false
      if (this.stopping) this.onend?.()
    }
  }
}
