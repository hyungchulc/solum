import { inPlaceOf, isShortText, leftAlone, plainText, whatToWrite, type QuickWriteApp, type QuickWriteAsk, type QuickWriteKind, type QuickWriteState, type QuickWritten } from '../../../packages/core/src/capture/quickWrite'
import { SPOKEN } from '../../../packages/core/src/captions/captions'
import type { MessageKey } from './i18n'
import { WHY_NOT, type Mac } from './macSpeech'
import { quickWritePermission, type QuickWriteAccess } from './quickWritePermission'
import type { createVoice } from './voice'

/** Why the Mac app reads or inserts nothing, in the words of quick_write.rs. */
export type QuickWriteWhy = 'itself' | 'unverified' | 'permission' | 'secure' | 'moved' | 'no-field' | 'keys' | 'failed'
export interface QuickWriteEvent {
  action: 'dictate' | 'write' | 'type' | 'cancel'
  down: boolean
  /** When the key went down or up. A window that is only being loaded hears of it later. */
  at: number
  /** Another one for every new use. A press with the one from before is about what is going on. */
  ticket: number
  app?: QuickWriteApp; why?: QuickWriteWhy
}
export interface QuickWriteSeen { selection: string; editable: boolean; draft: string; window: string; why?: QuickWriteWhy }
/** Copied when it could not be inserted. With neither, the text is nowhere but here. */
export interface QuickWriteInserted { inserted: boolean; copied: boolean; why?: QuickWriteWhy }
export type QuickWritePane = 'accessibility' | 'microphone' | 'speech'

/**
 * All that Quick write needs of the computer. The Mac app is one, and a test is another. `ticket` is the app that was in front at the
 * press, so none of it can be about another one.
 */
export interface QuickWriteNative {
  accessibility: () => Promise<QuickWriteAccess | undefined>
  /** Checks for a secure field without reading the text. */
  check: (ticket: number) => Promise<QuickWriteWhy | undefined>
  events: () => Promise<QuickWriteEvent[]>
  /** `around` also reads the window. Only while that app is in front. */
  read: (ticket: number, around: boolean) => Promise<QuickWriteSeen>
  /** `status` leaves the keyboard with the other app. */
  show: (ticket: number, stage: 'status' | 'field' | 'preview' | 'permission') => Promise<void>
  insert: (ticket: number, text: string) => Promise<QuickWriteInserted>
  copy: (text: string) => Promise<boolean>
  close: (ticket: number) => Promise<void>
  settings: (pane: QuickWritePane) => Promise<boolean>
}
/** What it asks solumd for. */
export interface QuickWriteBackend {
  state: () => Promise<QuickWriteState>
  write: (ask: QuickWriteAsk, signal: AbortSignal) => Promise<QuickWritten>
  cleanUp: (words: string, app: QuickWriteApp, signal: AbortSignal) => Promise<QuickWritten>
  keep: (entry: { kind: QuickWriteKind; app: QuickWriteApp; request: string; result: string }) => Promise<unknown>
  /** To recognize what is said on this Mac. */
  speech: Mac['api']
}

/** A press that is shorter is a plain press. As for the microphone button of Home. */
export const TAP_MS = 350
/** How long a note stays, and how long a model may take. */
export const NOTE_MS = 6000, MODEL_MS = 240_000

const WHY: Record<QuickWriteWhy, MessageKey> = {
  itself: 'Quick write is for other apps. In Solum, use the microphone button below the message.',
  permission: 'macOS does not let Solum read text in this app.',
  unverified: 'Solum could not check the active field. Click a text field and try again.',
  secure: 'A password field is active, so Quick write does nothing.',
  moved: 'Solum cannot tell which app is in front. Click where you want to write, and try again.',
  'no-field': 'There is no text field here.', keys: 'A key was still held.', failed: 'It could not be inserted.',
}
const COPIED: Record<QuickWriteWhy, MessageKey> = {
  itself: 'Another app is in front now, so the text was copied. Paste it where you want it.',
  moved: 'Another app is in front now, so the text was copied. Paste it where you want it.',
  permission: 'The text was copied. macOS does not let Solum insert it in this app.',
  unverified: 'The text was copied because Solum could not check the active field.',
  secure: 'A password field is active, so the text was copied and not inserted.',
  'no-field': 'There is no text field here, so the text was copied.',
  keys: 'A key was still held, so the text was copied.', failed: 'It could not be inserted, so the text was copied.',
}
/** What the voice of Home says, where it is another one here, and what the user can do about it. */
const SAID: Partial<Record<MessageKey, { note?: MessageKey; allow?: QuickWritePane }>> = {
  'The words are in the message.': {}, 'Cancelled. The message is as it was.': {},
  [WHY_NOT.permission]: { note: 'Solum may not recognize speech yet. Allow it in the settings of Solum, under General, Quick write.' },
  [WHY_NOT.denied]: { note: WHY_NOT.denied, allow: 'speech' },
  'Solum may not use the microphone or the speech recognition. Allow it in the settings of your computer, and try again.': { note: 'Solum may not use the microphone or the speech recognition. Allow it in the settings of your computer, and try again.', allow: 'microphone' },
}
const of = (said: MessageKey | undefined) => said ? SAID[said] ?? { note: said } : {}
const TOO_LONG: MessageKey = 'The model took too long, so Solum stopped waiting for it.'
const LET_GO: MessageKey = 'It was let go of before Solum could listen. Wait for “Listening” and then speak.'

export interface QuickWriteView {
  /** `note` says something and closes by itself. `failed` waits for the user. */
  step: 'off' | 'starting' | 'listening' | 'ending' | 'typing' | 'writing' | 'cleaning' | 'preview' | 'inserting' | 'failed' | 'note'
  action?: 'dictate' | 'write' | 'type'
  app?: QuickWriteApp
  /** What is being said. */
  heard: string
  /** What was said or typed for a model, or what was dictated. */
  request: string
  text: string
  /** Missing where no model wrote it. */
  written?: Omit<QuickWritten, 'text'>
  note?: MessageKey
  /** What went wrong: an error of solumd, or one of the texts of the app. */
  problem?: unknown
  /** What the user can allow in the settings of the computer. */
  allow?: QuickWritePane
  permission?: ReturnType<typeof quickWritePermission>
}
const OFF: QuickWriteView = { step: 'off', heard: '', request: '', text: '' }

/**
 * One use of Quick write after the other: a press, what is said or typed, the model, a look at it, and one insertion. Nothing goes to the
 * other app but by `insert`, and only from here: the words as they were said, or a text of a model after the user has seen it, unless they
 * want short ones without that. After anything that went wrong, only the button inserts. What was read in the other app is only given to
 * solumd as data.
 */
export function createQuickWrite(native: QuickWriteNative, backend: QuickWriteBackend, voice: Pick<ReturnType<typeof createVoice>, 'get' | 'watch' | 'start' | 'release' | 'cancel' | 'forget'>, locale: () => keyof typeof SPOKEN, opened: (state: QuickWriteState) => void = () => {}) {
  interface Run {
    ticket: number; action: 'dictate' | 'write' | 'type'; app: QuickWriteApp; at: number; up?: number
    why?: QuickWriteWhy
    /** A press that was short, so it listens until the next one. */
    tapped?: boolean
    state?: QuickWriteState; seen: QuickWriteSeen; abort: AbortController; quiet: () => void; timer?: ReturnType<typeof setTimeout>
    /** Called when the key goes up. */
    letGo?: () => void
    /** The user had to look at something already, so nothing goes on without them any more. */
    looked?: boolean
  }
  let view = OFF, run: Run | undefined, draining: Promise<void> | undefined, again = false
  const listeners = new Set<() => void>()
  const set = (next: Partial<QuickWriteView>) => { view = { ...view, ...next }; listeners.forEach(listener => listener()) }
  const quiet = (mine: Run) => { mine.quiet(); mine.quiet = () => {}; clearTimeout(mine.timer) }

  /** Over. The other app is as it was, but for what was inserted. */
  function close(mine: Run) {
    if (run !== mine) return
    run = undefined; quiet(mine); mine.abort.abort(); voice.cancel(); voice.forget()
    view = OFF; set({})
    void native.close(mine.ticket).catch(() => {})
  }
  /** Shows the window. Where that cannot be done, the use is over in the Mac app already. */
  const show = (mine: Run, stage: 'status' | 'field' | 'preview' | 'permission') => native.show(mine.ticket, stage).catch(() => close(mine))
  function note(mine: Run, note: MessageKey | undefined, more: Partial<QuickWriteView> = {}) {
    if (run !== mine) return
    if (!note) { close(mine); return }
    quiet(mine); set({ ...more, step: 'note', note })
    if (more.allow === 'accessibility') {
      void native.accessibility().then(access => {
        if (run === mine && access) set({ permission: quickWritePermission(access) })
      })
      mine.timer = setTimeout(() => close(mine), NOTE_MS * 3)
      void show(mine, 'permission')
      return
    }
    // What can be allowed with a button waits a little longer for it.
    mine.timer = setTimeout(() => close(mine), more.allow ? NOTE_MS * 2 : NOTE_MS)
    void show(mine, 'status')
  }
  function fail(mine: Run, problem: unknown) {
    if (run !== mine) return
    quiet(mine); mine.looked = true; set({ step: 'failed', problem, note: undefined }); void show(mine, 'field')
  }

  async function begin(event: QuickWriteEvent, up?: number) {
    if (run) { const old = run; run = undefined; quiet(old); old.abort.abort(); voice.cancel(); voice.forget() }
    const { ticket, at, why, app = { id: '', name: '' } } = event, action = event.action as Run['action']
    const mine: Run = run = { ticket, action, app, at, up, why: event.app ? why : 'moved', seen: { selection: '', editable: false, draft: '', window: '' }, abort: new AbortController(), quiet: () => {} }
    view = { ...OFF, step: 'starting', action, app: event.app }; set({})
    try { mine.state = await backend.state() } catch (problem) { fail(mine, problem); return }
    if (run !== mine) return
    const { general, excludeApps } = mine.state
    opened(mine.state)
    if (!general.quickWrite) { close(mine); return }
    if (mine.why && mine.why !== 'permission') { note(mine, WHY[mine.why]); return }
    if (leftAlone(app, { excludeApps })) { note(mine, 'Quick write leaves this app alone, because it is on your list of apps that Solum stays out of.'); return }
    // The field of its own takes the keyboard, so for that the app in front is read before.
    if (action !== 'type') await show(mine, 'status')
    if (action === 'dictate') { await listen(mine); return }
    const [seen, held] = await Promise.all([
      why === 'permission' ? { ...mine.seen, why } : native.read(ticket, general.quickWriteContext).catch((): QuickWriteSeen => ({ ...mine.seen, why: 'unverified' })),
      action === 'write' && heldOn(mine),
    ])
    if (run !== mine) return
    if (seen.why && seen.why !== 'permission') { note(mine, WHY[seen.why]); return }
    mine.seen = seen
    if (action === 'type') { set({ step: 'typing' }); await show(mine, 'field') }
    // A plain press asks for nothing in words, so the microphone stays closed.
    else if (held) await listen(mine)
    else await write(mine, '')
  }
  /** Whether the key is still down after the time of a plain press. */
  const heldOn = (mine: Run) => new Promise<boolean>(resolve => {
    const answer = () => { clearTimeout(timer); mine.letGo = undefined; resolve(run === mine && (mine.up === undefined || mine.up - mine.at >= TAP_MS)) }
    const timer = setTimeout(answer, mine.up === undefined ? Math.max(0, mine.at + TAP_MS - Date.now()) : 0)
    mine.letGo = answer
  })

  async function listen(mine: Run) {
    if (run !== mine) return
    const why = await native.check(mine.ticket).catch(() => 'unverified' as const)
    if (run !== mine) return
    if (why && why !== 'permission') { note(mine, WHY[why]); return }
    const { up, at, state } = mine, { general, appearance, privateMode, speaksHere, incognito, workspaceKey } = state!
    if (up !== undefined && up - at < TAP_MS) mine.tapped = true
    // It was held and let go of while the window was only being loaded.
    else if (up !== undefined) { note(mine, LET_GO); return }
    const unwatch = voice.watch(() => {
      if (run !== mine) return
      const { step, text, note: said } = voice.get()
      if (step !== 'off') { set({ step, heard: text }); return }
      // It ends with a note, and the words come right after that. Without any, the note is all there is.
      queueMicrotask(() => {
        if (run !== mine || !['starting', 'listening', 'ending'].includes(view.step)) return
        const { note: why, allow } = of(said)
        note(mine, why, { allow })
      })
    })
    mine.quiet = unwatch
    void voice.start(workspaceKey, general.voiceLanguage || appearance.captionSpoken || SPOKEN[locale()], privateMode ? 'never' : general.voiceElsewhere ? 'allowed' : 'ask', (text, released) => {
      if (run !== mine) return
      const said = voice.get().note
      quiet(mine)
      heard(mine, plainText(text), released, of(said).note)
    }, speaksHere ? { api: backend.speech, incognito } : undefined)
  }
  /** `released` is false when something else ended it, and then the user looks at it first. */
  function heard(mine: Run, words: string, released: boolean, said?: MessageKey) {
    if (!words) { note(mine, 'Nothing was heard, so nothing was added.'); return }
    set({ request: words, heard: '' })
    if (mine.action === 'dictate') {
      if (!released) { look(mine, words, undefined, said); return }
      if (mine.state!.general.quickWriteCleanUp) { void clean(mine, words); return }
      void insert(mine, words)
    } else if (released) void write(mine, words)
    // It can be finished by hand.
    else { set({ step: 'typing', note: said }); void show(mine, 'field') }
  }

  function look(mine: Run, text: string, written?: QuickWriteView['written'], note?: MessageKey, problem?: unknown) {
    mine.looked = true; set({ step: 'preview', text, written, note, problem }); void show(mine, 'preview')
  }
  /** The model has this long. Whoever closes the window ends it, too. */
  async function asked(mine: Run, ask: (signal: AbortSignal) => Promise<QuickWritten>): Promise<QuickWritten> {
    const timer = setTimeout(() => mine.abort.abort(), MODEL_MS)
    try { return await ask(mine.abort.signal) }
    catch (problem) { if (run === mine && mine.abort.signal.aborted) { mine.abort = new AbortController(); throw TOO_LONG } throw problem }
    finally { clearTimeout(timer) }
  }
  /** What a model wrote is seen first. Only short ones can go without that, when the user has chosen so. */
  function result(mine: Run, { text, ...written }: QuickWritten) {
    const words = plainText(text)
    if (mine.state!.general.quickWritePreview === 'long' && isShortText(words) && !mine.looked) { set({ text: words, written }); void insert(mine, words) }
    else look(mine, words, written)
  }
  async function clean(mine: Run, words: string) {
    set({ step: 'cleaning', problem: undefined, note: undefined })
    try {
      const written = await asked(mine, signal => backend.cleanUp(words, mine.app, signal))
      if (run === mine) result(mine, written)
    } catch (problem) { if (run === mine) look(mine, words, undefined, 'The words could not be cleaned up, so here they are as you said them.', problem) }
  }
  async function write(mine: Run, request: string) {
    const { selection, editable, draft, window } = mine.seen
    if (!whatToWrite({ request, selection, editable, window })) {
      note(mine, mine.seen.why === 'permission' ? WHY.permission : 'There is nothing to write about. Say or type what you want, or select some text first.', mine.seen.why === 'permission' ? { allow: 'accessibility' } : {})
      return
    }
    set({ step: 'writing', request, problem: undefined, note: undefined })
    try {
      const written = await asked(mine, signal => backend.write({ request, selection, editable, draft, window, app: mine.app }, signal))
      if (run === mine) result(mine, written)
    } catch (problem) { fail(mine, problem) }
  }

  const keep = (mine: Run, text: string) => void backend.keep({ kind: mine.action === 'dictate' ? 'dictate' : 'write', app: mine.app, request: mine.action === 'dictate' ? '' : view.request, result: text }).catch(() => {})
  async function insert(mine: Run, text: string) {
    if (run !== mine || view.step === 'inserting') return
    set({ step: 'inserting', text })
    const { selection, editable } = mine.seen
    const { inserted, copied, why = 'failed' } = await native.insert(mine.ticket, view.written && editable ? inPlaceOf(selection, text) : text).catch((): QuickWriteInserted => ({ inserted: false, copied: false }))
    if (run !== mine) return
    if ((inserted || copied) && why !== 'secure' && why !== 'unverified') keep(mine, text)
    if (inserted) close(mine)
    else if (copied) note(mine, COPIED[why], why === 'permission' ? { allow: 'accessibility' } : {})
    else look(mine, text, view.written, WHY.failed)
  }

  function handle(event: QuickWriteEvent) {
    const { action, down, ticket, at } = event, mine = run
    if (action === 'cancel') { if (down && mine) cancel(mine); else if (down) void native.close(ticket).catch(() => {}); return }
    if (down && (!mine || mine.ticket !== ticket)) { void begin(event); return }
    if (!mine || mine.ticket !== ticket) return
    if (!down) {
      if (action !== mine.action || mine.up !== undefined) return
      mine.up = at; mine.letGo?.()
      if (view.step !== 'listening' && !(view.step === 'starting' && voice.get().step === 'starting')) return
      if (at - mine.at < TAP_MS) mine.tapped = true
      else voice.release()
      return
    }
    // Pressed once more: the end of what it hears, or the window that is waiting somewhere behind.
    if (mine.tapped && voice.get().step !== 'off') voice.release()
    else if (view.step === 'typing' || view.step === 'failed') void show(mine, 'field')
    else if (view.step === 'preview') void show(mine, 'preview')
    else if (view.step === 'note' && view.allow === 'accessibility') void show(mine, 'permission')
  }
  /** Once it is on its way to the other app, it is too late. */
  function cancel(mine = run) { if (mine && view.step !== 'inserting') close(mine) }

  return {
    get: () => view,
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    /** The Mac app has something new. One round after the other, so that nothing changes places. */
    wake(): Promise<void> {
      if (draining) { again = true; return draining }
      return draining = (async () => {
        do {
          again = false
          for (const event of await native.events().catch((): QuickWriteEvent[] => [])) handle(event)
        } while (again)
      })().finally(() => { draining = undefined })
    },
    /** From the field. */
    ask(request: string) { if (run && (view.step === 'typing' || view.step === 'failed') && request.trim()) void write(run, request.trim()) },
    insert() { if (run && view.step === 'preview' && view.text) void insert(run, view.text) },
    async copy() {
      const mine = run, { text } = view
      if (!mine || view.step !== 'preview' || !text) return
      const copied = await native.copy(text).catch(() => false)
      if (run !== mine) return
      if (copied) { keep(mine, text); close(mine) } else set({ note: 'It could not be copied.' })
    },
    /** The same once more, with what was read at the press. */
    again() {
      if (!run || view.step !== 'preview' && view.step !== 'failed') return
      if (!run.state) { const { ticket, action, at, app, why } = run; void begin({ ticket, action, at, app, why, down: true }, at); return }
      if (run.action === 'dictate') void clean(run, view.request)
      else void write(run, view.request)
    },
    async allow(pane: QuickWritePane) {
      const mine = run
      if (!mine || view.allow !== pane) return
      // Keep the instructions beside System Settings until Close or Escape.
      if (pane === 'accessibility') clearTimeout(mine.timer)
      set({ problem: undefined })
      if (!await native.settings(pane).catch(() => false) && run === mine) {
        set({ problem: 'Apple permission or access check could not be completed. Check again in System Settings.' })
      }
    },
    cancel: () => cancel(),
  }
}
