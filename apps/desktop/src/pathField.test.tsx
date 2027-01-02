// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computerAbilities } from '../../../packages/core/src/onboarding/computer'
import { ConnectFolder, PathField } from './components/PathField'
import { ComputerHere } from './computer'
import { initializeI18n } from './i18n'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const packaged = () => { vi.stubEnv('DEV', false); vi.stubGlobal('__TAURI_INTERNALS__', {}) }
function Field({ files, disabled }: { files?: boolean; disabled?: boolean }) {
  const [value, change] = useState('/Users/me/Old')
  return <PathField label="Folder for the copy" hint="On another disk." value={value} change={change} files={files} disabled={disabled}/>
}
const show = (platform = 'darwin', props: Parameters<typeof Field>[0] = {}) => render(<ComputerHere value={computerAbilities(platform)}><Field {...props}/></ComputerHere>)
const field = () => screen.getByRole('textbox', { name: 'Folder for the copy' }) as HTMLInputElement
const chooser = () => screen.queryByRole('button', { name: 'Choose Folder for the copy' }) as HTMLButtonElement | null
const choose = () => act(async () => { fireEvent.click(chooser()!) })

beforeEach(() => { invoke.mockReset(); act(() => initializeI18n().setPreference('en')) })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

it('takes the folder that is picked in the window of the system, and keeps what is there when that is closed', async () => {
  packaged(); show()
  expect(field().getAttribute('aria-describedby')).toBe(screen.getByText('On another disk.').id)
  invoke.mockResolvedValueOnce(null); await choose()
  expect(invoke).toHaveBeenLastCalledWith('choose_path', { start: '/Users/me/Old', files: false })
  expect(field().value).toBe('/Users/me/Old')
  invoke.mockResolvedValueOnce('/Users/me/백업'); await choose()
  expect(field().value).toBe('/Users/me/백업')
  invoke.mockRejectedValueOnce('Desktop action is unavailable from this window.'); await choose()
  expect(screen.getByRole('alert').textContent).toBe('Desktop action could not be completed.')
  expect([field().value, chooser()!.disabled]).toEqual(['/Users/me/백업', false])
})

it('asks the system only where it has such a window, and never while the field is off', () => {
  const offered = (platform: string, files?: boolean) => { show(platform, { files }); const found = !!chooser(), words = field().placeholder; cleanup(); return [found, words] }
  const TYPE = 'Whole path of the folder', PICK = 'No folder yet'
  expect(offered('darwin')).toEqual([false, TYPE])
  packaged()
  expect(['darwin', 'linux', 'win32'].map(platform => offered(platform))).toEqual([[true, PICK], [true, PICK], [false, TYPE]])
  expect(['darwin', 'linux'].map(platform => offered(platform, true))).toEqual([[true, PICK], [false, TYPE]])
  show('darwin', { disabled: true }); expect(chooser()!.disabled).toBe(true)
})

it('connects a folder without the spaces around it, and not before there is one', () => {
  const connect = vi.fn(); render(<ConnectFolder name="LLM Wiki" busy={false} connect={connect}/>)
  const go = screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement
  expect(go.disabled).toBe(true)
  fireEvent.change(screen.getByRole('textbox', { name: 'Existing folder of LLM Wiki' }), { target: { value: ' /Users/me/Wiki ' } })
  fireEvent.click(go); expect(connect.mock.calls).toEqual([['/Users/me/Wiki']])
})
