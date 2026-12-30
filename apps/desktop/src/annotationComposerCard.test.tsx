// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANNOTATION_LIMITS } from '../../../packages/core/src/capture/annotation'
import { ANNOTATION_IMAGE_SEND_REASONS, type AnnotationImageSendReason } from '../../../packages/core/src/capture/annotationPolicy'
import {
  AnnotationComposerCard, type AnnotationAnchorInput, type AnnotationComposerClient, type AnnotationComposerCardProps,
  type AnnotationPrepareAnswer, type AnnotationPrepareRequest, type AnnotationRoute,
} from './components/AnnotationComposerCard'
import { initializeI18n } from './i18n'

const NOW = 1_700_000_000_000
const cloudRoute: AnnotationRoute = { destination: 'cloud', modelSupportsVision: false }
const screenSource: AnnotationAnchorInput = { kind: 'screen', captureId: 'screen-1' }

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
})

/** An allowed answer carrying every secret a wider or broken answer could add: none of it may be rendered. */
const leakyAnswer = (): AnnotationPrepareAnswer => ({
  ...allowedAnswer(),
  prompt: 'SYSTEM PROMPT SECRET',
  annotation: { version: 1, text: 'annotation secret text' },
  imageData: 'data:image/png;base64,iVBORw0KGgoSECRET',
  imageBytes: 'base64-pixel-bytes',
  context: { ...allowedAnswer().context, prompt: 'PROMPT SECRET', text: 'ocr secret text', title: 'secret window title' },
  sent: { textLength: 248, includesImage: true, regionAreaRatio: 0.2, destination: 'cloud', text: 'question secret text' },
} as unknown as AnnotationPrepareAnswer)

type PrepareMock = (request: AnnotationPrepareRequest, signal?: AbortSignal) => Promise<unknown>

function makeClient(overrides: { prepare?: PrepareMock } = {}) {
  const prepare = vi.fn(overrides.prepare ?? (async () => allowedAnswer()))
  const client = { prepare } as unknown as AnnotationComposerClient
  return { client, prepare }
}

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const mount = (client: AnnotationComposerClient, props: Partial<AnnotationComposerCardProps> = {}) =>
  render(<AnnotationComposerCard client={client} route={cloudRoute} anchorSource={screenSource} workspaceKey="ws-a" {...props} />)

const region = () => screen.getByRole('region', { name: 'Annotation preview' })
const prepareButton = () => screen.getByRole('button', { name: 'Prepare' }) as HTMLButtonElement
const consentBox = () => screen.getByRole('checkbox') as HTMLInputElement
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const preview = () => document.querySelector('[data-preview-region]') as HTMLElement | null

const rowValue = (root: HTMLElement, label: string) => {
  const row = within(root).getByText(label).closest('div')
  return row?.lastElementChild?.textContent
}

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

describe('AnnotationComposerCard (non-recording Prepare/Preview)', () => {
  it('renders a preview-only region with the normalized box, the question field, the read-only route and the bound crop consent', () => {
    const { client, prepare } = makeClient()
    mount(client)

    expect(screen.getByRole('region', { name: 'Annotation preview' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Annotation preview' })).toBeTruthy()
    expect(region().getAttribute('aria-busy')).toBe('false')
    expect(region().getAttribute('data-recording')).toBe('none')
    expect(screen.getByText(/Preview only — nothing is sent or recorded/)).toBeTruthy()
    expect(screen.getByText(/This card sends nothing to a model and writes nothing to "What leaves your computer"/)).toBeTruthy()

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

    // The route is shown read-only from the prop: no destination select and no vision checkbox to assert support.
    const routeBlock = document.querySelector('[data-route]') as HTMLElement
    expect(rowValue(routeBlock, 'Destination')).toBe('Elsewhere (cloud)')
    expect(rowValue(routeBlock, 'Accepts pictures')).toBe('No')
    expect(rowValue(routeBlock, 'Model')).toBe('Not set')
    expect(rowValue(routeBlock, 'Provider')).toBe('Not set')
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getAllByRole('checkbox')).toHaveLength(1)

    // The only checkbox is the crop consent, unchecked and bound to the current region and route.
    expect(consentBox().checked).toBe(false)
    expect(screen.getByText('Bound to: x 0.1 · y 0.1 · 0.5 × 0.4 → Elsewhere (cloud)')).toBeTruthy()
    expect(document.querySelector('[data-consent-bound]')).toBeNull()

    expect(prepareButton().disabled).toBe(false)
    expect(screen.queryByRole('button', { name: /Send/ })).toBeNull()
    expect(document.querySelector('[data-recorded]')).toBeNull()
    expect(prepare).not.toHaveBeenCalled()
  })

  it('keeps the preview in step with the box and disables Prepare for a box outside the frame or a zero size', () => {
    const { client } = makeClient()
    mount(client)

    fireEvent.change(field('Width'), { target: { value: '0.6' } })
    expect(preview()?.style.width).toBe('60%')
    expect(prepareButton().disabled).toBe(false)

    // A zero width leaves no box to draw, no region to send and no consent to give.
    fireEvent.change(field('Width'), { target: { value: '0' } })
    expect(preview()).toBeNull()
    expect(prepareButton().disabled).toBe(true)
    expect(consentBox().disabled).toBe(true)
    expect(document.querySelector('[data-invalid="region"]')?.textContent).toContain('width and height above 0')
    expect(screen.getByText('Fix the region, picture size and selection source before giving consent.')).toBeTruthy()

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
    expect(consentBox().disabled).toBe(false)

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

  it('builds the prepare request from the box, trimmed question, picture size, real route and bound consent', async () => {
    const { client, prepare } = makeClient()
    const view = mount(client)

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
    expect(first && 'modelId' in first).toBe(false)
    expect(first && 'providerId' in first).toBe(false)
    expect(first && 'imageSize' in first).toBe(false)
    expect(first && 'maxEdge' in first).toBe(false)
    expect(prepare.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal)

    // A blank or whitespace question still means the default ask: no question field is sent.
    fireEvent.change(field('Question or note (optional)'), { target: { value: '   ' } })
    await clickPrepare()
    const blank = prepare.mock.calls[1]?.[0]
    expect(blank && 'question' in blank.annotation).toBe(false)

    // The screen hands over a real local vision route; the card only reads it.
    const localRoute: AnnotationRoute = { destination: 'local', modelSupportsVision: true, modelId: 'vision-1', providerId: 'local-llm' }
    view.rerender(<AnnotationComposerCard client={client} route={localRoute} anchorSource={screenSource} workspaceKey="ws-a" />)
    const routeBlock = document.querySelector('[data-route]') as HTMLElement
    expect(rowValue(routeBlock, 'Destination')).toBe('On this computer (local)')
    expect(rowValue(routeBlock, 'Accepts pictures')).toBe('Yes')
    expect(rowValue(routeBlock, 'Model')).toBe('vision-1')
    expect(rowValue(routeBlock, 'Provider')).toBe('local-llm')

    fireEvent.change(field('Question or note (optional)'), { target: { value: '  What is this error?  ' } })
    fireEvent.change(field('Picture width (px)'), { target: { value: '1440' } })
    fireEvent.change(field('Picture height (px)'), { target: { value: '900' } })
    fireEvent.change(field('Model maximum edge (px)'), { target: { value: '1024' } })
    fireEvent.click(consentBox())
    expect(consentBox().checked).toBe(true)
    expect(screen.getByText('Bound to: x 0.1 · y 0.1 · 0.5 × 0.4 → On this computer (local) · vision-1')).toBeTruthy()
    expect(document.querySelector('[data-consent-bound]')).not.toBeNull()

    await clickPrepare()
    expect(prepare.mock.calls[2]?.[0]).toEqual({
      annotation: {
        version: 1, anchor: { kind: 'screen', at: NOW }, region: { x: 0.1, y: 0.1, width: 0.5, height: 0.4 }, marks: [],
        question: 'What is this error?',
      },
      destination: 'local',
      modelSupportsVision: true,
      userConfirmedCrop: true,
      modelId: 'vision-1',
      providerId: 'local-llm',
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

  it('passes a frame or attachment anchor and the source identity read-only, using the source capture time when given', async () => {
    const { client, prepare } = makeClient()
    const view = mount(client, { anchorSource: { kind: 'frame', recordId: 'rec-1', picture: 'att-1' } })
    expect((document.querySelector('[data-source]') as HTMLElement).textContent).toContain('Timeline frame rec-1 · picture att-1')
    await clickPrepare()
    expect(prepare.mock.calls[0]?.[0].annotation.anchor).toEqual({ kind: 'frame', recordId: 'rec-1', at: NOW, picture: 'att-1' })

    view.unmount()
    const second = makeClient()
    mount(second.client, { anchorSource: { kind: 'attachment', recordId: 'rec-2', attachmentId: 'att-2', at: 1_700_000_000_123 } })
    expect((document.querySelector('[data-source]') as HTMLElement).textContent).toContain('Attachment att-2 · record rec-2')
    await clickPrepare()
    expect(second.prepare.mock.calls[0]?.[0].annotation.anchor).toEqual({ kind: 'attachment', recordId: 'rec-2', attachmentId: 'att-2', at: 1_700_000_000_123 })
  })

  it('shows the frozen screen capture identity and refuses to prepare or consent without an immutable source identity', async () => {
    const { client } = makeClient()
    const view = mount(client)
    expect((document.querySelector('[data-source]') as HTMLElement).textContent).toContain('Frozen screen capture · screen-1')
    expect(prepareButton().disabled).toBe(false)
    expect(consentBox().disabled).toBe(false)
    view.unmount()

    const missing = makeClient()
    const bad = mount(missing.client, { anchorSource: { kind: 'screen', captureId: '   ' } as AnnotationAnchorInput })
    expect(document.querySelector('[data-invalid="source"]')).not.toBeNull()
    expect(prepareButton().disabled).toBe(true)
    expect(consentBox().disabled).toBe(true)
    fireEvent.click(prepareButton())
    expect(missing.prepare).not.toHaveBeenCalled()
    bad.unmount()

    for (const broken of [
      { kind: 'frame', recordId: '' },
      { kind: 'frame', recordId: 'rec-1', picture: 'bad\u0000picture' },
      { kind: 'attachment', recordId: 'rec-1', attachmentId: '   ' },
      { kind: 'screen', captureId: 'cap-1', at: -1 },
      { kind: 'other' },
      null,
    ]) {
      const { client: c } = makeClient()
      mount(c, { anchorSource: broken as unknown as AnnotationAnchorInput })
      expect(document.querySelector('[data-invalid="source"]')).not.toBeNull()
      expect(prepareButton().disabled).toBe(true)
      cleanup()
    }
  })

  it('binds consent to the selection source: the same box and route on another frame clears it and the old anchor is not sent', async () => {
    const { client, prepare } = makeClient()
    const frameA: AnnotationAnchorInput = { kind: 'frame', recordId: 'rec-A', picture: 'pic-A' }
    const frameB: AnnotationAnchorInput = { kind: 'frame', recordId: 'rec-B', picture: 'pic-B' }
    const view = mount(client, { anchorSource: frameA })

    fireEvent.click(consentBox())
    await clickPrepare()
    expect(prepare.mock.calls[0]?.[0]).toMatchObject({
      userConfirmedCrop: true,
      annotation: { anchor: { kind: 'frame', recordId: 'rec-A', picture: 'pic-A', at: NOW }, region: { x: 0.1, y: 0.1, width: 0.5, height: 0.4 } },
    })

    // Same geometry, same route, another frozen frame: the preview result is cleared and the consent is gone.
    view.rerender(<AnnotationComposerCard client={client} route={cloudRoute} anchorSource={frameB} workspaceKey="ws-a" />)
    expect(document.querySelector('[data-prepare-result]')).toBeNull()
    expect(consentBox().checked).toBe(false)
    expect(document.querySelector('[data-consent-bound]')).toBeNull()
    expect((document.querySelector('[data-source]') as HTMLElement).textContent).toContain('Timeline frame rec-B · picture pic-B')

    // The next Prepare sends frame B with userConfirmedCrop false — never B's anchor riding on A's consent.
    await clickPrepare()
    expect(prepare.mock.calls[1]?.[0]).toMatchObject({
      userConfirmedCrop: false,
      annotation: { anchor: { kind: 'frame', recordId: 'rec-B', picture: 'pic-B', at: NOW } },
    })

    // Only a fresh consent for B sends the confirmation with B.
    fireEvent.click(consentBox())
    await clickPrepare()
    expect(prepare.mock.calls[2]?.[0]).toMatchObject({
      userConfirmedCrop: true,
      annotation: { anchor: { kind: 'frame', recordId: 'rec-B', picture: 'pic-B', at: NOW } },
    })
  })

  it('aborts an in-flight Prepare and ignores its late answer when the selection source changes', async () => {
    const pending = deferred<AnnotationPrepareAnswer>()
    let signal: AbortSignal | undefined
    const { client } = makeClient({ prepare: (_request, provided) => { signal = provided; return pending.promise } })
    const frameA: AnnotationAnchorInput = { kind: 'frame', recordId: 'rec-A', picture: 'pic-A' }
    const frameB: AnnotationAnchorInput = { kind: 'frame', recordId: 'rec-B' }
    const view = mount(client, { anchorSource: frameA })
    fireEvent.click(consentBox())
    fireEvent.click(prepareButton())
    expect(signal?.aborted).toBe(false)
    expect(region().getAttribute('aria-busy')).toBe('true')

    // Same geometry and route, another frame: the in-flight Prepare for A is aborted and the consent is cleared.
    view.rerender(<AnnotationComposerCard client={client} route={cloudRoute} anchorSource={frameB} workspaceKey="ws-a" />)
    expect(signal?.aborted).toBe(true)
    expect(region().getAttribute('aria-busy')).toBe('false')
    expect(consentBox().checked).toBe(false)

    await act(async () => { pending.resolve(allowedAnswer()) })
    expect(document.querySelector('[data-prepare-result]')).toBeNull()
    expect(document.body.textContent ?? '').not.toContain('Image allowed')
  })

  it('reads the route fail-closed: only a literal local destination stays local and only a literal true accepts pictures', async () => {
    const { client, prepare } = makeClient()
    mount(client, { route: { destination: 'somewhere' as never, modelSupportsVision: 'yes' as never, modelId: '  m-1  ', providerId: '   ' } })

    const routeBlock = document.querySelector('[data-route]') as HTMLElement
    expect(rowValue(routeBlock, 'Destination')).toBe('Elsewhere (cloud)')
    expect(rowValue(routeBlock, 'Accepts pictures')).toBe('No')
    expect(rowValue(routeBlock, 'Model')).toBe('m-1')
    expect(rowValue(routeBlock, 'Provider')).toBe('Not set')

    await clickPrepare()
    const sent = prepare.mock.calls[0]?.[0]
    expect(sent?.destination).toBe('cloud')
    expect(sent?.modelSupportsVision).toBe(false)
    expect(sent?.modelId).toBe('m-1')
    expect(sent && 'providerId' in sent).toBe(false)

    cleanup()
    const bad = makeClient()
    mount(bad.client, { route: { destination: 'cloud', modelSupportsVision: false, modelId: 'bad\u0000id' } })
    expect(rowValue(document.querySelector('[data-route]') as HTMLElement, 'Model')).toBe('Not set')
    await clickPrepare()
    expect(bad.prepare.mock.calls[0]?.[0] && 'modelId' in bad.prepare.mock.calls[0]![0]).toBe(false)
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

  it('binds crop consent to the exact region, picture size and route, and clears it when any of them changes', async () => {
    const { client, prepare } = makeClient()
    const view = mount(client)

    fireEvent.click(consentBox())
    await clickPrepare()
    expect(prepare.mock.calls[0]?.[0].userConfirmedCrop).toBe(true)

    // A different region clears the consent: the next Prepare cannot ride on the earlier approval.
    fireEvent.change(field('Width'), { target: { value: '0.4' } })
    expect(consentBox().checked).toBe(false)
    expect(document.querySelector('[data-consent-bound]')).toBeNull()
    await clickPrepare()
    expect(prepare.mock.calls[1]?.[0].userConfirmedCrop).toBe(false)
    expect(prepare.mock.calls[1]?.[0].annotation.region).toEqual({ x: 0.1, y: 0.1, width: 0.4, height: 0.4 })

    // Re-checking binds it to the new region.
    fireEvent.click(consentBox())
    await clickPrepare()
    expect(prepare.mock.calls[2]?.[0].userConfirmedCrop).toBe(true)

    // Editing only the question keeps the consent: the approved region and route did not change.
    fireEvent.change(field('Question or note (optional)'), { target: { value: 'why?' } })
    expect(consentBox().checked).toBe(true)
    await clickPrepare()
    expect(prepare.mock.calls[3]?.[0].userConfirmedCrop).toBe(true)

    // A different picture size changes the crop the consent was given for: cleared.
    fireEvent.change(field('Picture width (px)'), { target: { value: '1440' } })
    fireEvent.change(field('Picture height (px)'), { target: { value: '900' } })
    expect(consentBox().checked).toBe(false)

    // A different selected route clears the consent and the request carries the new route, unconfirmed until re-checked.
    fireEvent.click(consentBox())
    expect(consentBox().checked).toBe(true)
    const otherRoute: AnnotationRoute = { destination: 'local', modelSupportsVision: true, modelId: 'm-2' }
    view.rerender(<AnnotationComposerCard client={client} route={otherRoute} anchorSource={screenSource} workspaceKey="ws-a" />)
    expect(consentBox().checked).toBe(false)
    expect(screen.getByText('Bound to: x 0.1 · y 0.1 · 0.4 × 0.4 → On this computer (local) · m-2')).toBeTruthy()
    await clickPrepare()
    expect(prepare.mock.calls[4]?.[0]).toMatchObject({ destination: 'local', modelSupportsVision: true, modelId: 'm-2', userConfirmedCrop: false })

    // The approval is for the new route only once it is checked again.
    fireEvent.click(consentBox())
    await clickPrepare()
    expect(prepare.mock.calls[5]?.[0]).toMatchObject({ destination: 'local', modelSupportsVision: true, modelId: 'm-2', userConfirmedCrop: true })
  })

  it('shows the allowed crop decision, the crop geometry and the context numbers — never the prompt, OCR text or image bytes', async () => {
    const { client } = makeClient({ prepare: async () => leakyAnswer() })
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

    // The preview stays a preview: no sent summary, no Send button, no recorded entry, and the pure-computation note.
    expect(within(result).getByText(/Prepare is a pure computation: nothing is sent to a model, stored, or written to the sent log/)).toBeTruthy()
    expect(result.querySelector('[data-sent-summary]')).toBeNull()
    expect(screen.queryByRole('button', { name: /Send/ })).toBeNull()
    expect(document.querySelector('[data-recorded]')).toBeNull()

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
    const { client } = makeClient({ prepare: async () => blockedAnswer(reason) })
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

    // A refused picture carries no crop and nothing is allowed.
    expect(document.querySelector('[data-crop]')).toBeNull()
    expect(document.body.textContent ?? '').not.toContain('Image allowed')
  })

  it('names every reason in the core closed list — a broken or inconsistent answer is unreadable and never echoed', async () => {
    expect([...ANNOTATION_IMAGE_SEND_REASONS].sort()).toEqual([
      'confirmation_required', 'local_only_policy', 'ocr_sufficient', 'offline', 'send_crop', 'vision_unsupported',
    ])

    const allowed = allowedAnswer()
    const blocked = blockedAnswer('offline')
    const malformed: unknown[] = [
      { ...allowed, imageSend: { allowed: true, reason: 'offline' } },
      { ...allowed, imageSend: { allowed: false, reason: 'send_crop' } },
      { ...blocked, imageSend: { allowed: false, reason: 'made_up_reason' } },
      { ...blocked, crop: { cropRect: { x: 0, y: 0, width: 10, height: 10 } } },
      { ...allowed, crop: { cropRect: { x: -1, y: 0, width: 10, height: 10 } } },
      { ...allowed, provenance: 'web' },
      { ...allowed, context: { ...allowed.context, characters: -1 } },
      { ...allowed, context: 'not an object' },
      'not an object',
      null,
    ]

    for (const raw of malformed) {
      const { client } = makeClient({ prepare: async () => raw })
      mount(client)
      await clickPrepare()
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toContain('The prepare answer could not be read, so nothing is shown.')
      expect(document.querySelector('[data-prepare-result]')).toBeNull()
      const text = document.body.textContent ?? ''
      expect(text).not.toContain('made_up_reason')
      expect(text).not.toContain('web')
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
    await screen.findByText('Prepared annotation preview')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(prepare).toHaveBeenCalledTimes(2)
    // A retry never turns into a record: the card still has no Send button and no recorded entry.
    expect(screen.queryByRole('button', { name: /Send/ })).toBeNull()
    expect(document.querySelector('[data-recorded]')).toBeNull()
  })

  it('clears a prepared result when any input changes and aborts an in-flight Prepare, so a result is never stale', async () => {
    const { client } = makeClient()
    mount(client)
    await clickPrepare()
    expect(document.querySelector('[data-prepare-result="ready"]')).not.toBeNull()

    fireEvent.change(field('Width'), { target: { value: '0.4' } })
    expect(document.querySelector('[data-prepare-result]')).toBeNull()

    // Toggling consent is also a change of what would be sent: the shown result is cleared.
    await clickPrepare()
    expect(document.querySelector('[data-prepare-result="ready"]')).not.toBeNull()
    fireEvent.click(consentBox())
    expect(document.querySelector('[data-prepare-result]')).toBeNull()

    // An in-flight Prepare is aborted by an edit and its late answer is ignored.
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
  })

  it('aborts in-flight work and resets the composer when workspaceKey or client changes, and ignores late answers', async () => {
    const oldPending = deferred<AnnotationPrepareAnswer>()
    let oldSignal: AbortSignal | undefined
    const first = makeClient({ prepare: (_request, provided) => { oldSignal = provided; return oldPending.promise } })
    const view = mount(first.client)
    fireEvent.change(field('Question or note (optional)'), { target: { value: 'draft question' } })
    fireEvent.click(consentBox())
    fireEvent.click(prepareButton())
    expect(region().getAttribute('aria-busy')).toBe('true')

    const second = makeClient()
    view.rerender(<AnnotationComposerCard client={second.client} route={cloudRoute} anchorSource={screenSource} workspaceKey="ws-b" />)
    expect(oldSignal?.aborted).toBe(true)
    expect(region().getAttribute('aria-busy')).toBe('false')
    expect((field('Question or note (optional)') as unknown as HTMLTextAreaElement).value).toBe('')
    expect(field('Left (x)').value).toBe('0.1')
    expect(consentBox().checked).toBe(false)

    // The previous workspace answers late: nothing of it is shown.
    await act(async () => { oldPending.resolve(allowedAnswer()) })
    expect(document.querySelector('[data-prepare-result]')).toBeNull()
    expect(second.prepare).not.toHaveBeenCalled()

    // The new source is only read on the next explicit Prepare, and its answer is shown.
    await clickPrepare()
    expect(second.prepare).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-prepare-result="ready"]')).not.toBeNull()
  })

  it('keeps the prepared result on a re-render with the same source and equivalent route, and clears it when the route changes', async () => {
    const { client } = makeClient()
    const view = mount(client)
    await clickPrepare()
    expect(document.querySelector('[data-prepare-result="ready"]')).not.toBeNull()

    // Same client, same workspace, an equivalent route object: the result stays.
    view.rerender(<AnnotationComposerCard client={client} route={{ destination: 'cloud', modelSupportsVision: false }} anchorSource={screenSource} workspaceKey="ws-a" />)
    expect(document.querySelector('[data-prepare-result="ready"]')).not.toBeNull()

    // A different route is different values: the shown result is cleared and it is never shown for the new route.
    view.rerender(<AnnotationComposerCard client={client} route={{ destination: 'cloud', modelSupportsVision: true }} anchorSource={screenSource} workspaceKey="ws-a" />)
    expect(document.querySelector('[data-prepare-result]')).toBeNull()
    expect(consentBox().checked).toBe(false)

    // An in-flight Prepare is aborted by a route change and its late answer is ignored.
    cleanup()
    const pending = deferred<AnnotationPrepareAnswer>()
    let signal: AbortSignal | undefined
    const second = makeClient({ prepare: (_request, provided) => { signal = provided; return pending.promise } })
    const secondView = mount(second.client)
    fireEvent.click(prepareButton())
    expect(signal?.aborted).toBe(false)
    secondView.rerender(<AnnotationComposerCard client={second.client} route={{ destination: 'local', modelSupportsVision: true }} anchorSource={screenSource} workspaceKey="ws-a" />)
    expect(signal?.aborted).toBe(true)
    expect(region().getAttribute('aria-busy')).toBe('false')
    await act(async () => { pending.resolve(allowedAnswer()) })
    expect(document.querySelector('[data-prepare-result]')).toBeNull()
  })
})
