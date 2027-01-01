import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowRight, BookOpen, Folder, Maximize2, Network, Trees, ZoomIn, ZoomOut } from 'lucide-react'
import type { MemoryPage, MemoryPageList } from '../api'
import { useI18n } from '../i18n'
import { textScaleOf, useTheme } from '../theme'
import { forestCodes, type ForestLayer } from './MemoryStructure'
import { layers } from './memoryLayers'
import { branchLine, linkLine, memoryGraph } from './memoryGraphLayout'

interface Props {
  list: MemoryPageList
  groups: {pages: MemoryPageList['pages']}[]
  forest: boolean
  branch?: string
  choose: (branch?: string) => void
  current?: MemoryPage
  open: (path: string) => void
  reset: () => void
}

const step = [1, 1.25, 1.5, 2, 2.5]
export function MemoryGraph({list, groups, forest, branch, choose, current, open, reset}: Props) {
  const {t} = useI18n()
  const scale = textScaleOf(useTheme().textSize)
  const arrow = useId().replace(/:/g, '')
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(760)
  const [level, setLevel] = useState(0)
  const [highlight, setHighlight] = useState<string>()
  useEffect(() => {
    const box = frame.current!
    const measure = () => { if (box.clientWidth) setWidth(box.clientWidth) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  const size = Math.max(360, Math.floor(width / scale))
  const visible = useMemo(() => groups.flatMap(group => group.pages), [groups])
  const graph = useMemo(() => memoryGraph(list, visible, forest, current, size), [list, visible, forest, current, size])
  const {root, branches, nodes, height, edges, truncated} = graph
  const zoom = step[level] * scale
  const focus = highlight ?? current?.path
  const connected = (a: string, b: string) => focus === a || focus === b
  const fit = () => {
    setLevel(0)
    if (frame.current) { frame.current.scrollLeft = 0; frame.current.scrollTop = 0 }
  }
  const lineName = (from: string, to: string) => t('Open the link from {from} to {to}', {from, to})

  return <section className="memory-graph" aria-label={t('Memory graph')}>
    <header className="memory-graph-tools">
      <h3><Network aria-hidden="true"/>{t('Memory graph')}</h3>
      <span className="muted tabular-nums">{t('Showing {count} of {total} pages', {count:nodes.length, total:visible.length})}</span>
      <div className="flex items-center gap-1 ms-auto">
        <button type="button" className="icon" aria-label={t('Zoom out')} title={t('Zoom out')} disabled={!level} onClick={() => setLevel(level - 1)}><ZoomOut/></button>
        <span className="muted tabular-nums">{step[level] * 100}%</span>
        <button type="button" className="icon" aria-label={t('Zoom in')} title={t('Zoom in')} disabled={level === step.length - 1} onClick={() => setLevel(level + 1)}><ZoomIn/></button>
        <button type="button" className="icon" aria-label={t('Reset zoom')} title={t('Reset zoom')} onClick={fit}><Maximize2/></button>
      </div>
    </header>
    <div ref={frame} className="memory-graph-frame" tabIndex={0} role="region" aria-label={t(forest ? 'Forest layer hierarchy' : 'Pages by folder')}
      style={{blockSize: Math.ceil(height * scale), maxBlockSize:'55vh'}}>
      <div style={{inlineSize: size * zoom, blockSize: height * zoom}}>
        <div className="memory-graph-plane" dir="ltr" style={{width:size, height, transform:`scale(${zoom})`}}>
          <svg aria-hidden="true" width={size} height={height} fill="none">
            <defs><marker id={arrow} viewBox="0 0 8 8" refX="8" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="var(--accent)"/></marker></defs>
            <g className="memory-graph-tree">
              {branches.map(branch => <path key={branch.key} d={branchLine(root, branch)}/>)}
              {nodes.map(node => <path key={node.page.path} d={branchLine(branches.find(branch => branch.key === node.branch) ?? root, node)}/>)}
            </g>
            {edges.map(({from, to}, i) => {
              const d = linkLine({from, to})
              return <g key={i} className="memory-graph-link" data-emphasis={connected(from.page.path, to.page.path)}
                onMouseEnter={() => setHighlight(from.page.path)} onMouseLeave={() => setHighlight(undefined)} onClick={() => open(to.page.path)}>
                <title>{lineName(from.page.title, to.page.title)}</title>
                <path d={d} stroke="transparent" strokeWidth="14"/>
                <path d={d} markerEnd={`url(#${arrow})`}/>
              </g>
            })}
          </svg>
          <button type="button" className="memory-graph-root" style={{left:root.x, top:root.y}} aria-pressed={!branch && visible.length === list.pages.length}
            onClick={() => { reset(); fit() }}>
            {forest ? <Trees aria-hidden="true"/> : <BookOpen aria-hidden="true"/>}{t(forest ? 'All layers' : 'All pages')}
          </button>
          {branches.map(({x,y,key,count,span}) => {
            const id = key as ForestLayer
            const name = forest ? id === 'daily' ? t('Daily') : forestCodes[id] : key
            const style = {left:x, top:y, maxWidth:span - 4}
            const label = <span className="memory-graph-hub">{!forest && <Folder aria-hidden="true"/>}<b dir="auto">{name}</b><span>{count}</span></span>
            return <button key={key} type="button" className="memory-graph-group" style={style}
              title={forest ? t(id === 'daily' ? 'Daily notes' : layers[id]) : name} aria-pressed={branch === key} aria-label={t('{layer}: {count} pages',{layer:name,count})}
              onClick={() => { choose(branch === key ? undefined : key); fit() }}>{label}</button>
          })}
          {nodes.map(({x,y,page}) => <button type="button" key={page.path} className="memory-graph-page"
            style={{left:x, top:y, maxWidth:graph.labelWidth}} title={page.title + '\n' + page.path} aria-label={t('Open page {title}',{title:page.title})} aria-description={page.path}
            aria-current={current?.path === page.path ? 'page' : undefined} onClick={() => open(page.path)}
            onMouseEnter={() => setHighlight(page.path)} onMouseLeave={() => setHighlight(undefined)}
            onFocus={() => setHighlight(page.path)} onBlur={() => setHighlight(undefined)}>
            <span className="memory-graph-dot"/><span className="memory-graph-label" dir="auto">{page.title}</span>
          </button>)}
        </div>
      </div>
    </div>
    <footer className="memory-graph-key">
      <span><i aria-hidden="true"/>{t(forest ? 'Layers' : branches.length ? 'Folders' : 'Pages')}</span>
      {!!edges.length && <details>
        <summary><ArrowRight aria-hidden="true"/>{t('Page links ({count})',{count:edges.length})}</summary>
        <ul>{edges.map(({from,to}, i) => <li key={i}><button type="button" title={from.page.path + ' → ' + to.page.path}
          onClick={() => open(to.page.path)} aria-label={lineName(from.page.title, to.page.title)}>
          <bdi>{from.page.title}</bdi> → <bdi>{to.page.title}</bdi>
        </button></li>)}</ul>
      </details>}
      {truncated && <span className="muted">{t('Only some links fit in the graph. Open a page to see its connections.')}</span>}
      {!edges.length && !list.reading && !truncated && !!visible.length && <span className="muted">{t(list.graph ? 'No links between these pages.' : 'Open a page to see its connections.')}</span>}
      {!list.pages.length && !list.readOnly && <span className="muted">{t('Start with Today to add your first page.')}</span>}
    </footer>
  </section>
}
