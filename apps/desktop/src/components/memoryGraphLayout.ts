import type { MemoryPage, MemoryPageList, MemorySystemKind } from '../api'
import { forestLayers, groupOf } from './memoryLayers'

type Page = MemoryPageList['pages'][number]
export type Point = {x: number; y: number}
export type PageNode = Point & {
  page: Page; branch: string; color: number; radius: number
  incoming: PageNode[]; outgoing: PageNode[]
}
export type Edge = {from: PageNode; to: PageNode}
type Cluster = Point & {radius: number; hub?: PageNode; children: Cluster[]}
const cluster = (hub?: PageNode): Cluster => ({x: 0, y: 0, radius: hub?.radius ?? 0, hub, children: []})
const turn = Math.PI * 2

/** Pack disjoint subtrees from the bottom up. Each child occupies a sector
 * tangent to its bounding disc, so no simulation or pairwise repulsion is needed. */
function pack(parent: Cluster) {
  const {children} = parent
  if (!children.length) return
  children.forEach(pack)
  children.sort((a, b) => b.radius - a.radius)
  let i = parent.hub ? 0 : 1
  let outer = parent.hub ? parent.radius : children[0].radius
  if (children.length > 6 && children.every(child => child.radius === children[0].radius)) {
    const r = children[0].radius
    const spacing = r * 1.36 + 1.8
    const offset = Math.max(0, outer + r + 2 - spacing)
    const seed = Array.from(parent.hub?.page.path ?? '').reduce((hash, letter) => (hash * 31 + letter.charCodeAt(0)) | 0, 0)
    for (; i < children.length; i++) {
      const angle = seed % 360 * Math.PI / 180 + i * Math.PI * (3 - Math.sqrt(5))
      const distance = offset + spacing * Math.sqrt(i + 1)
      children[i].x = Math.cos(angle) * distance
      children[i].y = Math.sin(angle) * distance
      parent.radius = distance + r
    }
    return
  }
  let rotation = children.length - i === 2 ? Math.PI / 2 : 0
  while (i < children.length) {
    const r = children[i].radius
    const orbit = outer + r + Math.max(6, r * 0.08)
    const start = i
    let angle = 0
    while (i < children.length) {
      const arc = 2 * Math.asin((children[i].radius + 2) / orbit)
      if (angle + arc > turn) break
      angle += arc
      i++
    }
    const space = (turn - angle) / (i - start)
    for (let j = start; j < i; j++) {
      const child = children[j]
      const arc = 2 * Math.asin((child.radius + 2) / orbit) + space
      const theta = rotation + arc / 2
      child.x = Math.cos(theta) * orbit
      child.y = Math.sin(theta) * orbit
      rotation += arc
    }
    outer = orbit + r
    rotation += Math.PI * (3 - Math.sqrt(5))
  }
  parent.radius = outer
}

function place({x, y, hub, children}: Cluster, left = 0, top = 0) {
  if (hub) { hub.x = x + left; hub.y = y + top }
  for (const child of children) place(child, x + left, y + top)
}

const rank = (node: PageNode) => forestLayers.findIndex(layer => layer === node.page.layer)
const stem = (path: string) => path.replace(/\.md$/i, '')
const insideLayer = (node: PageNode) => stem(node.page.path).replace(/^(?:0[1-5][ -])?(?:xltm|ltm|mtm|stm|daily)\//i, '')
const folder = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

/** A Forest board can own its namesake directory even without a Markdown
 * link. Keep these structural lines distinct from the directed link graph. */
function forestParents(nodes: PageNode[]) {
  const paths = new Map<string, PageNode | null>()
  for (const node of nodes) {
    const level = rank(node)
    if (level < 0 || level > 2 || (level === 0 && !/^(index|xltm)$/i.test(insideLayer(node)))) continue
    const key = level + '/' + (level === 0 ? '' : insideLayer(node).replace(/_(?:LTM|MTM)$/i, ''))
    paths.set(key, paths.has(key) ? null : node)
  }
  return (node: PageNode) => {
    const level = rank(node)
    if (level < 1 || level > 3) return
    const above = (other: PageNode) => rank(other) === level - 1
    const linked = node.incoming.find(above) ?? node.outgoing.find(above)
    if (linked) return linked
    const path = insideLayer(node)
    if (level !== 1 && !path.includes('/')) return
    const prefix = level === 1 ? '' : level === 2 ? path.split('/')[0] : folder(path)
    return paths.get((level - 1) + '/' + prefix)
  }
}

const degree = (node: PageNode) => node.incoming.length + node.outgoing.length

function layout(nodes: PageNode[], kind: MemorySystemKind) {
  const forest = kind === 'memory-forest'
  const root = cluster(), groups = new Map<string, Cluster>()
  const parts = new Map(nodes.map(node => [node, cluster(node)]))
  const hierarchy: Edge[] = []
  const parentOf = forest ? forestParents(nodes) : () => undefined
  for (const node of nodes) {
    const parent = parentOf(node)
    if (parent) {
      parts.get(parent)!.children.push(parts.get(node)!)
      if (!node.incoming.includes(parent) && !node.outgoing.includes(parent)) hierarchy.push({from: parent, to: node})
      continue
    }
    if (kind === 'llm-wiki' && node.page.path === 'index.md') {
      root.hub = node
      root.radius = node.radius
      continue
    }
    let key = forest ? node.branch + '/' + folder(insideLayer(node)) : folder(node.page.path)
    if (kind === 'custom:mem0' && key === 'mem0') {
      const month = /^\d{4}-\d{2}(?=-)/.exec(node.page.updatedAt ?? '')?.[0]
      if (month) key += '/' + month
    }
    if (!groups.has(key)) groups.set(key, cluster())
    groups.get(key)!.children.push(parts.get(node)!)
  }
  // Folders are packing boundaries only. A hub is always an actual page.
  for (const group of groups.values()) {
    group.children.sort((a, b) => degree(b.hub!) - degree(a.hub!))
    root.children.push(group.children.length === 1 ? group.children[0] : group)
  }
  pack(root)
  place(root)
  return hierarchy
}

const forestRadii: Record<Page['layer'], number> = {xltm: 20, ltm: 14, mtm: 8, stm: 3, daily: 4, wiki: 5}

/** Only pages and resolved links in this instance and reader filter can
 * enter the model. No node limit, file-system traversal or page body fetch. */
export function memoryGraph(list: MemoryPageList, visible: Page[], kind: MemorySystemKind, current?: MemoryPage) {
  const forest = kind === 'memory-forest'
  const counts = new Map<string, number>()
  for (const page of list.pages) {
    if (page.starter) continue
    const key = groupOf(page, forest)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const keys = forest ? [...forestLayers] : [...counts.keys()].filter(Boolean)
  const colors = new Map(keys.map((key, i) => [key, i % 6]))
  if (kind === 'llm-wiki') { colors.set('topics', 1); colors.set('entities', 2) }
  if (kind === 'custom:mem0') colors.set('mem0', 5)
  const branches = keys.flatMap(key => counts.has(key) ? [{key, count: counts.get(key)!, color: colors.get(key)!}] : [])
  const byPath = new Map<string, PageNode>()
  const paths = new Set(visible.map(page => page.path))
  for (const page of list.pages) {
    const branch = groupOf(page, forest)
    if (!paths.has(page.path)) continue
    byPath.set(page.path, {x: 0, y: 0, page, branch, color: colors.get(branch) ?? 0,
      radius: forest ? forestRadii[page.layer] : 5, incoming: [], outgoing: []})
  }
  const edges: Edge[] = [], seen = new Map<PageNode, Set<PageNode>>()
  const link = (a?: string, b?: string | null) => {
    if (!a || !b || a === b) return
    const from = byPath.get(a), to = byPath.get(b)
    if (!from || !to || seen.get(from)?.has(to)) return
    if (!seen.has(from)) seen.set(from, new Set())
    seen.get(from)!.add(to)
    from.outgoing.push(to)
    to.incoming.push(from)
    edges.push({from, to})
  }
  for (const [i, j] of list.graph?.edges ?? []) link(list.pages[i]?.path, list.pages[j]?.path)
  // Last, so that the dots stay where they are when another page is opened.
  if (current && current.instance === list.instance && byPath.has(current.path)) {
    for (const {path} of current.links) link(current.path, path)
    for (const {path} of current.backlinks) link(path, current.path)
  }
  const nodes = [...byPath.values()]
  if (!forest) for (const node of nodes) {
    const index = kind === 'llm-wiki' && node.page.path === 'index.md'
    node.radius = index ? 18 : 5 + Math.min(10, Math.sqrt(degree(node)) * 2)
  }
  const hierarchy = layout(nodes, kind)
  const labels = [...nodes].sort((a, b) => b.radius - a.radius || degree(b) - degree(a))
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (const {x, y} of nodes) {
    left = Math.min(x, left); right = Math.max(x, right)
    top = Math.min(y, top); bottom = Math.max(y, bottom)
  }
  const width = nodes.length ? right - left : 0, height = nodes.length ? bottom - top : 0
  for (const node of nodes) { node.x -= left + width / 2; node.y -= top + height / 2 }
  return {nodes, labels, byPath, edges, hierarchy, branches, width, height, truncated: !!list.graph?.truncated}
}
export type Graph = ReturnType<typeof memoryGraph>
