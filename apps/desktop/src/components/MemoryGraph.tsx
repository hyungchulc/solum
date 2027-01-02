import { useId, useLayoutEffect, useMemo } from 'react'
import { Expand, Maximize, Shrink, ZoomIn, ZoomOut } from 'lucide-react'
import type { MemoryPage, MemoryPageList, MemorySystemKind } from '../api'
import { useI18n } from '../i18n'
import { textScaleOf, useTheme } from '../theme'
import { FEW_PAGES, groupName } from './memoryLayers'
import { memoryGraph } from './memoryGraphLayout'
import { arrowLimit, linkLine, visibleLabels } from './memoryGraphCanvas'
import { useMemoryGraph } from './useMemoryGraph'
import './memoryGraph.css'

/** More layers or folders than this are in the menu beside the search. */
export const LEGEND_MOST = 8

/** All pages as dots, the more lasting ones larger, with the links between them. A press on one opens it beside the map. */
export function MemoryGraph({list, pages, kind, group, choose, scope, current, open, wide, widen}: {
  list: MemoryPageList
  /** Those that the search and the chosen group leave. */
  pages: MemoryPageList['pages']
  kind: MemorySystemKind
  group: string
  choose: (group: string) => void
  /** What was looked for. With something else, the map shows all that is left. */
  scope: string
  current?: MemoryPage
  open: (path: string) => void
  /** Without the text beside it. */
  wide: boolean
  widen: (wide: boolean) => void
}) {
  const {t} = useI18n()
  const fontScale = textScaleOf(useTheme().textSize)
  const arrow = useId().replace(/:/g, '')
  const forest = kind === 'memory-forest'
  const graph = useMemo(() => memoryGraph(list, pages, kind, current), [list, pages, kind, current])
  const {branches, nodes, edges, hierarchy, truncated} = graph
  const active = current?.instance === list.instance ? graph.byPath.get(current.path) : undefined
  const {view, focus, chosen, hover, zoom, fit, canvas, handlers} = useMemoryGraph(graph, open, active)
  const labels = visibleLabels(graph, view, fontScale, chosen ?? active)
  const few = branches.reduce((sum, {count}) => sum + count, 0) < FEW_PAGES
  useLayoutEffect(fit, [scope, fit])

  return <section className="memory-graph" data-few={few || undefined} aria-label={t('Map')}>
    <div className="graph-frame" dir="ltr">
      <canvas ref={canvas} tabIndex={nodes.length ? 0 : -1} role="group" aria-label={t('Map of the pages')}
        aria-description={t('Drag to move the map. The arrow keys go from page to page, and Enter opens one.')}
        data-nodes={nodes.length} data-links={edges.length} data-structure={hierarchy.length} data-hover={!!focus && focus !== chosen} {...handlers}/>
      {!nodes.length && <p className="muted graph-empty">{t('No pages match this view.')}</p>}
      {!!edges.length && edges.length <= arrowLimit && <svg aria-hidden="true" width={view.width} height={view.height} fill="none">
        <defs><marker id={arrow} viewBox="0 0 8 8" refX="8" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="var(--graph-line)"/></marker></defs>
        {edges.map((edge, i) => <path key={i} className="graph-arrow" data-emphasis={focus === edge.from || focus === edge.to} d={linkLine(edge, view)} markerEnd={'url(#' + arrow + ')'}/>)}
      </svg>}
      {labels.map(({node, x, y, width, most, side}) => <button type="button" key={node.page.path} className="graph-label" dir="auto"
        style={{left: x - side * width / 2, top: y, maxWidth: most, translate: (side - 1) * 50 + '%'}} title={node.page.title} aria-current={node === active ? 'page' : undefined}
        data-emphasis={focus === node} onClick={() => open(node.page.path)} onMouseEnter={() => hover(node.page.path)}
        onMouseLeave={() => hover(undefined)} onFocus={() => hover(node.page.path)} onBlur={() => hover(undefined)}>{node.page.title}</button>)}
      {focus && !labels.some(label => label.node === focus) && <span dir="auto" className="graph-hover">{focus.page.title}</span>}
    </div>
    {!few && <div className="graph-foot">
      {branches.length > 1 && branches.length <= LEGEND_MOST && <div className="graph-legend" role="group" aria-label={t(forest ? 'Layers' : 'Folders')}>
        {branches.map(({key, count, color}) => <button key={key} type="button" aria-pressed={group === key} aria-label={t('{layer}: {count} pages', {layer: groupName(key, forest, t), count})}
          onClick={() => choose(group === key ? '' : key)}><i aria-hidden="true" style={{background: 'var(--graph-' + color + ')'}}/><bdi>{groupName(key, forest, t)}</bdi></button>)}
      </div>}
      <div className="graph-actions">
        <button type="button" className="icon" aria-label={t('Zoom out')} title={t('Zoom out')} disabled={view.camera.zoom <= 0.25} onClick={() => zoom(0.8)}><ZoomOut/></button>
        <button type="button" className="icon" aria-label={t('Zoom in')} title={t('Zoom in')} disabled={view.camera.zoom >= 256} onClick={() => zoom(1.25)}><ZoomIn/></button>
        <button type="button" className="icon" aria-label={t('Show all')} title={t('Show all')} onClick={fit}><Maximize/></button>
        <button type="button" className="icon" aria-pressed={wide} aria-label={t('Only the map')} title={t('Only the map')} onClick={() => widen(!wide)}>{wide ? <Shrink/> : <Expand/>}</button>
      </div>
    </div>}
    {truncated && <p className="muted graph-note">{t('Only some of the links fit here.')}</p>}
  </section>
}
