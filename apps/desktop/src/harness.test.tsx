// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { composeSystemHarness, createDefaultSystemHarness, PROVENANCE_BOUNDARY } from '../../../packages/core/src/harness/systemHarness'
import type { SystemHarnessState } from '../../../packages/core/src/types'
import { api } from './api'
import { SystemHarnessSection } from './components/SystemHarnessSection'
import { initializeI18n } from './i18n'

let stored: SystemHarnessState
let calls: { path: string; method: string; body: any }[]
let failSave: boolean
beforeEach(() => {
  stored = createDefaultSystemHarness('2026-12-28T00:00:00.000Z')
  calls = []; failSave = false
  act(() => initializeI18n().setPreference('en'))
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url, 'http://localhost').pathname
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ path, method: init.method!, body })
    if (path === '/api/harness' && init.method === 'GET') return new Response(JSON.stringify(stored))
    if (path === '/api/harness/preview') return new Response(JSON.stringify(composeSystemHarness({ state: { ...stored, ...body }, ...body })))
    if (failSave) return new Response(JSON.stringify({ error: 'Controlled save failure' }), { status: 503 })
    if (path !== '/api/harness' && path !== '/api/harness/rollback') throw new Error('Unexpected request')
    const source = path.endsWith('rollback') ? stored.versions.find(item => item.version === body.version)! : body
    const version = { version: stored.currentVersion + 1, globalContent: source.globalContent, overlays: source.overlays,
      note: body.note ?? `Rolled back to v${body.version}`, createdAt: `2026-12-28T00:00:0${stored.currentVersion}.000Z`,
      ...(path.endsWith('rollback') && { restoredFromVersion: body.version }) }
    stored = { currentVersion: version.version, globalContent: version.globalContent, overlays: structuredClone(version.overlays), updatedAt: version.createdAt, versions: [version, ...stored.versions] }
    return new Response(JSON.stringify(stored))
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const prompt = () => screen.getByLabelText('Assembled prompt').textContent!
const editor = () => screen.getByLabelText('Global System Harness') as HTMLTextAreaElement
const save = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Save version' }))
  await waitFor(() => expect(screen.getByText('Harness saved')).toBeTruthy())
}

describe('System Harness editor', () => {
  it('renders bootstrap immediately, previews drafts locally and saves a version through the API', async () => {
    render(<SystemHarnessSection initial={stored}/>)
    expect(editor().value).toBe(stored.globalContent)
    expect(calls).toHaveLength(0)
    change('Global System Harness', 'Keep answers grounded in verified evidence.')
    change('Version note (optional)', 'Personal charter')
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    expect(prompt()).toContain('Keep answers grounded in verified evidence.')
    expect(prompt()).toContain(PROVENANCE_BOUNDARY)
    expect(calls).toHaveLength(0)
    await save()
    expect(stored.currentVersion).toBe(2)
    expect(stored.versions[0].note).toBe('Personal charter')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ path: '/api/harness', method: 'PUT', body: { globalContent: 'Keep answers grounded in verified evidence.', note: 'Personal charter' } })
    expect(screen.getAllByText('v2').length).toBeGreaterThan(0)
  })

  it('edits, toggles and previews model and agent layers independently before saving', async () => {
    render(<SystemHarnessSection initial={stored}/>)
    change('Overlay instructions', 'Claude-specific guidance')
    expect(prompt()).toContain('Claude-specific guidance')
    change('Overlay target', 'codex'); change('Overlay instructions', 'Codex-specific guidance')
    expect(prompt()).not.toContain('Codex-specific guidance')
    change('Preview model', 'codex')
    expect(prompt()).toContain('Codex-specific guidance'); expect(prompt()).not.toContain('Claude-specific guidance')
    fireEvent.click(screen.getByRole('switch', { name: 'Enable overlay' }))
    expect(prompt()).not.toContain('Codex-specific guidance')
    fireEvent.click(screen.getByRole('switch', { name: 'Enable overlay' }))
    change('Overlay scope', 'agent'); change('Overlay target', 'coding'); change('Overlay instructions', 'Coding role guidance')
    expect(prompt()).not.toContain('Coding role guidance')
    change('Preview agent', 'coding')
    expect(prompt()).toContain('Coding role guidance')
    expect(within(screen.getByLabelText('Active prompt layers')).getByText('Agent Overlay')).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Enable overlay' }))
    expect(prompt()).not.toContain('Coding role guidance')
    fireEvent.click(screen.getByRole('switch', { name: 'Enable overlay' }))
    await save()
    expect(stored.overlays.find(o => o.target === 'codex')).toMatchObject({ content: 'Codex-specific guidance', enabled: true })
    expect(stored.overlays.find(o => o.scope === 'agent' && o.target === 'coding')).toMatchObject({ content: 'Coding role guidance', enabled: true })
  })

  it('adds custom agent targets and supports all model preview targets', async () => {
    render(<SystemHarnessSection initial={stored}/>)
    change('Overlay scope', 'agent'); change('Custom agent target', 'review')
    fireEvent.click(screen.getByRole('button', { name: 'Add agent overlay' }))
    change('Overlay instructions', 'Review with care'); change('Preview agent', 'review')
    expect(prompt()).toContain('Agent Overlay (review)')
    expect(prompt()).toContain('Review with care')
    for (const value of ['claude', 'codex', 'grok', 'agy', 'cursor-agent', 'ollama', 'solum-local']) {
      change('Preview model', value); expect(prompt()).toContain(PROVENANCE_BOUNDARY)
    }
    expect(screen.getByText('Solum Local records the harness version and returns reference data. It does not interpret custom instructions.')).toBeTruthy()
    await save()
    expect(stored.overlays.find(o => o.target === 'review')).toMatchObject({ scope: 'agent', enabled: true, content: 'Review with care' })
  })

  it('restores an earlier version in one click, replaces drafts and refreshes the preview', async () => {
    const original = stored.globalContent
    render(<SystemHarnessSection initial={stored}/>)
    change('Global System Harness', 'New saved charter'); await save()
    change('Global System Harness', 'Unsaved scratch')
    fireEvent.click(screen.getByText('Version history'))
    fireEvent.click(screen.getByRole('button', { name: 'Restore v1' }))
    await waitFor(() => expect(editor().value).toBe(original))
    expect(prompt()).toContain(original.split('\n')[0])
    expect(prompt()).not.toContain('Unsaved scratch')
    expect(stored.currentVersion).toBe(3); expect(stored.versions).toHaveLength(3)
    expect(screen.getByText('Restored from v1')).toBeTruthy()
    expect(calls.at(-1)).toMatchObject({ path: '/api/harness/rollback', method: 'POST', body: { version: 1 } })
  })

  it('preserves the draft on save failure and permits a retry', async () => {
    render(<SystemHarnessSection initial={stored}/>)
    change('Global System Harness', 'Recoverable draft'); failSave = true
    fireEvent.click(screen.getByRole('button', { name: 'Save version' }))
    await screen.findByRole('alert')
    expect(editor().value).toBe('Recoverable draft'); expect(stored.currentVersion).toBe(1)
    expect(screen.getByText('Unsaved changes')).toBeTruthy()
    failSave = false; await save()
    expect(stored.globalContent).toBe('Recoverable draft')
  })

  it('loads current data for older bootstraps and uses the typed preview endpoint', async () => {
    render(<SystemHarnessSection/>)
    await screen.findByLabelText('Global System Harness')
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/api/harness' })
    const preview = await api.previewHarness({ providerId: 'codex', globalContent: 'Unsaved API preview' })
    expect(preview.finalPrompt).toContain('Unsaved API preview')
    expect(stored.currentVersion).toBe(1)
  })

  it('renders the editor, preview, custom agents and restore controls fully in Korean', async () => {
    act(() => initializeI18n().setPreference('ko'))
    render(<SystemHarnessSection initial={stored}/>)
    expect(screen.getByRole('heading', { name: '시스템 하네스' })).toBeTruthy()
    change('전역 시스템 하네스', '검증한 사실을 간결하게 전달합니다.')
    change('버전 메모 (선택)', '한국어 지침')
    expect(screen.getByLabelText('조합된 프롬프트').textContent).toContain('검증한 사실을 간결하게 전달합니다.')
    expect(screen.getByText('최종 프롬프트 미리보기')).toBeTruthy()
    expect(screen.getByText('출처 경계')).toBeTruthy()
    change('추가 지침 범위', 'agent')
    expect(screen.getByLabelText('사용자 지정 에이전트 대상')).toBeTruthy()
    expect(screen.getByRole('switch', { name: '추가 지침 활성화' })).toBeTruthy()
    expect(within(screen.getByLabelText('추가 지침 대상')).getByRole('option', { name: '리서치' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '버전 저장' }))
    await screen.findByText('하네스 저장됨')
    fireEvent.click(screen.getByText('버전 기록'))
    const restore = screen.getByRole('button', { name: 'v1 복원' })
    expect(restore.textContent).toBe('복원'); fireEvent.click(restore)
    await screen.findByText('v1에서 복원됨')
    expect(screen.getByText('최초 시스템 하네스')).toBeTruthy()
  })
})
