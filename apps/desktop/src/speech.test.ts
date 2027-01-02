// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { showWorkspace } from './api'
import { createTranslator } from './captions'
import type { microphone } from './microphone'
import { createSpeech, type RecognitionEngine } from './speech'

/** A browser engine that hears only what a test says. */
class Engine {
  static made: Engine[] = []
  static available = vi.fn(async (_: { langs: string[]; processLocally: boolean }) => 'available')
  lang = ''; processLocally = false
  onstart: (() => void) | null = null; onend: (() => void) | null = null
  onresult: ((event: unknown) => void) | null = null; onerror: ((event: { error: string }) => void) | null = null
  start = vi.fn(); stop = vi.fn(); abort = vi.fn()
  constructor() { Engine.made.push(this) }
  say(...said: [text: string, final: boolean][]) { this.onresult?.({ resultIndex: 0, results: said.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) }) }
}
const engine = () => Engine as unknown as RecognitionEngine
const newest = () => Engine.made.at(-1)!
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => { vi.useFakeTimers(); Engine.made = []; showWorkspace('key') })
afterEach(() => { showWorkspace(undefined); vi.clearAllMocks(); vi.useRealTimers() })

describe('the one that listens', () => {
  it('keeps what was said, and goes on when the engine ends after a silence', async () => {
    const speech = createSpeech(engine)
    speech.start('key', 'ko-KR', true); expect(speech.get().step).toBe('starting'); await pass(0)
    expect([speech.get().step, newest().lang, newest().processLocally]).toEqual(['starting', 'ko-KR', true])
    Engine.made = [newest()]
    newest().onstart!(); newest().say([' Hello  there ', true], ['and', false])
    expect(speech.get()).toMatchObject({ step: 'listening', lines: [{ text: 'Hello there' }], interim: 'and' })
    await pass(5000); newest().onend!(); await pass(250)
    expect(Engine.made.filter(({ start }) => start.mock.calls.length)).toHaveLength(2)
    newest().say(['x'.repeat(2500), true])
    expect(speech.get().lines.map(({ text }) => text.length)).toEqual([11, 1000, 1000, 500])
    for (let i = 0; i < 300; i++) newest().say(['line ' + i, true])
    expect([speech.get().lines.length, new Set(speech.get().lines.map(({ id }) => id)).size, speech.get().lines.at(-1)!.text]).toEqual([200, 200, 'line 299'])
  })

  it('hears nothing any more once it was stopped, and starts nothing by itself', async () => {
    const speech = createSpeech(engine)
    speech.start('key', 'en-US', false)
    const first = newest(), { onstart, onresult, onend, onerror } = first
    expect(first.processLocally).toBe(false)
    first.say(['one', true]); speech.stop()
    expect([speech.get().step, speech.get().lines, first.abort.mock.calls.length, first.onresult, first.onend]).toEqual(['off', [], 1, null, null])
    // An engine can have taken its handlers before that, and calls them later.
    const late = () => { onstart!(); onresult!({ resultIndex: 0, results: [Object.assign([{ transcript: 'AFTER STOP' }], { isFinal: true })] }); onerror!({ error: 'not-allowed' }); onend!() }
    late(); await pass(60_000)
    expect([Engine.made.length, speech.get()]).toEqual([1, { step: 'off', session: 1, language: 'en-US', lines: [], interim: '', local: false, problem: undefined }])
    // Not into the next session either.
    speech.start('key', 'en-US', false); newest().onstart!(); newest().say(['two', true]); late(); await pass(60_000)
    expect([Engine.made.length, speech.get().step, speech.get().session, speech.get().lines.map(({ text }) => text)]).toEqual([2, 'listening', 2, ['two']])
    speech.stop(); Engine.made = [first]
    // Also between two rounds.
    speech.start('key', 'en-US', false); newest().onend!(); speech.stop(); await pass(60_000)
    expect(Engine.made).toHaveLength(2)
  })

  it('closes the microphone when it is told to finish, and still takes the last words, but waits for them only a moment', async () => {
    const released = vi.fn(), heard = vi.fn(), owner = { hold: vi.fn(() => ({ stream: vi.fn(), release: released, heard })), beside: vi.fn(() => 'recording') } as unknown as typeof microphone
    const voice = createSpeech(engine, owner, 'voice'), seen: string[][] = []
    voice.watch(() => { if (voice.get().step === 'listening') seen.push([...voice.get().lines.map(({ text }) => text), voice.get().interim]) })
    voice.start('key', 'ko-KR', false); newest().onstart!(); expect(heard).not.toHaveBeenCalled(); newest().say(['세 시', false])
    expect(owner.hold).toHaveBeenCalledWith('voice', true, expect.any(Function), expect.any(Function))
    // The microphone gives sound, so its next end is no failed try.
    expect(heard).toHaveBeenCalled()
    const over = vi.fn(); void voice.finish().then(over); await pass(0)
    expect([newest().stop.mock.calls.length, newest().abort.mock.calls.length, released.mock.calls.length, over.mock.calls.length]).toEqual([1, 0, 1, 0])
    // The microphone that was closed is no fault of the engine any more.
    newest().onerror!({ error: 'audio-capture' }); newest().say(['세 시에 만나요', true]); newest().onend!(); await pass(0)
    expect([seen.at(-1), over.mock.calls.length, voice.get().step, voice.get().problem]).toEqual([['세 시에 만나요', ''], 1, 'off', undefined])
    // One that never answers.
    voice.start('key', 'ko-KR', false); newest().onstart!(); void voice.finish().then(over); await pass(1900); expect(over).toHaveBeenCalledTimes(1)
    await pass(200); expect([over.mock.calls.length, voice.get().step]).toEqual([2, 'off'])
    // One that did not listen yet, and none at all.
    voice.start('key', 'ko-KR', false); void voice.finish().then(over); await pass(0); expect([over.mock.calls.length, newest().abort.mock.calls.length]).toEqual([3, 1])
    void voice.finish().then(over); await pass(0); expect(over).toHaveBeenCalledTimes(4)
  })

  it('leaves nothing out of what is spoken for a message when the engine ends after a silence', async () => {
    const voice = createSpeech(engine, undefined, 'voice')
    voice.start('key', 'en-US', false); newest().onstart!(); newest().say(['one two', false]); newest().onend!()
    expect([voice.get().lines.map(({ text }) => text), voice.get().interim]).toEqual([['one two'], ''])
    await pass(1000); newest().onstart!(); newest().say(['x'.repeat(2500), true]); expect(voice.get().lines.map(({ text }) => text.length)).toEqual([7, 2500])
    voice.stop()
  })

  it('refuses to listen here when the engine cannot promise it any more', async () => {
    const speech = createSpeech(engine), started = () => Engine.made.filter(({ start }) => start.mock.calls.length).length
    Engine.available.mockResolvedValueOnce('unavailable')
    speech.start('key', 'ko-KR', true); await pass(0)
    expect([speech.get().step, speech.get().problem, started()]).toEqual(['off', 'The speech recognition cannot keep the sound on this computer.', 0])
    // An engine without the switch would send the sound away and say nothing.
    class Old { static available = async () => 'available'; start = vi.fn() }
    const old = createSpeech(() => Old as unknown as RecognitionEngine)
    expect(await old.staysHere('ko-KR')).toBe(false)
    old.start('key', 'ko-KR', true); await pass(0); expect(old.get().problem).toBe('The speech recognition cannot keep the sound on this computer.')
    // One that has the switch and does not obey it, or that cannot be made at all.
    for (const Broken of [class extends Engine { constructor() { super(); Object.defineProperty(this, 'processLocally', { get: () => false, set: () => undefined }) } }, class extends Engine { constructor() { super(); if (Engine.made.length % 2 === 0) throw new Error('No') } }]) {
      Engine.made = []; Engine.available.mockResolvedValue('available')
      const broken = createSpeech(() => Broken as unknown as RecognitionEngine)
      broken.start('key', 'ko-KR', true); await pass(0)
      expect([broken.get().step, broken.get().problem, started()]).toEqual(['off', 'The speech recognition cannot keep the sound on this computer.', 0])
    }
    // It could do it at first, and not any more when it starts again after a silence.
    Engine.made = []; speech.start('key', 'ko-KR', true); await pass(0); expect(started()).toBe(1)
    await pass(5000); Engine.available.mockResolvedValueOnce('unavailable'); newest().onend!(); await pass(1000)
    expect([speech.get().step, speech.get().problem, started()]).toEqual(['off', 'The speech recognition cannot keep the sound on this computer.', 1])
    Engine.made = []
    // It was stopped while it was being asked.
    speech.start('key', 'ko-KR', true); speech.stop(); await pass(60_000)
    expect([speech.get().step, speech.get().problem, started()]).toEqual(['off', undefined, 0])
  })

  it('is not started again by what an engine says while it is stopped', async () => {
    const speech = createSpeech(engine)
    speech.start('key', 'en-US', false); const one = newest(), { onend, onresult } = one
    one.abort.mockImplementation(() => { onresult!({ resultIndex: 0, results: [Object.assign([{ transcript: 'last' }], { isFinal: true })] }); onend!() })
    speech.stop(); await pass(60_000)
    expect([speech.get().step, speech.get().lines, Engine.made.length]).toEqual(['off', [], 1])
  })

  it('stops and forgets when another workspace is shown', () => {
    const speech = createSpeech(engine)
    speech.start('key', 'en-US', false); newest().say(['Secret', true])
    showWorkspace('other')
    expect(speech.get()).toMatchObject({ step: 'off', lines: [], problem: 'Another workspace was opened, so nobody listens any more.' })
    expect(newest().abort).toHaveBeenCalledTimes(1)
  })

  it('gives up when the engine cannot, and says why', async () => {
    const speech = createSpeech(engine)
    for (const [error, text] of [['not-allowed', /may not use the microphone/], ['audio-capture', /No microphone/], ['language-not-supported', /This language/]] as const) {
      speech.start('key', 'en-US', false); newest().onerror!({ error })
      expect([speech.get().step, speech.get().problem]).toEqual(['off', expect.stringMatching(text)])
    }
    Engine.made = []
    speech.start('key', 'en-US', false)
    for (let i = 0; i < 6; i++) { newest().onerror!({ error: 'network' }); newest().onend!(); await pass(250 * 2 ** (i + 1)) }
    expect([Engine.made.length, speech.get().problem]).toEqual([6, 'The speech recognition stopped working. Try again later.'])
    const none = createSpeech(() => undefined)
    none.start('key', 'en-US', false)
    expect([none.supported(), none.get().step, none.get().problem, await none.staysHere('en-US')]).toEqual([false, 'off', 'This app cannot recognize speech here.', false])
  })

  it('knows whether the sound stays here only from an engine that says so', async () => {
    const speech = createSpeech(engine)
    expect(await speech.staysHere('ko-KR')).toBe(true)
    expect(Engine.available).toHaveBeenCalledWith({ langs: ['ko-KR'], processLocally: true })
    Engine.available.mockResolvedValueOnce('downloadable'); expect(await speech.staysHere('ko-KR')).toBe(false)
    Engine.available.mockRejectedValueOnce(new Error('?')); expect(await speech.staysHere('ko-KR')).toBe(false)
  })
})

describe('the translator', () => {
  const settled = () => pass(0)
  const said = (...texts: string[]) => texts.map((text, id) => ({ id, text }))
  type Ask = { lines: string[]; before: string[]; after?: string }

  it('asks for each line once, together with what was said meanwhile', async () => {
    let answer = () => {}
    const ask = vi.fn(({ lines }: Ask) => new Promise<{ translations: string[] }>(resolve => { answer = () => resolve({ translations: lines.map(line => line + '!') }) }))
    const translator = createTranslator(ask, vi.fn()), all = said('a', 'b', 'c', ' '), [a, b, c] = all
    translator.want([a!], [a!]); translator.want([a!, b!], [a!, b!]); translator.want([b!, c!, all[3]!], all)
    expect([ask.mock.calls.map(([ask]) => ask), translator.busy()]).toEqual([[{ lines: ['a'], before: [] }], true])
    answer(); await settled(); expect(ask.mock.calls.at(-1)![0]).toEqual({ lines: ['b', 'c'], before: ['a'], after: ' ' })
    answer(); await settled(); translator.want(all, all)
    expect([ask.mock.calls.length, translator.of(a!), translator.of(c!), translator.busy()]).toEqual([2, 'a!', 'c!', false])
  })

  it('shows solumd what was really said before each line, whatever is on the screen', async () => {
    const ask = vi.fn(async ({ lines }: Ask) => ({ translations: lines }))
    const translator = createTranslator(ask, vi.fn()), all = said('hi', 'The verification', 'code is', '482913', 'ok', 'fine', 'ok', 'bye')
    const asked = async () => { await settled(); const asks = ask.mock.calls.map(([ask]) => ask); ask.mockClear(); return asks }
    // Only one line is on the screen when it begins.
    translator.want([all[3]!], all.slice(0, 4))
    expect(await asked()).toEqual([{ lines: ['482913'], before: ['The verification', 'code is'] }])
    // Another place in a recording, and back again. What lies between was never asked for.
    translator.want([all[7]!], all); translator.want([all[2]!], all)
    expect(await asked()).toEqual([{ lines: ['bye'], before: ['fine', 'ok'] }, { lines: ['code is'], before: ['hi', 'The verification'], after: '482913' }])
    // The same word at another place has something else before it. What is known already makes a gap.
    translator.want(all.slice(1), all)
    expect(await asked()).toEqual([{ lines: ['The verification'], before: ['hi'], after: 'code is' }, { lines: ['ok', 'fine', 'ok'], before: ['code is', '482913'], after: 'bye' }])
    // A transcript that is edited meanwhile has other lines at these places.
    let answer = () => {}
    ask.mockImplementationOnce(({ lines }) => new Promise(resolve => { answer = () => resolve({ translations: lines }) }))
    translator.want(said('new'), said('new')); translator.want([{ id: 20, text: 'x' }], [{ id: 19, text: 'w' }, { id: 20, text: 'x' }]); translator.want([{ id: 21, text: 'y' }], [{ id: 20, text: 'code is' }, { id: 21, text: 'y' }])
    answer()
    expect((await asked()).slice(1)).toEqual([{ lines: ['x'], before: ['w'] }, { lines: ['y'], before: ['code is'] }])
  })

  it('sends nothing that waited when it has to rest, also not after a failure', async () => {
    let answer = (_?: Error) => {}
    const ask = vi.fn(({ lines }: Ask) => new Promise<{ translations: string[] }>((resolve, reject) => { answer = error => error ? reject(error) : resolve({ translations: lines }) }))
    const translator = createTranslator(ask, vi.fn()), all = said('a', 'b', 'c')
    translator.want([all[0]!], all); translator.want([all[1]!], all); translator.rest()
    answer(); await pass(60_000)
    expect([ask.mock.calls.length, translator.of(all[0]!), translator.busy()]).toEqual([1, 'a', false])
    translator.want([all[1]!], all); translator.want([all[2]!], all); translator.rest()
    answer(new Error('Limit reached')); await pass(60_000)
    expect([ask.mock.calls.length, translator.busy()]).toEqual([2, false])
    // After a failure it waits to try once more.
    translator.want([all[1]!], all); answer(new Error('Limit reached')); await settled(); translator.rest(); await pass(60_000)
    expect([ask.mock.calls.length, translator.problem()]).toEqual([3, undefined])
    translator.want([all[2]!], all); answer(); await settled()
    expect(translator.of(all[2]!)).toBe('c')
  })

  it('sends as much at once as solumd takes, and lets the oldest go when it is too slow', async () => {
    const ask = vi.fn(async ({ lines }: Ask) => ({ translations: lines }))
    const translator = createTranslator(ask, vi.fn())
    const long = said('x'.repeat(3000), 'y'.repeat(3000), 'z'.repeat(4001), ...Array.from({ length: 30 }, (_, i) => 'n' + i))
    translator.want(long, long)
    await settled()
    expect(ask.mock.calls.map(([{ lines }]) => lines.length)).toEqual([1, 1, 20, 10])
    // Each part goes on from the one before it.
    expect(ask.mock.calls[3]![0]).toMatchObject({ before: ['n18', 'n19'] })
    ask.mockClear()
    const many = said(...Array.from({ length: 100 }, (_, i) => 'm' + i))
    translator.want(many, many); await settled()
    expect(ask.mock.calls.flatMap(([{ lines }]) => lines)).toEqual(Array.from({ length: 60 }, (_, i) => 'm' + (i + 40)))
    expect(ask.mock.calls[0]![0].before).toEqual(['m38', 'm39'])
  })

  it('tries once more after a failure and then waits for the user', async () => {
    const ask = vi.fn(async ({ lines }: Ask) => { if (ask.mock.calls.length < 4) throw new Error('Limit reached'); return { translations: lines } })
    const translator = createTranslator(ask, vi.fn()), all = said('a', 'b', 'c')
    translator.want([all[0]!], all); await settled(); translator.want([all[1]!], all); await settled()
    expect([ask.mock.calls.length, translator.problem()]).toEqual([1, undefined])
    await pass(2000); expect([ask.mock.calls.length, (translator.problem() as Error).message]).toEqual([2, 'Limit reached'])
    translator.want([all[2]!], all); await pass(60_000); expect(ask).toHaveBeenCalledTimes(2)
    translator.again(); await pass(2000)
    expect([translator.problem(), translator.of(all[0]!), translator.of(all[2]!)]).toEqual([undefined, 'a', 'c'])
  })

  it('takes no late answer after it was closed, and asks for nothing', async () => {
    let answer = (_: { translations: string[] }) => {}
    const changed = vi.fn(), ask = vi.fn((_ask: Ask, _signal: AbortSignal) => new Promise<{ translations: string[] }>(resolve => { answer = resolve }))
    const translator = createTranslator(ask, changed), all = said('a', 'b', 'c')
    translator.want([all[0]!], all); translator.want([all[1]!], all); translator.close()
    expect(ask.mock.calls[0]![1].aborted).toBe(true)
    changed.mockClear(); answer({ translations: ['A'] }); translator.want([all[2]!], all); await pass(60_000)
    expect([ask.mock.calls.length, translator.of(all[0]!), changed.mock.calls.length]).toEqual([1, undefined, 0])
  })
})
