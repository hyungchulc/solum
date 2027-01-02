// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
function mount(list: MemoryPageList) {
  const open = vi.fn(), search = vi.fn()
  const {container} = render(<MemoryGraph list={list} groups={[{pages: list.pages}]} kind="memory-forest"
    filter="" choose={vi.fn()} search={search} reset={vi.fn()} open={open}/>)
  return {open, search, container, canvas: container.querySelector('canvas')!}
}
beforeEach(() => {
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), {matches: false})) as unknown as typeof window.matchMedia
  initializeI18n().setPreference('en')
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('memory graph', () => {
  it('packs a large hierarchy at several viewport sizes and keeps every page reachable without thousands of DOM nodes', () => {
    const list = largeForest(), graph = memoryGraph(list, list.pages, 'memory-forest')
    expect(graph.branches.map(item => item.count)).toEqual([1, 24, 768, 10_752, 0])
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
    expect(screen.getByRole('group', {name: 'Item 13'})).toBeTruthy()
    fireEvent.keyDown(canvas, {key: 'Enter', keyCode: 229})
    expect(open).not.toHaveBeenCalled()
    fireEvent.keyDown(canvas, {key: 'Enter'})
    expect(open).toHaveBeenCalledWith(list.pages.at(-1)!.path)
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

  it('keeps the two starter pages legible, selects by pointer and follows keyboard navigation without prefetching', () => {
    const list = listing([page('01-xltm/index.md','xltm','Memory Forest'), page('05-daily/2026-10-02.md','daily','Welcome to Solum')])
    const {canvas, open, search} = mount(list)
    expect(screen.getByRole('button',{name:'Open page Welcome to Solum'})).toBeTruthy()
    expect(screen.getByRole('button',{name:'Open page Memory Forest'})).toBeTruthy()
    expect(canvas.dataset.structure).toBe('0')
    const graph = memoryGraph(list, list.pages, 'memory-forest'), frame = viewport(graph, 760, 420, home)
    const {x, y} = project(graph.nodes[0], frame)
    vi.stubGlobal('PointerEvent', MouseEvent)
    canvas.setPointerCapture = vi.fn()
    fireEvent.pointerDown(canvas, {clientX:x, clientY:y})
    fireEvent.pointerUp(canvas, {clientX:x, clientY:y})
    const selection = screen.getByRole('group',{name:'Memory Forest'})
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(within(selection).getByRole('button',{name:'Open'}))
    expect(open).toHaveBeenCalledWith(list.pages[0].path)
    fireEvent.change(screen.getByRole('searchbox',{name:'Search the graph'}), {target:{value:'Welcome'}})
    expect(search).toHaveBeenCalledWith('Welcome')
    const input = screen.getByRole('searchbox', {name: 'Search the graph'})
    input.focus()
    fireEvent.keyDown(input, {key:'Enter', keyCode:229})
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, {key:'Enter'})
    expect(document.activeElement).toBe(canvas)
    fireEvent.keyDown(canvas, {key:'ArrowRight'})
    fireEvent.keyDown(canvas, {key:'Enter'})
    expect(open).toHaveBeenLastCalledWith(list.pages[1].path)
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

  it('pans without opening a page, reserves wheel zoom for the focused canvas, and fits again', () => {
    const {canvas, open} = mount(listing([page('01-xltm/index.md','xltm','Forest')]))
    vi.stubGlobal('PointerEvent', MouseEvent)
    canvas.setPointerCapture = vi.fn()
    const label = screen.getByRole('button', {name:'Open page Forest'})
    const initial = label.style.left
    expect(fireEvent.wheel(canvas, {deltaY: -100})).toBe(true)
    expect(screen.getByText('100%')).toBeTruthy()
    fireEvent.pointerDown(canvas, {clientX: 380, clientY: 210})
    fireEvent.pointerMove(canvas, {clientX: 430, clientY: 230})
    fireEvent.pointerUp(canvas, {clientX: 430, clientY: 230})
    expect(parseFloat(label.style.left) - parseFloat(initial)).toBeCloseTo(50)
    expect(screen.queryByRole('group', {name:'Forest'})).toBeNull()
    expect(open).not.toHaveBeenCalled()
    expect(fireEvent.wheel(canvas, {deltaY: -100, clientX:430, clientY:230})).toBe(false)
    expect(screen.queryByText('100%')).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'Reset zoom'}))
    expect(label.style.left).toBe(initial)
    expect(screen.getByText('100%')).toBeTruthy()
  })

  it('keeps a single graph while expanded and closes it before sending a title to the guarded reader', () => {
    const prototype = HTMLDialogElement.prototype
    const previous = [prototype.showModal, prototype.close]
    prototype.showModal = function() { this.open = true }
    prototype.close = function() { this.open = false }
    try {
      const {open} = mount(listing([page('01-xltm/index.md','xltm','Forest')]))
      fireEvent.click(screen.getByRole('button',{name:'Expand graph'}))
      expect(document.querySelectorAll('canvas')).toHaveLength(1)
      const dialog = screen.getByRole('dialog',{name:'Memory graph'})
      fireEvent.click(within(dialog).getByRole('button',{name:'Open page Forest'}))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(open).toHaveBeenCalledWith('01-xltm/index.md')
    } finally {
      ;[prototype.showModal, prototype.close] = previous
    }
  })
})
