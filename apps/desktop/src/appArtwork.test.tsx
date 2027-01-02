// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { paletteOf, useAppArtwork } from './appArtwork'
import { AppMark } from './components/AppMark'

type Color = readonly [red: number, green: number, blue: number, alpha?: number]
/** One color after the other, each on so many pixels. */
const pixels = (...parts: readonly (readonly [count: number, color: Color])[]) => parts.flatMap(([count, [red, green, blue, alpha = 255]]) => Array.from({ length: count }, () => [red, green, blue, alpha]).flat())
const blue: Color = [20, 90, 220], red: Color = [230, 30, 30], yellow: Color = [250, 200, 20], green: Color = [20, 200, 60]

describe('the colors of an icon', () => {
  it('are up to three, the strongest first', () => {
    expect(paletteOf(pixels([100, red], [300, blue], [40, green], [60, yellow]))).toEqual(['rgb(20 90 220)', 'rgb(230 30 30)', 'rgb(250 200 20)'])
  })
  it('differ from each other, and stand on more than a few pixels that can be seen', () => {
    expect(paletteOf(pixels([300, blue], [200, [20, 90, 190]], [5, red], [400, [...green, 100] as unknown as Color]))).toEqual(['rgb(20 90 220)'])
  })
  it('are none for an icon in black, white and gray, so that the bar of the app keeps a color of its own', () => {
    expect(paletteOf(pixels([500, [120, 120, 120]], [300, [250, 250, 250]], [200, [10, 10, 10]]))).toEqual([])
    expect(paletteOf(pixels([900, [120, 120, 120]], [30, red]))).toEqual(['rgb(230 30 30)'])
  })
})

describe('the icons of the apps', () => {
  const PNG = 'iVBORw0KGgo=', invoke = vi.fn(), asked = () => invoke.mock.calls.map(([command, { bundleId }]) => [command, bundleId])
  function Marks({ ids }: { ids: string[] }) {
    const artwork = useAppArtwork(ids)
    return <>{ids.map(id => <AppMark key={id} app={'App ' + id} bundleId={id} artwork={artwork}/>)}<i>{ids.map(id => artwork(id)?.colors.join()).join(' | ')}</i></>
  }
  const shown = () => [...document.querySelectorAll('[data-app-mark]')].map(mark => mark.tagName === 'IMG' ? mark.getAttribute('src') : mark.textContent)
  const settle = () => act(async () => { await vi.dynamicImportSettled() })
  beforeEach(() => {
    vi.stubEnv('DEV', false); vi.stubGlobal('__TAURI_INTERNALS__', { invoke })
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), getImageData: () => ({ data: pixels([100, blue]) }) } as never)
    invoke.mockReset().mockImplementation(async (_command: string, { bundleId }: { bundleId: string }) => bundleId.endsWith('gone') ? null : PNG)
  })
  afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('come from macOS, once for each app, and an app that is gone keeps its letters', async () => {
    const page = render(<Marks ids={['a.one', 'a.gone']}/>)
    expect(shown()).toEqual(['AA', 'AA'])
    await settle()
    expect(shown()).toEqual(['data:image/png;base64,' + PNG, 'AA'])
    expect(document.querySelector('i')!.textContent).toBe('rgb(20 90 220) | ')
    expect(asked()).toEqual([['app_icon', 'a.one'], ['app_icon', 'a.gone']])
    page.rerender(<Marks ids={['a.two', 'a.one', 'a.gone']}/>); await settle()
    page.unmount(); render(<Marks ids={['a.one', 'a.two']}/>)
    expect(shown()).toEqual(['data:image/png;base64,' + PNG, 'data:image/png;base64,' + PNG])
    expect(asked().slice(2)).toEqual([['app_icon', 'a.two']])
  })
  it('are asked for again after one could not be had', async () => {
    invoke.mockRejectedValueOnce(new Error('Unavailable'))
    render(<Marks ids={['b.one']}/>); await settle()
    expect(shown()).toEqual(['AB'])
    cleanup(); render(<Marks ids={['b.one']}/>); await settle()
    expect(shown()).toEqual(['data:image/png;base64,' + PNG])
  })
  it.each([['in a browser', () => vi.unstubAllGlobals()], ['on another system', () => vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64')]])('are letters %s, where nobody is asked', async (_, there) => {
    there()
    render(<Marks ids={['c.one']}/>); await settle()
    expect([shown(), asked()]).toEqual([['AC'], []])
  })
})
