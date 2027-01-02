// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemoryPage, MemoryPageList } from './api'
import { MemoryGraph } from './components/MemoryGraph'
import { memoryGraph } from './components/memoryGraphLayout'
import { drawGraph, hitTest, home, project, viewport, visibleLabels, zoomAt } from './components/memoryGraphCanvas'
import { initializeI18n } from './i18n'

type Page = MemoryPageList['pages'][number]
const page = (path: string, layer: Page['layer'], title = path.split('/').at(-1)!.replace(/\.md$/, '')) => ({path, layer, title})
const listing = (pages: Page[], edges: [number, number][] = []): MemoryPageList => ({
  instance: 'test', readOnly: false, listed: true, pages, graph: {edges, truncated: false}, dailyNotes: [], dailyFolder: '05-daily',
})
function largeForest() {
  const pages = [page('01-xltm/index.md', 'xltm', 'Forest')], links: [number, number][] = []
  for (let tree = 0; tree < 24; tree++) {
    const domain = 'Tree ' + tree
    const ltm = pages.push(page('02-ltm/' + domain + '.md', 'ltm')) - 1
    links.push([0, ltm])
    for (let board = 0; board < 32; board++) {
      const branch = domain + '/Branch ' + board
      const mtm = pages.push(page('03-mtm/' + branch + '.md', 'mtm')) - 1
      links.push([ltm, mtm])
      for (let item = 0; item < 14; item++) {
        const stm = pages.push(page('04-stm/' + branch + '/Item ' + item + '.md', 'stm')) - 1
        links.push([mtm, stm])
      }
    }
  }
  return listing(pages, links)
}
function mount(list: MemoryPageList, current?: MemoryPage) {
  const open = vi.fn(), widen = vi.fn(), choose = vi.fn()
  const graph = (current?: MemoryPage, scope = '') => <MemoryGraph list={list} pages={list.pages} kind="memory-forest"
    group="" choose={choose} scope={scope} current={current} open={open} wide={false} widen={widen}/>
  const {container, rerender} = render(graph(current))
  return {open, widen, choose, container, canvas: container.querySelector('canvas')!, label: (title: string) => screen.queryByRole('button', {name: title}), show: (...next: Parameters<typeof graph>) => rerender(graph(...next))}
}
beforeEach(() => {
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), {matches: false})) as unknown as typeof window.matchMedia
  initializeI18n().setPreference('en')
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('memory graph', () => {
  it('packs a large hierarchy at several viewport sizes and keeps every page reachable without thousands of DOM nodes', () => {
    const list = largeForest(), graph = memoryGraph(list, list.pages, 'memory-forest')
    expect(graph.branches.map(item => item.count)).toEqual([1, 24, 768, 10_752])
    expect(graph.edges).toHaveLength(11_544)
    expect(graph.hierarchy).toHaveLength(0)
    expect(new Set(graph.nodes.map(node => node.x + ',' + node.y)).size).toBe(11_545)
    for (const width of [320, 760, 1400]) {
      const frame = viewport(graph, width, 560, home)
      expect(graph.nodes.every(node => {
        const {x, y} = project(node, frame)
        return x >= 0 && x <= width && y >= 0 && y <= 560
      })).toBe(true)
      const last = graph.nodes.at(-1)!, anchor = project(last, frame)
      const zoomed = viewport(graph, width, 560, zoomAt(frame, 16, anchor))
      expect(project(last, zoomed).x).toBeCloseTo(anchor.x)
      expect(project(last, zoomed).y).toBeCloseTo(anchor.y)
      expect(hitTest(graph, zoomed, anchor)).toBe(last)
      const labels = visibleLabels(graph, frame, 1.3)
      expect(labels.length).toBeLessThanOrEqual(36)
      expect(labels[0].node.page.title).toBe('Forest')
    }
    const {container, canvas, open} = mount(list)
    expect(canvas.dataset.nodes).toBe('11545')
    expect(canvas.dataset.links).toBe('11544')
    expect(container.querySelectorAll('*').length).toBeLessThan(250)
    expect(open).not.toHaveBeenCalled()
    fireEvent.keyDown(canvas, {key: 'ArrowLeft'})
    expect(container.querySelector('.graph-label[data-emphasis="true"]')!.textContent).toBe('Item 13')
    fireEvent.keyDown(canvas, {key: 'Enter', keyCode: 229})
    expect(open).not.toHaveBeenCalled()
    fireEvent.keyDown(canvas, {key: 'Enter'})
    expect(open).toHaveBeenCalledWith(list.pages.at(-1)!.path)
  })

  it('covers no dot with the name of another one like it, and names what stands out in any case', () => {
    const list = listing([...Array.from({length: 9}, (_, i) => page('02-ltm/Topic ' + i + '.md', 'ltm')), ...Array.from({length: 60}, (_, i) => page('05-daily/2026-' + (10 + i) + '.md', 'daily'))])
    const graph = memoryGraph(list, list.pages, 'memory-forest')
    for (const width of [320, 580, 1100]) {
      const frame = viewport(graph, width, 560, home), labels = visibleLabels(graph, frame, 1), daily = labels.filter(({node}) => node.page.layer === 'daily')
      expect(labels.filter(({node}) => node.page.layer === 'ltm').length).toBeGreaterThan(5)
      for (const name of daily) for (const node of graph.nodes) {
        const {x, y} = project(node, frame)
        expect(Math.abs(x - name.x) < name.width / 2 && y > name.y && y < name.y + 24, name.node.page.title + ' over ' + node.page.title).toBe(false)
      }
    }
    // Where everything is large, a dozen names are enough.
    const large = listing(Array.from({length: 400}, (_, i) => page('01-xltm/Fact ' + i + '.md', 'xltm')))
    expect(visibleLabels(memoryGraph(large, large.pages, 'memory-forest'), viewport(memoryGraph(large, large.pages, 'memory-forest'), 580, 560, home), 1).length).toBeLessThan(20)
  })

  it('uses real layer paths without fabricating links, omits hidden endpoints, and ignores other instances', () => {
    const list = listing([page('01 xltm/XLTM.md','xltm'), page('02 ltm/Work_LTM.md','ltm'),
      page('03 mtm/Work/Tools.md','mtm'), page('04 stm/Work/Tools/Task.md','stm'), page('05 daily/2026-01-05.md','daily')])
    const actual = memoryGraph(list, list.pages, 'memory-forest')
    expect(actual.hierarchy.map(({from,to}) => [from.page.layer, to.page.layer])).toEqual([['xltm','ltm'],['ltm','mtm'],['mtm','stm']])
    expect(actual.edges).toEqual([])
    const foreign = {instance: 'other', path: list.pages[2].path, links: [{path: list.pages[3].path}]} as MemoryPage
    const filtered = memoryGraph({...list, graph:{edges:[[0, 2]], truncated:true}}, list.pages.slice(2), 'memory-forest', foreign)
    expect(filtered.nodes).toHaveLength(3)
    expect(filtered.edges).toEqual([])
    expect(filtered.hierarchy).toHaveLength(1)
    expect(filtered.truncated).toBe(true)
  })

  it('distinguishes Wiki index, entity and topic pages and keeps Mem0 entries separate from saved folders', () => {
    const list = listing([page('index.md','wiki'), page('topics/Map.md','wiki'), page('entities/Place.md','wiki')], [[0,1],[1,2]])
    const wiki = memoryGraph(list, list.pages, 'llm-wiki')
    expect(wiki.labels[0].page.path).toBe('index.md')
    expect(wiki.nodes.map(node => node.color)).toEqual([0,1,2])
    expect(wiki.hierarchy).toEqual([])
    const remote = listing([page('mem0/11.md','wiki'), page('02-ltm/work.md','ltm')])
    const mem0 = memoryGraph(remote, remote.pages, 'custom:mem0')
    expect(mem0.branches.map(item => item.key)).toEqual(['mem0', '02-ltm'])
    expect(mem0.nodes[0].color).not.toBe(mem0.nodes[1].color)
    expect(mem0.edges).toEqual([])
    const custom = memoryGraph(remote, remote.pages, 'custom:notes')
    expect(custom.branches.map(item => item.key)).toEqual(['mem0', '02-ltm'])
  })

  it('paints dense links on a retina canvas and culls offscreen dots after a zoom', () => {
    const list = largeForest(), graph = memoryGraph(list, list.pages, 'memory-forest')
    let dots = 0, strokes = 0
    const noop = () => {}
    const ctx = {arc: () => dots++, lineTo: () => strokes++, setTransform: vi.fn(), clearRect: noop, setLineDash: noop, beginPath: noop, moveTo: noop, stroke: noop, fill: noop}
    const canvas = document.createElement('canvas')
    vi.spyOn(canvas,'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    vi.stubGlobal('devicePixelRatio', 2)
    drawGraph(canvas, graph, viewport(graph, 1200, 750, home))
    expect(canvas.width).toBe(2400)
    expect(canvas.height).toBe(1500)
    expect(dots).toBeGreaterThanOrEqual(graph.nodes.length)
    expect(strokes).toBeGreaterThanOrEqual(graph.edges.length)
    const node = graph.nodes.at(-1)!
    dots = 0
    drawGraph(canvas, graph, viewport(graph, 1200, 750, {x:node.x, y:node.y, zoom:100}), node)
    expect(dots).toBeGreaterThan(0)
    expect(dots).toBeLessThan(500)
  })

  it('opens the page that is pressed at once, and goes from the one that is read to the next with the arrow keys', () => {
    const list = listing([page('01-xltm/index.md','xltm','Memory Forest'), page('02-ltm/tea.md','ltm','Tea'), page('05-daily/2026-10-02.md','daily','Snow')])
    const {canvas, open, label, show} = mount(list)
    expect(['Memory Forest', 'Tea', 'Snow'].map(title => !!label(title))).toEqual([true, true, true])
    expect(canvas.dataset.structure).toBe('1')
    const graph = memoryGraph(list, list.pages, 'memory-forest'), {x, y} = project(graph.nodes[0], viewport(graph, 560, 420, home))
    vi.stubGlobal('PointerEvent', MouseEvent)
    canvas.setPointerCapture = vi.fn()
    fireEvent.pointerDown(canvas, {clientX:x, clientY:y})
    fireEvent.pointerUp(canvas, {clientX:x, clientY:y})
    expect(open).toHaveBeenCalledExactlyOnceWith(list.pages[0].path)
    show({instance: 'test', path: list.pages[1].path, links: [], backlinks: []} as unknown as MemoryPage)
    expect(label('Tea')!.getAttribute('aria-current')).toBe('page')
    fireEvent.keyDown(canvas, {key:'ArrowRight'})
    fireEvent.keyDown(canvas, {key:'Enter'})
    expect(open).toHaveBeenLastCalledWith(list.pages[2].path)
  })

  it('stays small and quiet with a handful of pages, and names the layers by plain words with more', () => {
    const few = mount(listing([page('02-ltm/tea.md','ltm','Tea'), page('05-daily/2026-10-02.md','daily','Snow')]))
    expect(few.container.querySelector('.memory-graph[data-few]')).toBeTruthy()
    expect(few.container.querySelectorAll('.graph-foot, .graph-note')).toHaveLength(0)
    cleanup()
    const {choose, widen, container} = mount(listing(['a', 'b', 'c', 'd', 'e'].map((name, i) => page((i ? '02-ltm/' : '01-xltm/') + name + '.md', i ? 'ltm' : 'xltm'))))
    expect([...container.querySelectorAll('.graph-legend > button')].map(button => [button.textContent, button.getAttribute('aria-label')])).toEqual([['Lasting', 'Lasting: 1 pages'], ['Long term', 'Long term: 4 pages']])
    fireEvent.click(screen.getByRole('button', {name: 'Long term: 4 pages'}))
    expect(choose).toHaveBeenCalledExactlyOnceWith('ltm')
    fireEvent.click(screen.getByRole('button', {name: 'Only the map'}))
    expect(widen).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('groups imported Mem0 records by the reported month while leaving undated pages and links untouched', () => {
    const group = Array.from({length: 12}, (_, i) => ({
      ...page('mem0/' + i + '.md', 'wiki'), updatedAt: i % 2 ? '2026-09-04T08:00:00Z' : '2026-10-08T08:00:00Z',
    }))
    const list = listing([...group, page('mem0/no-date.md','wiki')])
    const model = memoryGraph(list, list.pages, 'custom:mem0')
    const september = model.nodes.filter(node => node.page.updatedAt?.startsWith('2026-09'))
    const october = model.nodes.filter(node => node.page.updatedAt?.startsWith('2026-10'))
    const center = (nodes: typeof model.nodes) => nodes.reduce((x, n) => x + n.x, 0) / nodes.length
    const middle = (center(september) + center(october)) / 2
    expect(september.every(n => (n.x - middle) * (center(september) - middle) > 0)).toBe(true)
    expect(october.every(n => (n.x - middle) * (center(october) - middle) > 0)).toBe(true)
    expect(model.nodes).toHaveLength(13)
    expect(model.edges).toHaveLength(0)
    expect(model.hierarchy).toHaveLength(0)
  })

  it('moves and zooms without opening a page, and shows all again', () => {
    const {canvas, open, label, show} = mount(listing(['Forest', 'b', 'c', 'd', 'e'].map(name => page('02-ltm/' + name + '.md', 'ltm'))))
    vi.stubGlobal('PointerEvent', MouseEvent)
    canvas.setPointerCapture = vi.fn()
    const left = () => parseFloat(label('Forest')!.style.left), first = left()
    fireEvent.pointerDown(canvas, {clientX: 380, clientY: 210})
    fireEvent.pointerMove(canvas, {clientX: 430, clientY: 230})
    fireEvent.pointerUp(canvas, {clientX: 430, clientY: 230})
    expect(left() - first).toBeCloseTo(50)
    fireEvent.click(screen.getByRole('button', {name:'Show all'}))
    expect(left()).toBe(first)
    // Nothing scrolls below the map, so the wheel is always its own.
    expect(fireEvent.wheel(canvas, {deltaY: -100, clientX: 430, clientY: 230})).toBe(false)
    expect(left()).not.toBe(first)
    // What is looked for anew is seen as a whole.
    show(undefined, 'For')
    expect(left()).toBe(first)
    expect(open).not.toHaveBeenCalled()
  })

  it('keeps dense networks and the real neighbors of the page that is read', () => {
    const pages = Array.from({length: 10_000}, (_, i) => page('04-stm/' + i + '.md', 'stm', 'A'.repeat(500))), links: [number, number][] = []
    for (let i = 0; i < 64; i++) for (let j = 0; j < 64; j++) links.push([i, j])
    const current = {instance: 'test', path: pages.at(-1)!.path, links: [{path: pages.at(-2)!.path}], backlinks: [{path: pages.at(-3)!.path}]} as MemoryPage
    const graph = memoryGraph(listing(pages, links), pages, 'memory-forest', current)
    expect(graph.nodes).toHaveLength(pages.length)
    expect(graph.edges).toHaveLength(64 * 63 + 2)
    expect(graph.truncated).toBe(false)
    expect(graph.edges.slice(-2).map(({from, to}) => [from.page.path, to.page.path])).toEqual([[current.path, pages.at(-2)!.path], [pages.at(-3)!.path, current.path]])
    expect(graph.nodes.every(node => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true)
  })
})
