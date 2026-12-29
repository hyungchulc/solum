// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assembleLiveActivity, emptyLiveActivity } from '../../../packages/core/src/activity/liveActivity'
import { LiveActivity, RunningIndicator } from './components/LiveActivity'
import { initializeI18n } from './i18n'

afterEach(() => { cleanup(); initializeI18n().setPreference('en') })

const models = [{ id: 'claude', name: 'Claude' }]

describe('Live activity', () => {
  it('says that no agents are running, and still lists projects in progress', () => {
    render(<LiveActivity models={models} activity={{ ...emptyLiveActivity(), projects: [{ id: 'p1', title: 'Website refresh' }, { id: 'p2', title: 'Quarterly planning' }] }}/>)
    expect(screen.getByRole('heading', { name: 'No agents are currently running.' })).toBeTruthy()
    expect(screen.getByText('Projects in progress')).toBeTruthy()
    expect(screen.getByText('Website refresh')).toBeTruthy()
    expect(screen.getByText('Quarterly planning')).toBeTruthy()
    expect(screen.queryByText('Website refresh copy')).toBeNull()
  })

  it('shows the model, the task and the status, grouped by project', () => {
    const activity = assembleLiveActivity([
      { id: '1', kind: 'chat', agent: 'claude', model: 'claude', task: 'Draft copy for Website refresh', status: 'running', startedAt: '2026-12-29T00:00:00Z' },
      { id: '2', kind: 'inbox', agent: 'Pickle', task: 'Book a table', status: 'waiting', startedAt: '2026-12-29T00:00:01Z' },
    ], [], [{ id: 'p1', title: 'Website refresh' }])
    render(<LiveActivity models={models} activity={activity}/>)
    expect(screen.getByText('Draft copy for Website refresh')).toBeTruthy()
    expect(screen.getByText('Claude · Running')).toBeTruthy()
    expect(screen.getByText('Pickle · Waiting')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Website refresh · Matched by name in the task' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Not in a project' })).toBeTruthy()
  })

  it('says of an incognito chat only that it is one', () => {
    render(<LiveActivity models={models} activity={assembleLiveActivity([{ id: '1', kind: 'chat', agent: 'claude', model: 'claude', task: '', incognito: true, status: 'running', startedAt: '2026-12-29T00:00:00Z' }], [], [{ id: 'p1', title: 'Website refresh' }])}/>)
    expect(screen.getByText('Incognito').parentElement!.textContent).toBe('IncognitoClaude · Running')
  })

  it('puts a compact running count in the shell and opens the activity', () => {
    const open = vi.fn()
    const activity = assembleLiveActivity([
      { id: '1', kind: 'chat', agent: 'claude', model: 'claude', task: 'Hello', status: 'running', startedAt: '2026-12-29T00:00:00Z' },
    ], [], [])
    const { rerender } = render(<RunningIndicator activity={emptyLiveActivity()} open={open}/>)
    expect(screen.queryByRole('button', { name: 'Open live activity' })).toBeNull()
    rerender(<RunningIndicator activity={activity} open={open}/>)
    fireEvent.click(screen.getByRole('button', { name: 'Open live activity' }))
    expect(open).toHaveBeenCalledOnce()
    expect(screen.getByText('1 running')).toBeTruthy()
  })

  it('names running and waiting apart when both are under way', () => {
    const activity = assembleLiveActivity([
      { id: '1', kind: 'chat', agent: 'claude', model: 'claude', task: 'Hello', status: 'running', startedAt: '2026-12-29T00:00:00Z' },
      { id: '2', kind: 'inbox', agent: 'Pickle', task: 'Book a table', status: 'waiting', startedAt: '2026-12-29T00:00:01Z' },
    ], [], [])
    render(<RunningIndicator activity={activity} open={() => {}}/>)
    expect(screen.getByText('1 running, 1 waiting')).toBeTruthy()
    expect(screen.queryByText('2 running')).toBeNull()
  })
})
