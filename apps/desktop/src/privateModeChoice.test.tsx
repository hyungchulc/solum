// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Api, type Bootstrap, type ProjectRules } from './api'
import { AllowCall } from './components/ChatTools'
import { HomeView } from './components/HomeView'
import { ProjectRulesForm } from './components/ProjectRulesForm'
import { TaskReceipt } from './components/TaskReceipt'
import { TimelineConversation } from './components/TimelineConversation'
import { homeTurnFixture, homeConversationFixture, mockHome } from './homeTestFixture'
import { activeFixture, mockHomeNext, nextFixture } from './homeNextFixture'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const models = [{ id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' }] as Bootstrap['models']
const data = { settings: DEFAULT_SOLUM_SETTINGS, workspaceKey: 'key', workspaceDir: '/synthetic', models, homeModels: models, evaluatedDashboards: [], records: [], savedViews: [], memoryStatuses: [] } as unknown as Bootstrap
type Place = 'Home' | 'Timeline' | 'Quick Ask'
const guard = { current: undefined as (() => Promise<boolean>) | undefined }
const view = (place: Place) => place === 'Home' ? <HomeView data={data} refresh={async () => {}} visible picked="" defaultModel="claude" selectModel={() => {}}/>
  : <TimelineConversation workspaceKey="key" onExpandHome={() => {}} nativeOverlay={false} beforeClose={guard} modelChoices={models} modelDefault="claude" quickAsk={place === 'Quick Ask'}/>
const toggle = () => screen.getByRole('button', { name: 'Private mode for this message' }) as HTMLButtonElement
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const field = () => screen.getByRole('textbox', { name: 'Message Solum' }) as HTMLTextAreaElement
const ready = () => waitFor(() => expect(toggle().disabled).toBe(false))
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); initializeI18n().setPreference('en') })

describe.each(['Home', 'Timeline', 'Quick Ask'] as const)('private mode in %s', place => {
  it('is switched on for one message, shows what would go out, and goes with that message alone', async () => {
    const home = mockHome(), look = vi.spyOn(api, 'tryPrivateMode').mockResolvedValue({ text: 'Mail [EMAIL_1] at [PLACE_1]', counts: { email: 1, place: 1 } })
    render(view(place)); await ready()
    expect(toggle().getAttribute('aria-pressed')).toBe('false'); expect(screen.queryByText(/goes out in private mode/)).toBeNull()
    fireEvent.change(field(), { target: { value: 'Mail kim@example.com' } }); fireEvent.click(toggle())
    expect(toggle().getAttribute('aria-pressed')).toBe('true'); expect(screen.getByText(/This message goes out in private mode/)).toBeTruthy()
    fireEvent.click(button('Show what would be sent'))
    expect(await screen.findByText('Mail [EMAIL_1] at [PLACE_1]')).toBeTruthy(); expect(look).toHaveBeenCalledExactlyOnceWith('Mail kim@example.com'); expect(screen.getByText(/addresses 1 · email addresses 1/)).toBeTruthy()
    // Another text is not what was looked at.
    fireEvent.change(field(), { target: { value: 'Mail lee@example.com' } }); expect(screen.queryByText('Mail [EMAIL_1] at [PLACE_1]')).toBeNull()
    const send = button(place === 'Home' ? 'Send message' : 'Ask'); await waitFor(() => expect(send.disabled).toBe(false)); fireEvent.click(send)
    await waitFor(() => expect(home.ask).toHaveBeenCalledOnce()); expect(home.ask.mock.calls[0]![0]).toMatchObject({ message: 'Mail lee@example.com', privateMode: true })
    await waitFor(() => expect(field().value).toBe('')); expect(toggle().getAttribute('aria-pressed')).toBe('false')
    fireEvent.change(field(), { target: { value: 'Next' } }); await waitFor(() => expect(send.disabled).toBe(false)); fireEvent.click(send)
    await waitFor(() => expect(home.ask).toHaveBeenCalledTimes(2)); expect(home.ask.mock.calls[1]![0]).not.toHaveProperty('privateMode')
  })

  it('stays on for the conversation until it is switched off there', async () => {
    const home = mockHome(), set = vi.spyOn(api, 'setHomePrivateMode').mockImplementation(async on => { home.set({ privateMode: on ? 'conversation' : undefined }); return { privateMode: on } })
    render(view(place)); await ready()
    fireEvent.click(toggle()); fireEvent.click(button('Keep it on for this conversation'))
    expect(await screen.findByText(/Private mode is on for this conversation\./)).toBeTruthy(); expect(set).toHaveBeenCalledExactlyOnceWith(true)
    // Nothing here can take it away for one message.
    expect(toggle().disabled).toBe(true); expect(toggle().getAttribute('aria-pressed')).toBe('true')
    await act(async () => { fireEvent.click(button('Switch it off for this conversation')) }); await waitFor(() => expect(toggle().getAttribute('aria-pressed')).toBe('false')); expect(set).toHaveBeenLastCalledWith(false)
  })

  it('cannot be switched off here while the settings have it on', async () => {
    mockHome('key', { privateMode: 'settings', draft: { value: 'Half', onDevice: false, attachmentIds: [], attachments: [], revision: 1 } }); render(view(place))
    await waitFor(() => expect(toggle().title).toBe('Private mode is on in the settings, for everything.')); expect(toggle().disabled).toBe(true); expect(screen.queryByRole('button', { name: /Switch it off/ })).toBeNull()
  })
})

it('says it of a message that waits, and keeps it when that is taken back into the field', async () => {
  const daemon = mockHomeNext({ active: activeFixture('Running'), next: [{ ...nextFixture('Mail Kim'), privateMode: true }] }); render(view('Home'))
  const item = within(await screen.findByRole('group', { name: 'Mail Kim' })); expect(item.getByText(/Private mode/)).toBeTruthy()
  fireEvent.click(item.getByRole('button', { name: 'Take back' })); await waitFor(() => expect(field().value).toBe('Mail Kim')); expect(daemon.takeBack).toHaveBeenCalledOnce()
  expect(toggle().getAttribute('aria-pressed')).toBe('true')
})

it('marks a private message in Home', async () => {
  mockHome('key', { conversation: homeConversationFixture(), turns: [homeTurnFixture('Secret question', { privateMode: true }), homeTurnFixture('Plain question')] }); render(view('Home'))
  expect((await screen.findByText('Secret question', { selector: '.message-user' })).textContent).toBe('Secret questionPrivate mode'); expect(screen.getByText('Plain question', { selector: '.message-user' }).textContent).toBe('Plain question')
})

it('says why a tool that runs without a question asks this time', () => {
  render(<AllowCall call={{ id: 'c', server: { id: 's', name: 'Mail' }, tool: 'find', readOnly: true, input: { q: 'kim@example.com' }, personal: ['email', 'person'] }} model="Claude" busy={false} decide={() => {}}/>)
  expect(screen.getByText(/the tool needs it as it is: email addresses, names\. So Solum asks each time/)).toBeTruthy(); expect(screen.getByText(/kim@example\.com/)).toBeTruthy()
})

it('shows of a private Task the text that goes out, and what the project sets, before the yes', async () => {
  const destination = { model: 'claude', place: { at: 'provider', name: 'Claude' } }, digest = 'a'.repeat(64)
  const state = { run: { id: 'r', recordId: 't', state: 'admitted', plan: { workers: [{ id: 'w', role: 'Review', instruction: 'Synthetic', destination }] } },
    dispatch: { workers: [], waiting: [] }, start: 'not_started', limits: { privateMode: true, programs: ['claude'], projects: ['Garden app'] },
    payloads: [{ runId: 'r', workerId: 'w', destination, digest, system: 'Rules', prompt: 'For kim@example.com', sent: { system: 'Rules and placeholders', prompt: 'For [EMAIL_1]', hidden: { email: 1 } } }] }
  const taskRun = vi.fn().mockResolvedValue(state)
  render(<WorkspaceApi value={{ taskRun } as unknown as Api}><TaskReceipt proposal={{ runId: 'r', recordId: 't', title: 'Work', workers: 1, state: 'admitted', start: 'not_started' }}/></WorkspaceApi>)
  fireEvent.click(await screen.findByRole('button', { name: 'Review exact task payloads' }))
  expect(screen.getByText('For [EMAIL_1]')).toBeTruthy(); expect(screen.queryByText(/kim@example\.com/)).toBeNull(); expect(screen.getByText(/Taken out of this text/).textContent).toContain('email addresses 1')
  expect(screen.getByText(/This Task runs in private mode\. Set in the project Garden app: only Claude may work on it\./)).toBeTruthy()
})

it('sets what a project may use, and never more than one step at a time', async () => {
  const save = vi.spyOn(api, 'setProjectRules').mockImplementation(async (_, rules) => ({ rules })), changed = vi.fn()
  const { rerender } = render(<ProjectRulesForm id="p" rules={{ privateMode: false }} changed={changed}/>); fireEvent.click(screen.getByText('What this project may use'))
  const box = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement, withoutCodex = ['claude', 'agy', 'grok', 'cursor-agent', 'opencode', 'ollama']
  expect([/^Private mode/, /Claude/, /Codex/, /Antigravity CLI/, /Grok CLI/, /Grok Build/, /OpenCode/, /Ollama/].map(name => box(name).checked)).toEqual([false, ...Array(7).fill(true)])
  await act(async () => { fireEvent.click(box(/Codex/)) }); expect(save).toHaveBeenLastCalledWith('p', { privateMode: false, programs: withoutCodex }); expect(changed).toHaveBeenLastCalledWith({ privateMode: false, programs: withoutCodex })
  rerender(<ProjectRulesForm id="p" rules={{ privateMode: true, programs: withoutCodex }} changed={changed}/>)
  await act(async () => { fireEvent.click(box(/Codex/)) }); expect(save).toHaveBeenLastCalledWith('p', { privateMode: true })
  save.mockRejectedValue(new Error('Project not found.')); await act(async () => { fireEvent.click(box(/^Private mode/)) }); expect(screen.getByRole('alert').textContent).toBe('Project not found.')
})

describe('taking over what another project may use', () => {
  const show = (rules: ProjectRules, others = [{ id: 'q', title: 'Shop' }]) => {
    const changed = vi.fn(), at = (rules: ProjectRules) => <ProjectRulesForm id="p" rules={rules} changed={changed} others={others}/>, view = render(at(rules)); fireEvent.click(screen.getByText('What this project may use'))
    return { changed, again: (rules: ProjectRules) => view.rerender(at(rules)) }
  }
  const file = (text: string) => new File([text], 'rules.json', { type: 'application/json' })
  const pick = async (text = '{}') => { await act(async () => { fireEvent.change(screen.getByLabelText('Import what this project may use'), { target: { files: [file(text)] } }) }); await waitFor(() => expect(screen.queryByRole('alert') ?? screen.queryByRole('group', { name: 'What would change' })).toBeTruthy()) }
  const card = () => within(screen.getByRole('group', { name: 'What would change' })), lines = () => card().queryAllByRole('listitem').map(({ textContent }) => textContent)

  it('shows what a file would change, and lets the project do more only with a tick', async () => {
    const save = vi.spyOn(api, 'setProjectRules').mockImplementation(async (_, rules) => ({ rules })); vi.spyOn(api, 'readProjectRules').mockResolvedValue({ name: '<b>Team</b>', rules: { privateMode: false, programs: ['codex'] }, more: true })
    const now = { privateMode: true }, { changed } = show(now), others = ['Claude', 'Antigravity CLI', 'Grok CLI', 'Grok Build', 'OpenCode', 'Ollama'].map(name => name + ': On → Off'); await pick()
    expect(card().getByText(/What “<b>Team<\/b>” may use/)).toBeTruthy(); expect(card().getByText(/They are left out/)).toBeTruthy(); expect(lines()).toEqual(others); expect(save).not.toHaveBeenCalled()
    const tick = card().getByRole('checkbox', { name: 'Let this project do more than now, too: Private mode: On → Off' }) as HTMLInputElement; expect(tick.checked).toBe(false)
    fireEvent.click(tick); expect(lines()).toEqual(['Private mode: On → Off', ...others]); fireEvent.click(tick)
    await act(async () => { fireEvent.click(card().getByRole('button', { name: 'Take over' })) })
    expect(save).toHaveBeenCalledExactlyOnceWith('p', { privateMode: true, programs: ['codex'] }, now); expect(changed).toHaveBeenCalledWith({ privateMode: true, programs: ['codex'] }); expect(screen.queryByRole('group', { name: 'What would change' })).toBeNull(); expect(screen.getByText('Taken over')).toBeTruthy()
  })
  it('copies from another project, says when nothing would change, and looks again when another window was faster', async () => {
    const project = vi.spyOn(api, 'project').mockResolvedValue({ project: { id: 'q', title: 'Shop' }, rules: { privateMode: true } } as unknown as Awaited<ReturnType<typeof api.project>>)
    const save = vi.spyOn(api, 'setProjectRules').mockRejectedValueOnce(Object.assign(new Error('It has changed'), { status: 409 })), { changed, again } = show({ privateMode: false })
    await act(async () => { fireEvent.change(screen.getByLabelText('Copy from another project'), { target: { value: 'q' } }) }); expect(project).toHaveBeenCalledWith('q'); expect(lines()).toEqual(['Private mode: Off → On'])
    project.mockResolvedValue({ rules: { privateMode: true } } as unknown as Awaited<ReturnType<typeof api.project>>); await act(async () => { fireEvent.click(card().getByRole('button', { name: 'Take over' })) })
    expect(save).toHaveBeenCalledOnce(); expect(changed).toHaveBeenCalledWith({ privateMode: true }); expect(screen.getByRole('alert').textContent).toBe('It has changed')
    again({ privateMode: true }); expect(card().getByText('Nothing would change.')).toBeTruthy(); expect((card().getByRole('button', { name: 'Take over' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(card().getByRole('button', { name: 'Cancel' })); expect(screen.queryByRole('group', { name: 'What would change' })).toBeNull()
  })
  it('takes no file of something else, and offers no copy without another project', async () => {
    vi.spyOn(api, 'readProjectRules').mockRejectedValue(Object.assign(new Error('The profile file is not valid JSON.'), { status: 400 })); show({ privateMode: false }, []); expect(screen.queryByLabelText('Copy from another project')).toBeNull()
    await pick('x'); expect(screen.getByRole('alert').textContent).toBe('There are no settings of a project in this file that Solum can use.')
  })
  it('saves the file under a name of its own', async () => {
    vi.spyOn(api, 'projectRulesFile').mockResolvedValue({ content: '{}' }); URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn(); const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    show({ privateMode: true }); await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Export what this project may use' })) })
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toMatch(/^solum-project-settings-\d{4}-\d\d-\d\d\.json$/); expect(screen.getByText(/should be in your downloads now/)).toBeTruthy()
  })
})
