import type { MemoryPage, MemoryPageList } from '../api'
import { forestLayers } from './MemoryStructure'

type Page = MemoryPageList['pages'][number]
type Point = {x: number; y: number}
export type PageNode = Point & {page: Page; branch: string}
type Edge = {from: PageNode; to: PageNode}

const MAX_LINKS = 32

/** The reader already applied its layer and text filters. Keep both ends of a link inside that view. */
export function memoryGraph(list: MemoryPageList, visible: Page[], forest: boolean, current: MemoryPage | undefined, width: number) {
  const columns = Math.min(8, Math.max(3, Math.floor(width / 122)))
  const limit = columns * 3
  const allowed = new Map(visible.map(page => [page.path, page]))
  const selected = current?.instance === list.instance && allowed.has(current.path) ? current : undefined
  const links: [string, string][] = []
  const link = (from?: string, to?: string | null) => {
    if (from && to && from !== to && allowed.has(from) && allowed.has(to)) links.push([from, to])
  }
  // The open page has its own receipt, including when the overview hit its limit.
  if (selected) {
    for (const {path} of selected.links) {
      link(selected.path, path)
      if (links.length >= limit) break
    }
    for (const {path} of selected.backlinks) link(path, selected.path)
  }
  for (const [i, j] of list.graph?.edges ?? []) link(list.pages[i]?.path, list.pages[j]?.path)

  const chosen = new Set<string>()
  const take = (path: string) => { if (chosen.size < limit) chosen.add(path) }
  if (selected) take(selected.path)
  for (const [from, to] of links) {
    if (chosen.size === limit) break
    take(from); take(to)
  }
  const branchOf = (page: Page) => forest ? page.layer : page.path.includes('/') ? page.path.split('/', 1)[0]! : ''
  const counts = new Map<string, number>()
  for (const page of list.pages) {
    const key = branchOf(page)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const represented = new Set<string>()
  for (const page of visible) {
    if (chosen.size >= limit) break
    const key = branchOf(page)
    if (!represented.has(key)) { take(page.path); represented.add(key) }
  }
  for (const {path} of visible) {
    if (chosen.size >= limit) break
    take(path)
  }
  const pages = visible.filter(page => chosen.has(page.path))
  const keys = forest ? [...forestLayers] : [...new Set(pages.map(branchOf).filter(Boolean))]
  const root = {x: width / 2, y: 28}
  const rowCount = Math.ceil(pages.length / columns)
  const branchCols = forest ? keys.length : columns
  const branchRows = Math.ceil(keys.length / branchCols)
  const branches = keys.map((key, index) => {
    const row = Math.floor(index / branchCols)
    const span = width / Math.min(branchCols, keys.length - row * branchCols)
    const x = (index % branchCols + 0.5) * span
    return {x, y: 89 + row * 64 + Math.abs(x / width - 0.5) * 28, key, count: counts.get(key) ?? 0, span}
  })
  const top = 112 + branchRows * 74
  const nodes = new Map<string, PageNode>()
  for (const [i, page] of pages.entries()) {
    const row = i % rowCount
    const span = width / Math.ceil((pages.length - row) / rowCount)
    const x = (Math.floor(i / rowCount) + 0.5) * span
    nodes.set(page.path, {x, y: top + row * 86 + Math.abs(x / width - 0.5) * 24, page, branch: branchOf(page)})
  }
  const edges: Edge[] = [], seen = new Map<PageNode, Set<PageNode>>()
  let truncated = !!list.graph?.truncated
  for (const [a, b] of links) {
    const from = nodes.get(a), to = nodes.get(b)
    if (!from || !to) { truncated = true; continue }
    if (seen.get(from)?.has(to)) continue
    if (edges.length === MAX_LINKS) { truncated = true; break }
    if (!seen.has(from)) seen.set(from, new Set())
    seen.get(from)!.add(to)
    edges.push({from, to})
  }
  return {root, branches, nodes: [...nodes.values()], edges, truncated, labelWidth: width / columns - 6,
    height: rowCount ? top + rowCount * 86 - 12 : 92 + branchRows * 68}
}

export function branchLine(a: Point, b: Point) {
  const y = (a.y + b.y) / 2
  return `M${a.x},${a.y} C${a.x},${y} ${b.x},${y} ${b.x},${b.y}`
}

/** Offset reciprocal arrows on opposite sides. Stop the arrowhead just outside the page dot. */
export function linkLine({from, to}: Edge) {
  const dx = to.x - from.x, dy = to.y - from.y
  const distance = Math.hypot(dx, dy), bend = Math.min(64, distance * 0.35)
  const x = (from.x + to.x) / 2 + bend * dy / distance
  const y = (from.y + to.y) / 2 - bend * dx / distance
  const stop = 12 / Math.hypot(x - to.x, y - to.y)
  return `M${from.x},${from.y} Q${x},${y} ${to.x + (x - to.x) * stop},${to.y + (y - to.y) * stop}`
}
