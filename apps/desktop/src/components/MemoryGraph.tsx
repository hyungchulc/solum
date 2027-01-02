import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, ChevronLeft, ChevronRight, Crosshair, Expand, Maximize, Network, Search, X, ZoomIn, ZoomOut } from 'lucide-react'
import type { MemoryPage, MemoryPageList, MemorySystemKind } from '../api'
import { isImeEvent } from '../commandPalette'
import { useI18n } from '../i18n'
import { textScaleOf, useTheme } from '../theme'
import { forestCodes, type ForestLayer } from './MemoryStructure'
import { layers } from './memoryLayers'
import { memoryGraph, type Edge, type PageNode } from './memoryGraphLayout'
import { arrowLimit, linkLine, visibleLabels } from './memoryGraphCanvas'
import { useMemoryGraph } from './useMemoryGraph'
import './memoryGraph.css'

interface Props {
  list: MemoryPageList
  groups: {pages: MemoryPageList['pages']}[]
  kind: MemorySystemKind
  branch?: string
  choose: (branch?: string) => void
  filter: string
  search: (filter: string) => void
  current?: MemoryPage
  open: (path: string) => void
  reset: () => void
}

function Pager({count, start, size, set}: {count: number; start: number; size: number; set: (start: number) => void}) {
  const {t} = useI18n()
  if (count <= size) return null
  return <div className="graph-pager">
    <button type="button" className="icon" aria-label={t('Previous')} disabled={!start} onClick={() => set(start - size)}><ChevronLeft/></button>
    <span>{Math.floor(start / size) + 1} / {Math.ceil(count / size)}</span>
    <button type="button" className="icon" aria-label={t('Next')} disabled={start + size >= count} onClick={() => set(start + size)}><ChevronRight/></button>
  </div>
}

function GraphLinks({edges, open}: {edges: Edge[]; open: Props['open']}) {
  const {t} = useI18n()
  const [offset, set] = useState(0)
  const start = offset < edges.length ? offset : 0
  return <details>
    <summary><ArrowRight aria-hidden="true"/>{t('Page links ({count})', {count: edges.length})}</summary>
    <Pager count={edges.length} size={20} start={start} set={set}/>
    <ul>{edges.slice(start, start + 20).map(({from, to}, i) => <li key={start + i}>
      <button type="button" title={from.page.path + ' → ' + to.page.path} onClick={() => open(to.page.path)}
        aria-label={t('Open the link from {from} to {to}', {from: from.page.title, to: to.page.title})}>
        <bdi>{from.page.title}</bdi> → <bdi>{to.page.title}</bdi>
      </button>
    </li>)}</ul>
  </details>
}

function Selection({node, center, open, close}: {
  node: PageNode; center: (node: PageNode) => void; open: Props['open']; close: () => void
}) {
  const {t} = useI18n()
  const [offset, set] = useState(0)
  const links = [...node.outgoing, ...node.incoming]
  const start = offset < links.length ? offset : 0
  return <div className="graph-selection" role="group" aria-label={node.page.title}>
    <div className="graph-selection-head">
      <div aria-live="polite"><strong dir="auto">{node.page.title}</strong><p className="muted" dir="auto">{node.page.path}</p></div>
      <button type="button" className="icon" aria-label={t('Center on this page')} title={t('Center on this page')} onClick={() => center(node)}><Crosshair/></button>
      <button type="button" className="btn primary" onClick={() => open(node.page.path)}>{t('Open')}</button>
      <button type="button" className="icon" aria-label={t('Close')} onClick={close}><X/></button>
    </div>
    {!!links.length && <div className="graph-neighbors">
      {links.slice(start, start + 5).map((neighbor, i) => <button key={start + i} type="button" title={neighbor.page.path}
        aria-label={t(start + i < node.outgoing.length ? 'Links from this page' : 'Backlinks') + ' · ' + neighbor.page.title}
        onClick={() => center(neighbor)}>
        <span aria-hidden="true">{start + i < node.outgoing.length ? '→' : '←'}</span><bdi>{neighbor.page.title}</bdi>
      </button>)}
      <Pager count={links.length} size={5} start={start} set={set}/>
    </div>}
  </div>
}

export function MemoryGraph({list, groups, kind, branch, choose, filter, search, current, open, reset}: Props) {
  const {t} = useI18n()
  const fontScale = textScaleOf(useTheme().textSize)
  const arrow = useId().replace(/:/g, '')
  const dialog = useRef<HTMLDialogElement>(null)
  const expandButton = useRef<HTMLButtonElement>(null)
  const [expanded, expand] = useState(false)
  const [offset, setOffset] = useState(0)
  const forest = kind === 'memory-forest'
  const graph = useMemo(() => memoryGraph(list, groups.flatMap(group => group.pages), kind, current), [list, groups, kind, current])
  const {branches, nodes, edges, hierarchy, truncated} = graph
  const start = offset < branches.length ? offset : 0
  const read = (path: string) => {
    dialog.current?.close()
    expand(false)
    open(path)
  }
  const {view, focus, chosen, hover, select, center, zoom, fit, canvas, handlers} = useMemoryGraph(graph, expanded, read)
  const activePath = current?.instance === list.instance ? current.path : undefined
  const labels = visibleLabels(graph, view, fontScale, chosen ?? graph.byPath.get(activePath ?? ''))
  useLayoutEffect(() => {
    if (!expanded) return
    const element = dialog.current!
    element.showModal()
    canvas.current?.focus({preventScroll: true})
    return () => element.close()
  }, [expanded])
  useLayoutEffect(() => {
    select(undefined)
    fit()
  }, [filter, branch, select, fit])
  const close = () => {
    expand(false)
    requestAnimationFrame(() => expandButton.current?.focus({preventScroll: true}))
  }

  const content = <section className="memory-graph" aria-label={t('Memory graph')}>
    <header className="graph-tools">
      <div><h3><Network aria-hidden="true"/>{t('Memory graph')}</h3>
        <span className="muted tabular-nums">{t('Showing {count} of {total} pages', {count: nodes.length, total: list.pages.length})}</span>
      </div>
      <label className="graph-search"><Search aria-hidden="true"/>
        <input type="search" aria-label={t('Search the graph')} placeholder={t('Search the graph')} value={filter}
          onChange={event => search(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !isImeEvent(event) && nodes.length) {
              center(nodes[0]); canvas.current?.focus({preventScroll: true})
            }
          }}/>
      </label>
      <div className="graph-actions">
        <button type="button" className="icon" aria-label={t('Zoom out')} title={t('Zoom out')} disabled={!nodes.length || view.camera.zoom <= 0.25} onClick={() => zoom(0.8)}><ZoomOut/></button>
        <span className="tabular-nums">{Math.round(view.camera.zoom * 100)}%</span>
        <button type="button" className="icon" aria-label={t('Zoom in')} title={t('Zoom in')} disabled={!nodes.length || view.camera.zoom >= 256} onClick={() => zoom(1.25)}><ZoomIn/></button>
        <button type="button" className="icon" aria-label={t('Reset zoom')} title={t('Reset zoom')} onClick={fit}><Maximize/></button>
        {expanded ? <button type="button" className="icon" aria-label={t('Close')} onClick={close}><X/></button>
          : <button type="button" className="icon" ref={expandButton} aria-label={t('Expand graph')} title={t('Expand graph')} onClick={() => expand(true)}><Expand/></button>}
      </div>
    </header>
    <div className="graph-frame" dir="ltr" data-density={!nodes.length ? 'empty' : nodes.length <= 8 ? 'small' : 'large'}>
      <canvas ref={canvas} tabIndex={nodes.length ? 0 : -1} role="group" aria-label={t('Drag to pan. Use arrow keys to select a page and Enter to open it.')}
        data-nodes={nodes.length} data-links={edges.length} data-structure={hierarchy.length} data-hover={!!focus && focus !== chosen} {...handlers}/>
      {!nodes.length && <p className="muted graph-empty">{t(list.pages.length ? 'No pages match this view.' : list.readOnly ? 'No pages yet.' : 'Start with Today to add your first page.')}</p>}
      {!!edges.length && edges.length <= arrowLimit && <svg aria-hidden="true" width={view.width} height={view.height} fill="none">
        <defs><marker id={arrow} viewBox="0 0 8 8" refX="8" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="var(--accent)"/></marker></defs>
        {edges.map((edge, i) => {
          const {from, to} = edge
          const d = linkLine(edge, view)
          return <g key={i} className="graph-arrow" data-emphasis={focus === from || focus === to} onClick={() => read(to.page.path)}>
            <title>{t('Open the link from {from} to {to}', {from: from.page.title, to: to.page.title})}</title>
            <path d={d} stroke="transparent" strokeWidth="12"/>
            <path d={d} markerEnd={'url(#' + arrow + ')'}/>
          </g>
        })}
      </svg>}
      {labels.map(({node, x, y, width}) => <button type="button" key={node.page.path} className="graph-label" dir="auto"
        style={{left: x, top: y, width}} title={node.page.title + '\n' + node.page.path} aria-label={t('Open page {title}', {title: node.page.title})}
        aria-description={node.page.path} aria-current={activePath === node.page.path ? 'page' : undefined}
        data-emphasis={focus === node} onClick={() => read(node.page.path)} onMouseEnter={() => hover(node.page.path)}
        onMouseLeave={() => hover(undefined)} onFocus={() => hover(node.page.path)} onBlur={() => hover(undefined)}>{node.page.title}</button>)}
      {focus && focus !== chosen && !labels.some(label => label.node === focus) && <span dir="auto" className="graph-hover">{focus.page.title}</span>}
    </div>
    {chosen && <Selection key={chosen.page.path} node={chosen} center={center} open={read} close={() => { select(undefined); canvas.current?.focus() }}/>}
    <div className="graph-legend" role="region" aria-label={t(forest ? 'Forest layer hierarchy' : 'Pages by folder')}>
      <button type="button" aria-pressed={!branch && !filter} onClick={() => { reset(); setOffset(0); select(undefined); fit() }}>
        {t(forest ? 'All layers' : 'All pages')}
      </button>
      {branches.slice(start, start + 6).map(({key, count, color}) => {
        const id = key as ForestLayer
        const name = forest ? id === 'daily' ? t('Daily') : forestCodes[id] : kind === 'custom:mem0' && key === 'mem0' ? 'Mem0' : key
        return <button key={key} type="button" aria-pressed={branch === key} disabled={!count} aria-label={t('{layer}: {count} pages', {layer: name, count})}
          title={forest ? t(id === 'daily' ? 'Daily notes' : layers[id]) : name} onClick={() => choose(branch === key ? undefined : key)}>
          <i aria-hidden="true" style={{background: 'var(--graph-' + color + ')'}}/><bdi>{name}</bdi><span>{count}</span>
        </button>
      })}
      <Pager count={branches.length} size={6} start={start} set={setOffset}/>
    </div>
    <footer className="graph-key">
      {!!edges.length && <GraphLinks edges={edges} open={read}/>}
      {!!hierarchy.length && <span><i aria-hidden="true"/>{t('Layer and folder paths')}</span>}
      {truncated && <span>{t('Only some links fit in the graph. Open a page to see its connections.')}</span>}
      {!edges.length && !list.reading && !truncated && !!nodes.length && <span>{t(list.graph ? 'No links between these pages.' : 'Open a page to see its connections.')}</span>}
      {!!nodes.length && <span className="graph-hint">{t('Drag to pan. Use arrow keys to select a page and Enter to open it.')}</span>}
    </footer>
  </section>
  return expanded ? <dialog className="graph-dialog" ref={dialog} aria-label={t('Memory graph')} onCancel={event => { event.preventDefault(); close() }}>{content}</dialog> : content
}
