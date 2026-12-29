// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, apiOf, showWorkspace } from './api'
import { packagedDaemonUnavailable } from './daemonConnection'
import { DesktopRoot } from './DesktopRoot'
import { initializeI18n } from './i18n'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'

vi.mock('./App',()=>({default:()=> <h1>Development workspace</h1>}))
vi.mock('./components/NativeQuickCaptureWindow',()=>({NativeQuickCaptureWindow:()=> <h1>Development capture</h1>}))

beforeEach(()=>{
  window.history.replaceState({},'','/')
  localStorage.clear()
  initializeI18n().syncFromSettings({...DEFAULT_SOLUM_SETTINGS.general,language:'en'})
})
afterEach(()=>{
  cleanup()
  showWorkspace(undefined)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('packaged connection fails closed',()=>{
  it.each(['/', '/?quickCapture=window'])('does not mount either workspace window in an unbound release (%s)',(url)=>{
    vi.stubEnv('DEV',false)
    vi.stubGlobal('__TAURI_INTERNALS__',{})
    const fetch=vi.fn()
    vi.stubGlobal('fetch',fetch)
    window.history.replaceState({},'',url)
    expect(packagedDaemonUnavailable()).toBe(true)
    render(<DesktopRoot/>)
    expect(screen.getByRole('heading',{name:'Packaged workspace connection unavailable'})).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('did not start it or connect')
    expect(screen.queryByText('Development workspace')).toBeNull()
    expect(screen.queryByText('Development capture')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })
  it('refuses bootstrap, mutation and audio before any fetch even if called directly',async()=>{
    vi.stubEnv('DEV',false)
    vi.stubGlobal('__TAURI_INTERNALS__',{})
    const fetch=vi.fn()
    vi.stubGlobal('fetch',fetch)
    showWorkspace('fixture-workspace')
    const bound=apiOf('fixture-workspace')
    await expect(api.bootstrap()).rejects.toThrow('Packaged workspace connection unavailable')
    await expect(bound.updateSettings({general:{language:'ko'}})).rejects.toThrow('Packaged workspace connection unavailable')
    await expect(bound.audio('inert-attachment')).rejects.toThrow('Packaged workspace connection unavailable')
    expect(fetch).not.toHaveBeenCalled()
  })
  it.each([true,false])('keeps development/native or explicit browser workflow same-origin (native=%s)',async(native)=>{
    vi.stubEnv('DEV',native)
    if(native) vi.stubGlobal('__TAURI_INTERNALS__',{})
    const fetch=vi.fn().mockResolvedValue(new Response('{}'))
    vi.stubGlobal('fetch',fetch)
    expect(packagedDaemonUnavailable()).toBe(false)
    render(<DesktopRoot/>)
    expect(screen.getByRole('heading',{name:'Development workspace'})).toBeTruthy()
    await api.bootstrap()
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/bootstrap')
  })
})
