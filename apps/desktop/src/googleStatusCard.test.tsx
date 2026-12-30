// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GoogleStatusCard, isMaskedAccountLabel, maskedAccountLabel, type GoogleConnectorState, type GoogleServiceStatus, type GoogleStatusView,
} from './components/GoogleStatusCard'
import { initializeI18n } from './i18n'

/** The ten services this build reads, in catalog order (the daemon's Google services minus Chat). */
const BUILT = ['gmail', 'calendar', 'drive', 'docs', 'sheets', 'slides', 'tasks', 'contacts', 'meet', 'forms'] as const

/** All eleven catalog services with nothing granted yet: ten built for read plus Google Chat, which is not built. */
const services = (): GoogleServiceStatus[] => [
  { id: 'gmail', available: ['read'], state: 'discovered', scopesCount: 0, grantedRead: false },
  { id: 'calendar', available: ['read'], state: 'discovered', scopesCount: 0, grantedRead: false },
  { id: 'drive', available: ['read'], state: 'discovered', scopesCount: 0, grantedRead: false, hasAdvancedDriveReadonly: false },
  { id: 'docs', available: ['read'], state: 'discovered', scopesCount: 0, grantedRead: false },
  { id: 'sheets', available: ['read'], state: 'discovered', scopesCount: 0, grantedRead: false },
  { id: 'slides', available: ['read'], state: 'discovered', scopesCount: 0, grantedRead: false },
  { id: 'tasks', available: ['read'], state: 'discovered', scopesCount: 0, grantedRead: false },
  { id: 'contacts', available: ['read'], state: 'discovered', scopesCount: 0, grantedRead: false },
  { id: 'chat', available: [], state: 'discovered', scopesCount: 0, grantedRead: false },
  { id: 'meet', available: ['read'], state: 'discovered', scopesCount: 0, grantedRead: false },
  { id: 'forms', available: ['read'], state: 'discovered', scopesCount: 0, grantedRead: false },
]

const disconnected = (): GoogleStatusView => ({
  connected: false,
  accountLabel: null,
  services: services(),
  picker: { configured: false, pickedCount: 0 },
})

/** Signed in, three services granted read, Docs needing a new sign-in, Sheets signed in without read, Chat unsupported. */
const partial = (): GoogleStatusView => ({
  connected: true,
  accountLabel: 'h***@example.com',
  services: services().map(service => {
    if (service.id === 'gmail' || service.id === 'calendar') return { ...service, state: 'connected' as GoogleConnectorState, scopesCount: 1, grantedRead: true }
    if (service.id === 'drive') return { ...service, state: 'connected' as GoogleConnectorState, scopesCount: 1, grantedRead: true, hasAdvancedDriveReadonly: false }
    if (service.id === 'docs') return { ...service, state: 'needs_reauth' as GoogleConnectorState, scopesCount: 1, grantedRead: false }
    if (service.id === 'sheets') return { ...service, state: 'authenticated' as GoogleConnectorState, scopesCount: 1, grantedRead: false }
    return service
  }),
  picker: { configured: true, pickedCount: 2 },
})

/** Signed in, all ten built services read-allowed, advanced drive.readonly granted, Picker configured with five files. */
const full = (): GoogleStatusView => ({
  connected: true,
  accountLabel: 'o***@example.com',
  services: services().map(service => service.id === 'chat'
    ? service
    : service.id === 'drive'
      ? { ...service, state: 'connected' as GoogleConnectorState, scopesCount: 2, grantedRead: true, hasAdvancedDriveReadonly: true }
      : { ...service, state: 'connected' as GoogleConnectorState, scopesCount: 1, grantedRead: true }),
  picker: { configured: true, pickedCount: 5 },
})

const serviceItem = (card: HTMLElement, id: string) => {
  const item = card.querySelector(`li[data-service="${id}"]`)
  if (!item) throw new Error(`no chip for ${id}`)
  return item as HTMLElement
}
const serviceItems = (card: HTMLElement) => Array.from(card.querySelectorAll('li')) as HTMLElement[]
const region = () => screen.getByRole('region', { name: 'Google Workspace' })
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

beforeEach(() => {
  localStorage.clear()
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('GoogleStatusCard', () => {
  it('is a labelled region that shows loading while the first read is in flight, and aborts it on unmount', async () => {
    let signal: AbortSignal | undefined
    const never = new Promise<GoogleStatusView>(() => {})
    const loadStatus = vi.fn((provided?: AbortSignal) => { signal = provided; return never })
    const view = render(<GoogleStatusCard loadStatus={loadStatus} />)
    const card = region()
    expect(card.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('heading', { name: 'Google Workspace' })).toBeTruthy()
    expect((await screen.findByRole('status')).textContent).toBe('Loading…')
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true)
    expect(loadStatus).toHaveBeenCalledTimes(1)
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal?.aborted).toBe(false)
    view.unmount()
    expect(signal?.aborted).toBe(true)
  })

  it('shows a disconnected account with every built service read not granted, Chat not supported and an empty Picker', async () => {
    render(<GoogleStatusCard loadStatus={vi.fn(async () => disconnected())} />)
    await screen.findByText('Not connected')
    const card = region()
    expect(card.getAttribute('aria-busy')).toBe('false')
    expect(within(card).getByText('No account connected')).toBeTruthy()
    expect(within(card).getByText('0 of 10 allow read')).toBeTruthy()
    expect(serviceItems(card)).toHaveLength(11)
    for (const id of BUILT) {
      const item = serviceItem(card, id)
      expect(item.getAttribute('data-granted-read')).toBe('false')
      expect(item.textContent).toContain('Read not granted')
      expect(item.textContent).not.toContain('Read allowed')
    }
    expect(serviceItem(card, 'chat').textContent).toBe('Google Chat: Not supported')
    expect(serviceItem(card, 'chat').getAttribute('data-granted-read')).toBe('false')
    expect(serviceItem(card, 'gmail').textContent).toBe('Gmail: Read not granted')
    expect(serviceItem(card, 'calendar').textContent).toBe('Google Calendar: Read not granted')
    expect(within(card).getByText('drive.readonly not granted')).toBeTruthy()
    expect(within(card).getByText('Not configured')).toBeTruthy()
    expect(within(card).getByText('Picked files: 0')).toBeTruthy()
  })

  it('shows a partly granted account with granted, needs-attention, not-granted and unsupported chips apart', async () => {
    render(<GoogleStatusCard loadStatus={vi.fn(async () => partial())} />)
    await screen.findByText('Connected')
    const card = region()
    expect(within(card).getByText('h***@example.com')).toBeTruthy()
    expect(within(card).getByText('3 of 10 allow read')).toBeTruthy()
    expect(serviceItem(card, 'gmail').textContent).toBe('Gmail: Read allowed')
    expect(serviceItem(card, 'calendar').textContent).toBe('Google Calendar: Read allowed')
    expect(serviceItem(card, 'drive').textContent).toBe('Google Drive: Read allowed')
    expect(serviceItem(card, 'gmail').getAttribute('data-granted-read')).toBe('true')
    expect(serviceItem(card, 'gmail').querySelector('.status-success')).toBeTruthy()
    expect(serviceItem(card, 'docs').textContent).toBe('Google Docs: Needs attention')
    expect(serviceItem(card, 'docs').getAttribute('data-granted-read')).toBe('false')
    expect(serviceItem(card, 'docs').querySelector('.status-warning')).toBeTruthy()
    expect(serviceItem(card, 'sheets').textContent).toBe('Google Sheets: Read not granted')
    expect(serviceItem(card, 'slides').textContent).toBe('Google Slides: Read not granted')
    expect(serviceItem(card, 'chat').textContent).toBe('Google Chat: Not supported')
    expect(within(card).getByText('drive.readonly not granted')).toBeTruthy()
    expect(within(card).getByText('Configured')).toBeTruthy()
    expect(within(card).getByText('Picked files: 2')).toBeTruthy()
  })

  it('shows attention first when the daemon still counts the granted scope in an error state', async () => {
    const status: GoogleStatusView = {
      connected: true,
      accountLabel: 'e***@example.com',
      services: services().map(service => {
        if (service.id === 'gmail') return { ...service, state: 'error', scopesCount: 1, grantedRead: true }
        if (service.id === 'calendar') return { ...service, state: 'needs_reauth', scopesCount: 1, grantedRead: false }
        return service
      }),
      picker: { configured: false, pickedCount: 0 },
    }
    render(<GoogleStatusCard loadStatus={vi.fn(async () => status)} />)
    await screen.findByText('Connected')
    const card = region()
    const gmail = serviceItem(card, 'gmail')
    expect(gmail.textContent).toBe('Gmail: Needs attention (read granted)')
    expect(gmail.querySelector('.status-warning')).toBeTruthy()
    expect(gmail.querySelector('.status-success')).toBeNull()
    expect(gmail.getAttribute('data-granted-read')).toBe('true')
    expect(serviceItem(card, 'calendar').textContent).toBe('Google Calendar: Needs attention')
    // The granted scope in `error` is not counted as usable read access.
    expect(within(card).getByText('0 of 10 allow read')).toBeTruthy()
  })

  it('shows all ten built services read-allowed, the advanced drive.readonly badge and the full Picker summary', async () => {
    render(<GoogleStatusCard loadStatus={vi.fn(async () => full())} />)
    await screen.findByText('Connected')
    const card = region()
    expect(within(card).getByText('o***@example.com')).toBeTruthy()
    expect(within(card).getByText('10 of 10 allow read')).toBeTruthy()
    expect(serviceItems(card)).toHaveLength(11)
    for (const id of BUILT) {
      const item = serviceItem(card, id)
      expect(item.getAttribute('data-granted-read')).toBe('true')
      expect(item.textContent).toContain('Read allowed')
      expect(item.querySelector('.status-success')).toBeTruthy()
    }
    expect(serviceItem(card, 'chat').textContent).toBe('Google Chat: Not supported')
    expect(serviceItem(card, 'chat').getAttribute('data-granted-read')).toBe('false')
    expect(within(card).getByText('drive.readonly granted')).toBeTruthy()
    expect(within(card).queryByText('drive.readonly not granted')).toBeNull()
    expect(within(card).getByText('Configured')).toBeTruthy()
    expect(within(card).getByText('Picked files: 5')).toBeTruthy()
    expect(within(card).getByText('Solum only reads these services. Nothing here sends, drafts or changes anything at Google.')).toBeTruthy()
  })

  it('shows only a generic message when the first read fails and retries on Try again', async () => {
    const loadStatus = vi.fn()
      .mockRejectedValueOnce(new Error('token ya29.SECRET-TOKEN refused for owner@example.com'))
      .mockResolvedValueOnce(full())
    render(<GoogleStatusCard loadStatus={loadStatus} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Google Workspace connections could not be loaded.')
    expect(alert.textContent).not.toContain('SECRET')
    expect(document.body.textContent).not.toContain('ya29.SECRET-TOKEN')
    expect(document.body.textContent).not.toContain('owner@example.com')
    expect(screen.queryByText('Connected')).toBeNull()
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await screen.findByText('Connected')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(loadStatus).toHaveBeenCalledTimes(2)
    expect(within(region()).getByText('10 of 10 allow read')).toBeTruthy()
    expect(within(region()).getByText('o***@example.com')).toBeTruthy()
  })

  it('keeps the last loaded status when a refresh fails, and retries without losing it', async () => {
    const loadStatus = vi.fn()
      .mockResolvedValueOnce(full())
      .mockRejectedValueOnce(new Error('network down apiKey AIzaSECRET'))
      .mockResolvedValueOnce(partial())
    render(<GoogleStatusCard loadStatus={loadStatus} />)
    await screen.findByText('10 of 10 allow read')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Google Workspace connections could not be refreshed. The last loaded status is shown.')
    expect(document.body.textContent).not.toContain('AIzaSECRET')
    expect(screen.getByText('10 of 10 allow read')).toBeTruthy()
    expect(screen.getByText('o***@example.com')).toBeTruthy()
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await screen.findByText('3 of 10 allow read')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(loadStatus).toHaveBeenCalledTimes(3)
    expect(screen.getByText('h***@example.com')).toBeTruthy()
    expect(screen.queryByText('o***@example.com')).toBeNull()
  })

  it('never renders tokens, API keys, a full email, the Picker appId or picked file names from a wider answer', async () => {
    const payload = {
      connected: true,
      accountLabel: 'owner@example.com',
      services: full().services.map(service => ({
        ...service, email: 'owner@example.com', accessToken: 'ya29.SECRET-TOKEN', refreshToken: '1//SECRET-REFRESH',
        scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      })),
      picker: {
        configured: true, pickedCount: 4, appId: '987654321098', apiKey: 'AIzaSECRET-PICKER-KEY',
        files: [{ id: 'file-id-123', name: 'Tax Return 2025.pdf' }],
      },
      accessToken: 'ya29.SECRET-TOKEN',
      refreshToken: '1//SECRET-REFRESH',
      clientSecret: 'GOCSPX-SECRET',
      apiKey: 'AIzaSECRET-PICKER-KEY',
    } as unknown as GoogleStatusView
    render(<GoogleStatusCard loadStatus={vi.fn(async () => payload)} />)
    await screen.findByText('Connected')
    const text = document.body.textContent ?? ''
    for (const secret of [
      'owner@example.com', 'SECRET-TOKEN', 'SECRET-REFRESH', 'GOCSPX-SECRET', 'AIzaSECRET-PICKER-KEY', '987654321098',
      'Tax Return 2025.pdf', 'file-id-123', 'ya29.', '1//', 'appId', 'apiKey', 'accessToken',
    ]) expect(text).not.toContain(secret)
    expect(text).toContain('o***@example.com')
    expect(text).toContain('Picked files: 4')
    expect(text).toContain('10 of 10 allow read')
  })

  it('keeps only exact masked label shapes and re-masks anything else', () => {
    expect(maskedAccountLabel('owner@example.com')).toBe('o***@example.com')
    expect(maskedAccountLabel('o***@example.com')).toBe('o***@example.com')
    expect(maskedAccountLabel('u***r')).toBe('u***r')
    expect(maskedAccountLabel('***')).toBe('***')
    // A string that merely contains `***` is not accepted as a mask: it is masked again.
    expect(isMaskedAccountLabel('owner***@example.com')).toBe(false)
    expect(maskedAccountLabel('owner***@example.com')).toBe('o***@example.com')
    expect(maskedAccountLabel('ab***cd@example.com')).toBe('a***@example.com')
    expect(isMaskedAccountLabel('not-a-mask***value')).toBe(false)
    expect(maskedAccountLabel('not-a-mask***value')).toBe('n***e')
    expect(maskedAccountLabel('  ')).toBeUndefined()
    expect(maskedAccountLabel(null)).toBeUndefined()
    expect(maskedAccountLabel(42)).toBeUndefined()
  })

  it('shows a sparse answer with no services and no label without crashing', async () => {
    const payload = { connected: true, accountLabel: null, services: [], picker: { configured: false, pickedCount: 0 } } as unknown as GoogleStatusView
    render(<GoogleStatusCard loadStatus={vi.fn(async () => payload)} />)
    await screen.findByText('No Google services were reported.')
    const card = region()
    expect(within(card).getByText('Connected')).toBeTruthy()
    expect(within(card).getByText('Masked label unavailable')).toBeTruthy()
    expect(within(card).getByText('0 of 0 allow read')).toBeTruthy()
    expect(within(card).getByText('Not configured')).toBeTruthy()
    expect(within(card).getByText('Picked files: 0')).toBeTruthy()
    expect(within(card).queryByText(/drive\.readonly/)).toBeNull()
    expect(serviceItems(card)).toHaveLength(0)
  })

  it('treats missing or invalid connected and picker fields as unknown, not as disconnected, not configured or zero', async () => {
    const payload = { connected: 'yes', services: [], picker: { configured: 'yes', pickedCount: -3 } } as unknown as GoogleStatusView
    render(<GoogleStatusCard loadStatus={vi.fn(async () => payload)} />)
    await screen.findByText('No Google services were reported.')
    const card = region()
    expect(within(card).queryByText('Not connected')).toBeNull()
    expect(within(card).queryByText('Not configured')).toBeNull()
    expect(within(card).queryByText('Picked files: 0')).toBeNull()
    expect(within(card).getByText('Picked files: Unknown')).toBeTruthy()
    expect(within(card).getAllByText('Unknown').length).toBeGreaterThanOrEqual(3)
  })

  it('validates services one by one: malformed entries and unknown ids become unknown chips, never echoed', async () => {
    const payload = {
      connected: true,
      accountLabel: 'o***@example.com',
      services: [
        null,
        'gmail',
        { id: 'evil-service-id', available: ['read'], state: 'connected', scopesCount: 1, grantedRead: true },
        { id: 'gmail', available: 'read', state: 'connected', scopesCount: 1, grantedRead: true },
        { id: 'chat', available: [], state: 'discovered', scopesCount: 0, grantedRead: false },
      ],
      picker: { configured: true, pickedCount: 1 },
    } as unknown as GoogleStatusView
    render(<GoogleStatusCard loadStatus={vi.fn(async () => payload)} />)
    await screen.findByText('Connected')
    const card = region()
    const items = serviceItems(card)
    expect(items).toHaveLength(5)
    expect(items[0].textContent).toBe('Unrecognized service')
    expect(items[1].textContent).toBe('Unrecognized service')
    expect(items[2].textContent).toBe('Unrecognized service')
    expect(items[3].textContent).toBe('Gmail: Status unknown')
    expect(items[4].textContent).toBe('Google Chat: Not supported')
    expect(items[0].getAttribute('data-service')).toBeNull()
    expect(document.body.textContent).not.toContain('evil-service-id')
    // Unknown rows make the read grant count unknown rather than a confident number.
    expect(within(card).getByText('Picked files: 1')).toBeTruthy()
    expect(within(card).getAllByText('Unknown').length).toBeGreaterThanOrEqual(1)
    expect(card.textContent).not.toContain('0 of 0 allow read')
  })

  it('ignores a late answer from the previous workspace and clears its label and grants', async () => {
    const first = deferred<GoogleStatusView>()
    let signalA: AbortSignal | undefined
    const loadA = vi.fn((signal?: AbortSignal) => { signalA = signal; return first.promise })
    const loadB = vi.fn(async () => partial())
    const view = render(<GoogleStatusCard workspaceKey="a" loadStatus={loadA} />)
    expect((await screen.findByRole('status')).textContent).toBe('Loading…')
    view.rerender(<GoogleStatusCard workspaceKey="b" loadStatus={loadB} />)
    await screen.findByText('3 of 10 allow read')
    expect(signalA?.aborted).toBe(true)
    expect(within(region()).getByText('h***@example.com')).toBeTruthy()
    expect(screen.queryByText('o***@example.com')).toBeNull()
    await act(async () => { first.resolve(full()) })
    expect(screen.queryByText('o***@example.com')).toBeNull()
    expect(screen.queryByText('10 of 10 allow read')).toBeNull()
    expect(within(region()).getByText('h***@example.com')).toBeTruthy()
    expect(within(region()).getByText('3 of 10 allow read')).toBeTruthy()
  })

  it('clears the previous workspace status when the new workspace read fails', async () => {
    const loadA = vi.fn(async () => full())
    const loadB = vi.fn().mockRejectedValue(new Error('workspace B failed'))
    const view = render(<GoogleStatusCard workspaceKey="a" loadStatus={loadA} />)
    await screen.findByText('10 of 10 allow read')
    view.rerender(<GoogleStatusCard workspaceKey="b" loadStatus={loadB} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Google Workspace connections could not be loaded.')
    expect(screen.queryByText('10 of 10 allow read')).toBeNull()
    expect(screen.queryByText('o***@example.com')).toBeNull()
    expect(screen.queryByText('Connected')).toBeNull()
  })

  it('does not re-read on a re-render with the same loader and workspace, but a new loader is a new source', async () => {
    let signalA: AbortSignal | undefined
    const loadA = vi.fn((signal?: AbortSignal) => { signalA = signal; return Promise.resolve(full()) })
    const loadB = vi.fn(async () => partial())
    const view = render(<GoogleStatusCard workspaceKey="a" loadStatus={loadA} />)
    await screen.findByText('10 of 10 allow read')
    view.rerender(<GoogleStatusCard workspaceKey="a" loadStatus={loadA} />)
    expect(loadA).toHaveBeenCalledTimes(1)
    expect(loadB).not.toHaveBeenCalled()
    expect(signalA?.aborted).toBe(false)
    view.rerender(<GoogleStatusCard workspaceKey="a" loadStatus={loadB} />)
    await screen.findByText('3 of 10 allow read')
    expect(signalA?.aborted).toBe(true)
    expect(loadA).toHaveBeenCalledTimes(1)
    expect(loadB).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('o***@example.com')).toBeNull()
    expect(screen.getByText('h***@example.com')).toBeTruthy()
  })
})
