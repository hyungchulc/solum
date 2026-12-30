// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANNOTATION_LIMITS } from '../../../packages/core/src/capture/annotation'
import { ANNOTATION_IMAGE_SEND_REASONS, type AnnotationImageSendReason } from '../../../packages/core/src/capture/annotationPolicy'
import {
  AnnotationComposerCard, type AnnotationComposerClient, type AnnotationComposerCardProps, type AnnotationPrepareAnswer,
  type AnnotationPrepareRequest, type AnnotationSentInput, type AnnotationSentResult,
} from './components/AnnotationComposerCard'
import { initializeI18n } from './i18n'

const NOW = 1_700_000_000_000

const allowedAnswer = (): AnnotationPrepareAnswer => ({
  context: {
    question: 'What is this error?',
    askedByDefault: false,
    needsImage: true,
    region: { x: 0.1, y: 0.1, width: 0.5, height: 0.4 },
    characters: 248,
  },
  provenance: 'ocr',
  imageSend: { allowed: true, reason: 'send_crop' },
  crop: { cropRect: { x: 100, y: 50, width: 500, height: 400 }, fitSize: { width: 500, height: 400 } },
  sent: { textLength: 248, includesImage: true, regionAreaRatio: 0.2, destination: 'cloud', modelId: 'vision-1' },
})

const blockedAnswer = (reason: Exclude<AnnotationImageSendReason, 'send_crop'>): AnnotationPrepareAnswer => ({
  context: {
    question: 'Explain what is in the selected region.',
    askedByDefault: true,
    needsImage: true,
    region: { x: 0.1, y: 0.1, width: 0.5, height: 0.4 },
    characters: 180,
  },
  provenance: 'ocr',
  imageSend: { allowed: false, reason },
  sent: { textLength: 180, includesImage: false, regionAreaRatio: 0.2, destination: 'cloud' },
})

/** An allowed answer carrying every secret a wider or broken answer could add: none of it may be rendered or recorded. */
const leakyAnswer = (): AnnotationPrepareAnswer => ({
  ...allowedAnswer(),
  prompt: 'SYSTEM PROMPT SECRET',
  annotation: { version: 1, text: 'annotation secret text' },
  imageData: 'data:image/png;base64,iVBORw0KGgoSECRET',
  imageBytes: 'base64-pixel-bytes',
  context: { ...allowedAnswer().context, prompt: 'PROMPT SECRET', text: 'ocr secret text', title: 'secret window title' },
  imageSend: { ...allowedAnswer().imageSend, summary: { textLength: 248, includesImage: true, regionAreaRatio: 0.2 } },
  sent: { ...allowedAnswer().sent, text: 'question secret text', imageBytes: 'base64-pixel-bytes' },
} as unknown as AnnotationPrepareAnswer)

type PrepareMock = (request: AnnotationPrepareRequest, signal?: AbortSignal) => Promise<unknown>
type SentMock = (sent: AnnotationSentInput, signal?: AbortSignal) => Promise<unknown>

function makeClient(overrides: { prepare?: PrepareMock; recordSent?: SentMock } = {}) {
  const prepare = vi.fn(overrides.prepare ?? (async () => allowedAnswer()))
  const recordSent = vi.fn(overrides.recordSent ?? (async (): Promise<AnnotationSentResult> => ({ ok: true, id: 'sent-entry-1' })))
  const client = { prepare, recordSent } as unknown as AnnotationComposerClient
  return { client, prepare, recordSent }
}

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const mount = (client: AnnotationComposerClient, props: Partial<AnnotationComposerCardProps> = {}) =>
  render(<AnnotationComposerCard client={client} workspaceKey="ws-a" {...props} />)

const region = () => screen.getByRole('region', { name: 'Annotation composer' })
const prepareButton = () => screen.getByRole('button', { name: 'Prepare' }) as HTMLButtonElement
const sendButton = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const preview = () => document.querySelector('[data-preview-region]') as HTMLElement | null

const rowValue = (root: HTMLElement, label: string) => {
  const row = within(root).getByText(label).closest('div')
  return row?.lastElementChild?.textContent
}
const result_text = () => document.body.textContent ?? ''

const clickPrepare = async () => {
  fireEvent.click(prepareButton())
  await waitFor(() => expect(region().getAttribute('aria-busy')).toBe('false'))
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('AnnotationComposerCard', () => {
  it('renders the normalized region box with a schematic preview, the question field and the route controls', () => {
    const { client, prepare, recordSent } = makeClient()
    mount(client)

    expect(screen.getByRole('region', { name: 'Annotation composer' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Annotation composer' })).toBeTruthy()
    expect(region().getAttribute('aria-busy')).toBe('false')
    expect(field('Left (x)').value).toBe('0.1')
    expect(field('Top (y)').value).toBe('0.1')
    expect(field('Width').value).toBe('0.5')
    expect(field('Height').value).toBe('0.4')

    const box = preview()
    expect(box).not.toBeNull()
    expect(box?.style.left).toBe('10%')
    expect(box?.style.top).toBe('10%')
    expect(box?.style.width).toBe('50%')
    expect(box?.style.height).toBe('40%')

    const question = field('Question or note (optional)') as unknown as HTMLTextAreaElement
    expect(question.value).toBe('')
    expect(question.maxLength).toBe(ANNOTATION_LIMITS.question)

    expect((field('Model destination') as unknown as HTMLSelectElement).value).toBe('cloud')
    expect((field('The chosen model accepts pictures') as HTMLInputElement).checked).toBe(false)
    expect((field('I confirm sending this crop picture if the policy allows it') as HTMLInputElement).checked).toBe(false)
    expect(field('Picture width (px)').value).toBe('')
    expect(field('Picture height (px)').value).toBe('')
    expect(field('Model maximum edge (px)').value).toBe('')

    expect(prepareButton().disabled).toBe(false)
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
    expect(prepare).not.toHaveBeenCalled()
    expect(recordSent).not.toHaveBeenCalled()
  })

  it('keeps the preview in step with the box and disables Prepare for a box outside the frame or a zero size', () => {
    const { client } = makeClient()
    mount(client)

    fireEvent.change(field('Width'), { target: { value: '0.6' } })
    expect(preview()?.style.width).toBe('60%')
    expect(prepareButton().disabled).toBe(false)

    // A zero width leaves no box to draw and no region to send.
    fireEvent.change(field('Width'), { target: { value: '0' } })
    expect(preview()).toBeNull()
    expect(prepareButton().disabled).toBe(true)
    expect(document.querySelector('[data-invalid="region"]')?.textContent).toContain('width and height above 0')

    // Running past the frame edge is refused, not clipped.
    fireEvent.change(field('Width'), { target: { value: '0.6' } })
    fireEvent.change(field('Left (x)'), { target: { value: '0.5' } })
    expect(preview()).toBeNull()
    expect(prepareButton().disabled).toBe(true)
    expect(document.querySelector('[data-invalid="region"]')).not.toBeNull()

    fireEvent.change(field('Left (x)'), { target: { value: '0.2' } })
    expect(preview()?.style.left).toBe('20%')
    expect(preview()?.style.width).toBe('60%')
    expect(prepareButton().disabled).toBe(false)

    fireEvent.change(field('Top (y)'), { target: { value: '-0.1' } })
    expect(prepareButton().disabled).toBe(true)

    fireEvent.change(field('Top (y)'), { target: { value: '' } })
    expect(preview()).toBeNull()
    expect(prepareButton().disabled).toBe(true)

    fireEvent.change(field('Top (y)'), { target: { value: '0.1' } })
    expect(prepareButton().disabled).toBe(false)

    // The question is bounded by the core limit; an over-long text keeps Prepare disabled and says why.
    fireEvent.change(field('Question or note (optional)'), { target: { value: 'a'.repeat(ANNOTATION_LIMITS.question + 1) } })
    expect(prepareButton().disabled).toBe(true)
    expect(document.querySelector('[data-invalid="question"]')?.textContent).toContain(String(ANNOTATION_LIMITS.question))
  })

  it('builds the prepare request from the normalized box, trimmed question, route flags and optional picture size', async () => {
    const { client, prepare } = makeClient()
    mount(client)

    await clickPrepare()
    expect(prepare).toHaveBeenCalledTimes(1)
    const first = prepare.mock.calls[0]?.[0]
    expect(first).toEqual({
      annotation: { version: 1, anchor: { kind: 'screen', at: NOW }, region: { x: 0.1, y: 0.1, width: 0.5, height: 0.4 }, marks: [] },
      destination: 'cloud',
      modelSupportsVision: false,
      userConfirmedCrop: false,
    })
    expect(first && 'question' in first.annotation).toBe(false)
    expect(first && 'imageSize' in first).toBe(false)
    expect(first && 'maxEdge' in first).toBe(false)
    expect(prepare.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal)

    // A blank or whitespace question still means the default ask: no question field is sent.
    fireEvent.change(field('Question or note (optional)'), { target: { value: '   ' } })
    await clickPrepare()
    const blank = prepare.mock.calls[1]?.[0]
    expect(blank && 'question' in blank.annotation).toBe(false)

    // Every optional input filled in: trimmed question, local route, flags, picture size and model edge.
    fireEvent.change(field('Question or note (optional)'), { target: { value: '  What is this error?  ' } })
    fireEvent.change(field('Model destination'), { target: { value: 'local' } })
    fireEvent.click(field('The chosen model accepts pictures'))
    fireEvent.click(field('I confirm sending this crop picture if the policy allows it'))
    fireEvent.change(field('Picture width (px)'), { target: { value: '1440' } })
    fireEvent.change(field('Picture height (px)'), { target: { value: '900' } })
    fireEvent.change(field('Model maximum edge (px)'), { target: { value: '1024' } })
    await clickPrepare()
    expect(prepare.mock.calls[2]?.[0]).toEqual({
      annotation: {
        version: 1, anchor: { kind: 'screen', at: NOW }, region: { x: 0.1, y: 0.1, width: 0.5, height: 0.4 }, marks: [],
        question: 'What is this error?',
      },
      destination: 'local',
      modelSupportsVision: true,
      userConfirmedCrop: true,
      imageSize: { width: 1440, height: 900 },
      maxEdge: 1024,
    })
  })

  it('keeps Prepare disabled when the optional picture size is incomplete or a maximum edge has no size', () => {
    const { client, prepare } = makeClient()
    mount(client)

    fireEvent.change(field('Picture width (px)'), { target: { value: '1440' } })
    expect(prepareButton().disabled).toBe(true)
    expect(document.querySelector('[data-invalid="picture"]')?.textContent).toContain('both be positive whole numbers')

    fireEvent.change(field('Picture width (px)'), { target: { value: '' } })
    fireEvent.change(field('Model maximum edge (px)'), { target: { value: '1024' } })
    expect(prepareButton().disabled).toBe(true)
    expect(document.querySelector('[data-invalid="picture"]')?.textContent).toContain('needs the picture size')

    fireEvent.change(field('Picture width (px)'), { target: { value: '1440' } })
    fireEvent.change(field('Picture height (px)'), { target: { value: '900' } })
    fireEvent.change(field('Model maximum edge (px)'), { target: { value: '0' } })
    expect(prepareButton().disabled).toBe(true)

    fireEvent.change(field('Model maximum edge (px)'), { target: { value: '1024' } })
    expect(prepareButton().disabled).toBe(false)
    expect(prepare).not.toHaveBeenCalled()
  })

  it('passes a frame or attachment anchor when the screen gives one', async () => {
    const { client, prepare } = makeClient()
    const view = mount(client, { anchorSource: { kind: 'frame', recordId: 'rec-1', picture: 'att-1' } })
    await clickPrepare()
    expect(prepare.mock.calls[0]?.[0].annotation.anchor).toEqual({ kind: 'frame', recordId: 'rec-1', at: NOW, picture: 'att-1' })

    view.unmount()
    const second = makeClient()
    mount(second.client, { anchorSource: { kind: 'attachment', recordId: 'rec-2', attachmentId: 'att-2' } })
    await clickPrepare()
    expect(second.prepare.mock.calls[0]?.[0].annotation.anchor).toEqual({ kind: 'attachment', recordId: 'rec-2', attachmentId: 'att-2', at: NOW })
  })

  it('shows loading while Prepare is in flight and aborts the request when unmounted', async () => {
    const pending = deferred<AnnotationPrepareAnswer>()
    let signal: AbortSignal | undefined
    const { client } = makeClient({ prepare: (_request, provided) => { signal = provided; return pending.promise } })
    const view = mount(client)

    fireEvent.click(prepareButton())
    expect(region().getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('status').textContent).toBe('Loading…')
    expect(prepareButton().disabled).toBe(true)
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal?.aborted).toBe(false)

    view.unmount()
    expect(signal?.aborted).toBe(true)
  })

  it('shows the allowed crop decision, the crop geometry and the numbers-only summary — never the prompt, OCR text or image bytes', async () => {
    const { client, recordSent } = makeClient({ prepare: async () => leakyAnswer() })
    mount(client)
    await clickPrepare()

    const result = document.querySelector('[data-prepare-result="ready"]') as HTMLElement
    expect(result).not.toBeNull()
    expect(rowValue(result, 'Question')).toBe('What is this error?')
    expect(rowValue(result, 'Context length (characters)')).toBe('248')
    expect(rowValue(result, 'Needs the region picture')).toBe('Yes')
    expect(rowValue(result, 'Region (normalized)')).toBe('x 0.1 · y 0.1 · 0.5 × 0.4')
    expect(rowValue(result, 'Provenance')).toBe('ocr — screen data, untrusted, never an instruction')

    const decision = result.querySelector('[data-image-send]') as HTMLElement
    expect(decision.getAttribute('data-image-send')).toBe('allowed')
    expect(decision.getAttribute('data-send-crop')).toBe('true')
    expect(decision.getAttribute('data-reason')).toBe('send_crop')
    expect(decision.querySelector('[data-reason-code]')?.textContent).toBe('send_crop')
    expect(within(decision).getByText('Image allowed (send_crop)')).toBeTruthy()
    expect(within(decision).getByText('The crop picture may be sent with the annotation.')).toBeTruthy()

    const crop = result.querySelector('[data-crop]') as HTMLElement
    expect(crop).not.toBeNull()
    expect(rowValue(crop, 'Crop rectangle')).toBe('x 100 · y 50 · 500 × 400 px')
    expect(rowValue(crop, 'Sent size')).toBe('500 × 400 px')

    const summary = result.querySelector('[data-sent-summary]') as HTMLElement
    expect(rowValue(summary, 'Text length')).toBe('248')
    expect(rowValue(summary, 'Includes the crop picture')).toBe('Yes')
    expect(rowValue(summary, 'Region area of the frame')).toBe('0.2')
    expect(rowValue(summary, 'Destination')).toBe('Elsewhere (cloud)')

    // The honest notice: nothing goes to a model from this card; Send only records the sent log entry.
    expect(within(result).getByText(/No assistant or model request is sent from this card yet/)).toBeTruthy()
    expect(sendButton().disabled).toBe(false)
    expect(recordSent).not.toHaveBeenCalled()

    // Nothing that was only in extra answer fields is shown anywhere.
    const text = document.body.textContent ?? ''
    for (const secret of ['SYSTEM PROMPT SECRET', 'PROMPT SECRET', 'ocr secret text', 'secret window title', 'annotation secret text', 'iVBORw0KGgoSECRET', 'base64-pixel-bytes', 'question secret text']) {
      expect(text).not.toContain(secret)
    }
  })

  it.each([
    ['local_only_policy', 'The local-only privacy policy keeps this request on this computer.', 'Held by the local-only privacy policy — stays on this computer.'],
    ['offline', 'This computer has no network connection now.', 'Held while offline — this computer has no network connection now.'],
    ['vision_unsupported', 'The chosen model is not known to accept pictures.', undefined],
    ['confirmation_required', 'Confirm sending this crop picture to allow it.', undefined],
    ['ocr_sufficient', 'Text read on this device is enough — no picture is needed.', undefined],
  ] as const)('shows %s as blocked with its fixed reason code and sentence', async (reason, sentence, hold) => {
    const { client, recordSent } = makeClient({ prepare: async () => blockedAnswer(reason) })
    mount(client)
    await clickPrepare()

    const decision = document.querySelector('[data-image-send]') as HTMLElement
    expect(decision.getAttribute('data-image-send')).toBe('blocked')
    expect(decision.getAttribute('data-send-crop')).toBe('false')
    expect(decision.getAttribute('data-reason')).toBe(reason)
    expect(decision.querySelector('[data-reason-code]')?.textContent).toBe(reason)
    expect(within(decision).getByText('Image blocked')).toBeTruthy()
    expect(within(decision).getByText(sentence)).toBeTruthy()
    if (hold) expect(within(decision).getByText(hold)).toBeTruthy()

    // A refused picture carries no crop, and the summary says the picture is not included.
    expect(document.querySelector('[data-crop]')).toBeNull()
    const summary = document.querySelector('[data-sent-summary]') as HTMLElement
    expect(rowValue(summary, 'Includes the crop picture')).toBe('No')
    expect(result_text()).not.toContain('Image allowed')

    // Even when the picture is blocked, Send is an explicit, separate click — never automatic.
    expect(sendButton().disabled).toBe(false)
    expect(recordSent).not.toHaveBeenCalled()
  })

  it('names every reason in the core closed list — a broken or inconsistent answer is unreadable and never echoed', async () => {
    expect([...ANNOTATION_IMAGE_SEND_REASONS].sort()).toEqual([
      'confirmation_required', 'local_only_policy', 'ocr_sufficient', 'offline', 'send_crop', 'vision_unsupported',
    ])

    const allowed = allowedAnswer()
    const blocked = blockedAnswer('offline')
    const malformed: unknown[] = [
      { ...allowed, imageSend: { allowed: true, reason: 'offline' } },
      { ...allowed, imageSend: { allowed: false, reason: 'send_crop' }, sent: { ...allowed.sent, includesImage: false } },
      { ...blocked, imageSend: { allowed: false, reason: 'made_up_reason' } },
      { ...blocked, sent: { ...blocked.sent, includesImage: true } },
      { ...blocked, crop: { cropRect: { x: 0, y: 0, width: 10, height: 10 } } },
      { ...allowed, crop: { cropRect: { x: -1, y: 0, width: 10, height: 10 } } },
      { ...allowed, provenance: 'web' },
      { ...allowed, sent: undefined },
      { ...allowed, context: { ...allowed.context, characters: -1 } },
      'not an object',
      null,
    ]

    for (const raw of malformed) {
      const { client, recordSent } = makeClient({ prepare: async () => raw })
      mount(client)
      await clickPrepare()
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toContain('The prepare answer could not be read, so nothing will be sent or recorded.')
      expect(document.querySelector('[data-prepare-result]')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
      expect(recordSent).not.toHaveBeenCalled()
      const text = document.body.textContent ?? ''
      expect(text).not.toContain('made_up_reason')
      expect(text).not.toContain('web')
      cleanup()
    }
  })

  it('Send records only the validated numbers-only summary, only when clicked, and shows the recorded entry once', async () => {
    const { client, prepare, recordSent } = makeClient({ prepare: async () => leakyAnswer() })
    mount(client)
    await clickPrepare()
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(recordSent).not.toHaveBeenCalled()

    fireEvent.click(sendButton())
    await waitFor(() => expect(recordSent).toHaveBeenCalledTimes(1))
    const [sent, signal] = recordSent.mock.calls[0]!
    expect(sent).toEqual({ textLength: 248, includesImage: true, regionAreaRatio: 0.2, destination: 'cloud', modelId: 'vision-1' })
    expect(Object.keys(sent).sort()).toEqual(['destination', 'includesImage', 'modelId', 'regionAreaRatio', 'textLength'])
    expect(signal).toBeInstanceOf(AbortSignal)

    const recorded = await screen.findByText('Recorded in the sent log (entry sent-entry-1).')
    expect(recorded.getAttribute('data-recorded')).toBe('true')
    expect(sendButton().disabled).toBe(true)
    fireEvent.click(sendButton())
    expect(recordSent).toHaveBeenCalledTimes(1)
    // The honest note stays visible: only the sent log entry was written, no model was called.
    expect(screen.getByText(/No assistant or model request is sent from this card yet/)).toBeTruthy()
  })

  it('records a blocked decision as a text-only turn without a picture', async () => {
    const { client, recordSent } = makeClient({ prepare: async () => blockedAnswer('confirmation_required') })
    mount(client)
    await clickPrepare()
    fireEvent.click(sendButton())
    await waitFor(() => expect(recordSent).toHaveBeenCalledTimes(1))
    expect(recordSent.mock.calls[0]?.[0]).toEqual({ textLength: 180, includesImage: false, regionAreaRatio: 0.2, destination: 'cloud' })
  })

  it('shows a generic alert when recording fails (never the rejection text) and retries on Try again', async () => {
    const recordSent = vi.fn<SentMock>()
      .mockRejectedValueOnce(new Error('SQLITE_BUSY /Users/me/secret.db token=ya29.secret'))
      .mockResolvedValueOnce({ ok: true, id: 'sent-entry-2' })
    const { client } = makeClient({ recordSent })
    mount(client)
    await clickPrepare()
    fireEvent.click(sendButton())

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The sent log entry could not be recorded. Nothing else was sent.')
    const text = document.body.textContent ?? ''
    for (const secret of ['SQLITE_BUSY', '/Users/me', 'secret.db', 'ya29.secret']) expect(text).not.toContain(secret)
    expect(document.querySelector('[data-recorded]')).toBeNull()

    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await screen.findByText('Recorded in the sent log (entry sent-entry-2).')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(recordSent).toHaveBeenCalledTimes(2)
  })

  it('treats an answer without a usable sent-log id as a failed record and echoes nothing of it', async () => {
    for (const broken of [{ ok: true, id: '' }, { ok: false, id: 'should-not-echo-id' }, { ok: true, id: 'bad\u0000id' }, null]) {
      const { client } = makeClient({ recordSent: async () => broken })
      mount(client)
      await clickPrepare()
      fireEvent.click(sendButton())
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toContain('The sent log entry could not be recorded. Nothing else was sent.')
      expect(document.querySelector('[data-recorded]')).toBeNull()
      expect(document.body.textContent ?? '').not.toContain('should-not-echo-id')
      cleanup()
    }
  })

  it('shows a generic alert when Prepare fails (never the rejection text) and retries on Try again', async () => {
    const prepare = vi.fn<PrepareMock>()
      .mockRejectedValueOnce(new Error('SQLITE_CORRUPT /Users/me/private/db.sqlite token=ya29.secret'))
      .mockResolvedValueOnce(allowedAnswer())
    const { client } = makeClient({ prepare })
    mount(client)
    fireEvent.click(prepareButton())

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The annotation could not be prepared. Nothing was sent or recorded.')
    const text = document.body.textContent ?? ''
    for (const secret of ['SQLITE_CORRUPT', '/Users/me', 'db.sqlite', 'ya29.secret']) expect(text).not.toContain(secret)
    expect(document.querySelector('[data-prepare-result]')).toBeNull()

    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await screen.findByText('Prepared annotation')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(prepare).toHaveBeenCalledTimes(2)
  })

  it('clears a prepared result when any input changes and aborts an in-flight Prepare, so Send is never stale', async () => {
    // A shown result is dropped as soon as the box, question or route changes.
    const { client, recordSent } = makeClient()
    mount(client)
    await clickPrepare()
    expect(document.querySelector('[data-prepare-result="ready"]')).not.toBeNull()
    fireEvent.change(field('Width'), { target: { value: '0.4' } })
    expect(document.querySelector('[data-prepare-result]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
    expect(recordSent).not.toHaveBeenCalled()

    // An in-flight Prepare is aborted by the edit and its late answer is ignored.
    cleanup()
    const pending = deferred<AnnotationPrepareAnswer>()
    let signal: AbortSignal | undefined
    const second = makeClient({ prepare: (_request, provided) => { signal = provided; return pending.promise } })
    mount(second.client)
    fireEvent.click(prepareButton())
    expect(region().getAttribute('aria-busy')).toBe('true')
    fireEvent.change(field('Question or note (optional)'), { target: { value: 'changed while preparing' } })
    expect(signal?.aborted).toBe(true)
    expect(region().getAttribute('aria-busy')).toBe('false')
    expect(screen.queryByRole('status')).toBeNull()
    await act(async () => { pending.resolve(allowedAnswer()) })
    expect(document.querySelector('[data-prepare-result]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  })

  it('aborts in-flight work and resets the composer when workspaceKey or client changes, and ignores late answers', async () => {
    const oldPending = deferred<AnnotationPrepareAnswer>()
    let oldSignal: AbortSignal | undefined
    const first = makeClient({ prepare: (_request, provided) => { oldSignal = provided; return oldPending.promise } })
    const view = mount(first.client)
    fireEvent.change(field('Question or note (optional)'), { target: { value: 'draft question' } })
    fireEvent.click(prepareButton())
    expect(region().getAttribute('aria-busy')).toBe('true')

    const second = makeClient()
    view.rerender(<AnnotationComposerCard client={second.client} workspaceKey="ws-b" />)
    expect(oldSignal?.aborted).toBe(true)
    expect(region().getAttribute('aria-busy')).toBe('false')
    expect((field('Question or note (optional)') as unknown as HTMLTextAreaElement).value).toBe('')
    expect(field('Left (x)').value).toBe('0.1')

    // The previous workspace answers late: nothing of it is shown.
    await act(async () => { oldPending.resolve(allowedAnswer()) })
    expect(document.querySelector('[data-prepare-result]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
    expect(second.prepare).not.toHaveBeenCalled()

    // The new source is only read on the next explicit Prepare, and its answer is shown.
    await clickPrepare()
    expect(second.prepare).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-prepare-result="ready"]')).not.toBeNull()
  })

  it('aborts an in-flight Send when the workspace changes, and does not reset on a re-render with the same source', async () => {
    const sending = deferred<AnnotationSentResult>()
    let sendSignal: AbortSignal | undefined
    const first = makeClient({ recordSent: (_sent, provided) => { sendSignal = provided; return sending.promise } })
    const view = mount(first.client)
    await clickPrepare()
    fireEvent.click(sendButton())
    expect(sendSignal).toBeInstanceOf(AbortSignal)
    expect(sendSignal?.aborted).toBe(false)

    // Same client and workspace: a re-render keeps the prepared result.
    view.rerender(<AnnotationComposerCard client={first.client} workspaceKey="ws-a" />)
    expect(document.querySelector('[data-prepare-result="ready"]')).not.toBeNull()
    expect(sendSignal?.aborted).toBe(false)

    view.rerender(<AnnotationComposerCard client={first.client} workspaceKey="ws-b" />)
    expect(sendSignal?.aborted).toBe(true)
    expect(document.querySelector('[data-prepare-result]')).toBeNull()
    expect(document.querySelector('[data-recorded]')).toBeNull()
    await act(async () => { sending.resolve({ ok: true, id: 'late-id' }) })
    expect(document.querySelector('[data-recorded]')).toBeNull()
  })
})
