// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,within} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {api, apiOf, showWorkspace,type DoctorReport} from './api'
import {DoctorPanel} from './components/DoctorPanel'
import {initializeI18n,translate} from './i18n'
import {DOCTOR_MESSAGES} from '../../../packages/core/src/doctorReport'
const report:DoctorReport={version:1,checks:[{id:'port',status:'pass',message:'This Solum daemon is responding on the loopback port.'},{id:'memory.runtime',status:'fail',message:'The selected memory is unavailable to the running daemon. Reconnect it or choose another backend.'}]}
beforeEach(()=>{localStorage.clear();act(()=>initializeI18n().setPreference('en'))})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals()})
it('only checks on the user click and localizes the entire report live',async()=>{
  const check=vi.spyOn(api,'doctor').mockResolvedValue({report});render(<DoctorPanel/>);expect(check).not.toHaveBeenCalled()
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Check setup'}))});expect(check).toHaveBeenCalledOnce()
  expect(screen.getByRole('status').textContent).toMatch(/Checks passed: 1.*Failures: 1/)
  expect(screen.getByText('Solum cannot reach the chosen memory. Connect it again or choose another one.')).toBeTruthy()
  act(()=>initializeI18n().setPreference('ko'))
  expect(screen.getByRole('status').textContent).toMatch(/통과: 1개.*실패: 1개/)
  expect(screen.getByText('Solum이 선택한 메모리에 연결할 수 없습니다. 다시 연결하거나 다른 메모리를 선택하세요.')).toBeTruthy()
  expect(check).toHaveBeenCalledOnce()
  for(const message of DOCTOR_MESSAGES)expect(translate('ko',message)).not.toBe(message)
})
it('prevents overlapping checks, discards old success on failure and aborts on unmount',async()=>{
  let finish!:(result:{report:DoctorReport})=>void
  const check=vi.spyOn(api,'doctor').mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve})).mockRejectedValueOnce(Error('SECRET_RAW_PATH')).mockImplementation(()=>new Promise(()=>{}))
  const {unmount}=render(<DoctorPanel/>);fireEvent.click(screen.getByRole('button',{name:'Check setup'}));const busy=screen.getByRole('button',{name:'Checking…'});expect(busy).toHaveProperty('disabled',true);fireEvent.click(busy);expect(check).toHaveBeenCalledOnce()
  await act(async()=>finish({report}));expect(screen.getByRole('status')).toBeTruthy()
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Check setup'}))});expect(screen.getByRole('alert').textContent).not.toContain('SECRET_RAW_PATH');expect(screen.queryByRole('status')).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Check setup'}));const signal=check.mock.calls.at(-1)![0]!;unmount();expect(signal.aborted).toBe(true)
})

it('sends the explicit program-start intent header for a manual check',async()=>{
  const send=vi.fn(async()=>new Response(JSON.stringify({report})));vi.stubGlobal('fetch',send)
  try {showWorkspace('key');await apiOf('key').doctor()} finally {vi.unstubAllGlobals()}
  expect(send).toHaveBeenCalledExactlyOnceWith('/api/doctor',expect.objectContaining({method:'GET',headers:{'X-Solum-Workspace':'key','X-Solum-Request':'1'}}))
})
it('names no command that the packaged app does not have',async()=>{
  vi.spyOn(api,'doctor').mockRejectedValue(Error('gone'))
  const failed=async()=>{render(<DoctorPanel/>);fireEvent.click(screen.getByRole('button',{name:'Check setup'}));const text=(await screen.findByRole('alert')).textContent;cleanup();return text}
  expect(await failed()).toContain('solum doctor')
  vi.stubEnv('DEV',false);vi.stubGlobal('__TAURI_INTERNALS__',{})
  expect(await failed()).toBe('The check did not finish. Try it again. If that does not help, quit Solum and open it again.')
})
