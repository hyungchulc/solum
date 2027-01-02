import type { Edge, Graph, PageNode, Point } from './memoryGraphLayout'

export type Camera = Point & {zoom: number}
export const home: Camera = {x: 0, y: 0, zoom: 1}
export type Viewport = {width: number; height: number; scale: number; scaleX: number; camera: Camera}

export function viewport(graph: Graph, width: number, height: number, camera: Camera): Viewport {
  const small = graph.nodes.length <= 8
  const margin = small ? Math.min(90, width / 5) : Math.min(48, width / 6)
  const horizontal = (width - margin * 2) / Math.max(1, graph.width)
  const vertical = Math.max(1, height - 106) / Math.max(1, graph.height)
  const scale = Math.min(horizontal, vertical, small ? 8 : 5)
  // Give wide monitors more space between clusters without distorting the dots.
  const scaleX = graph.nodes.length > 80 ? Math.min(horizontal, scale * 1.8) : scale
  return {width, height, scale: scale * camera.zoom, scaleX: scaleX * camera.zoom, camera}
}

export function project(node: Point, {width, height, scale, scaleX, camera}: Viewport) {
  return {x: width / 2 + (node.x - camera.x) * scaleX, y: height / 2 + (node.y - camera.y) * scale}
}

export function zoomAt(view: Viewport, factor: number, point?: Point): Camera {
  const {camera, scale, width, height} = view
  const zoom = Math.max(0.25, Math.min(256, camera.zoom * factor))
  const delta = 1 - camera.zoom / zoom
  return {x: camera.x + ((point?.x ?? width / 2) - width / 2) * delta / view.scaleX,
    y: camera.y + ((point?.y ?? height / 2) - height / 2) * delta / scale, zoom}
}

/** From this size on, a dot stands out at every scale. */
const HUB = 14

function radius(node: PageNode, view: Viewport) {
  const minimum = node.radius >= HUB ? node.radius * 0.29 : Math.max(0.8, node.radius * 0.21)
  return Math.min(18, Math.max(minimum, node.radius * Math.min(1.6, view.scale) + Math.min(3, view.scale)))
}

export function hitTest(graph: Graph, view: Viewport, point: Point) {
  const {width, height, camera, scale} = view
  const x = camera.x + (point.x - width / 2) / view.scaleX
  const y = camera.y + (point.y - height / 2) / scale
  let nearest: PageNode | undefined, best = Infinity
  for (const node of graph.nodes) {
    const d = ((node.x - x) * view.scaleX) ** 2 + ((node.y - y) * scale) ** 2
    if (d < best && d <= Math.max(9, radius(node, view) + 3) ** 2) { nearest = node; best = d }
  }
  return nearest
}

/** So many dots are tried for a name. In a large memory, more would hold up each move of the map. */
const TRIED = 300
/** So many of the largest dots have a name in any case. */
const NAMED = 12

/** Keep native, focusable labels for hubs and nearby pages. Labels stay
 * screen-sized when the graph moves beneath them. `x` is their middle, `width` about what they take, and `most` what a
 * long one can take. At the right of its dot (`side` 1) a name starts there, and at the left (-1) it ends there. */
export function visibleLabels(graph: Graph, view: Viewport, fontScale: number, focus?: PageNode) {
  const labels: (Point & {node: PageNode; width: number; most: number; side: -1 | 0 | 1})[] = []
  const h = 24 * fontScale, small = graph.nodes.length <= 8
  const dots = graph.labels.map(node => ({node, r: radius(node, view), ...project(node, view)}))
    .filter(({x, y}) => x >= 0 && x <= view.width && y >= 0 && y <= view.height)
  function add({node, r, ...dot}: typeof dots[number]) {
    const title = node.page.title.slice(0, 30), broad = title.replace(/[\x00-\x7f]/g, '').length
    const most = Math.min(view.width - 8, (small ? 208 : 146) * fontScale), width = Math.min(most, (10 + title.length * 6.9 + broad * 5.6) * fontScale)
    const middle = Math.max(4, Math.min(dot.x - width / 2, view.width - width - 4)), away = r + 4
    const spots = ([{x: middle, y: dot.y + away, side: 0}, {x: middle, y: dot.y - away - h, side: 0},
      {x: dot.x + away, y: dot.y - h / 2, side: 1}, {x: dot.x - away - width, y: dot.y - h / 2, side: -1}] as const)
      .filter(({x, y}) => x >= 2 && x + width <= view.width - 2 && y >= 2 && y + h <= view.height - 2
        && !labels.some(other => Math.abs(other.y - y) < h && Math.abs(other.x - x - width / 2) < (other.width + width) / 2))
    // Over other dots, a name hides more than it says. Only what stands out is named there as well, and a handful of pages.
    // At the side of its own dot it would name the other one.
    const spot = spots.find(({x, y}) => !dots.some(other => other.node !== node && other.r * 2 > r
      && Math.hypot(Math.max(x - other.x, 0, other.x - x - width), Math.max(y - other.y, 0, other.y - y - h)) < other.r))
      ?? (small || node === focus || node.radius >= HUB && labels.length < NAMED ? spots.find(({side}) => !side) : undefined)
    if (spot) labels.push({node, x: spot.x + width / 2, y: spot.y, width, most, side: spot.side})
  }
  const focused = dots.find(({node}) => node === focus)
  if (focused) add(focused)
  for (const dot of dots.slice(0, TRIED)) {
    if (labels.length >= 36) break
    if (labels.length >= 4 && graph.nodes.length > 80 && dot.r < 2.7) break
    if (dot !== focused) add(dot)
  }
  return labels
}

export const arrowLimit = 32
export function linkLine({from, to}: Edge, view: Viewport) {
  const a = project(from, view), b = project(to, view)
  const dx = b.x - a.x, dy = b.y - a.y
  const distance = Math.hypot(dx, dy) || 1, bend = Math.min(50, distance * 0.24)
  const x = (a.x + b.x) / 2 + bend * dy / distance
  const y = (a.y + b.y) / 2 - bend * dx / distance
  const start = Math.min(1, (radius(from, view) + 2) / (Math.hypot(x - a.x, y - a.y) || 1))
  const stop = Math.min(1, (radius(to, view) + 2) / (Math.hypot(x - b.x, y - b.y) || 1))
  return 'M' + (a.x + (x - a.x) * start) + ',' + (a.y + (y - a.y) * start) + ' Q' + x + ',' + y + ' ' + (b.x + (x - b.x) * stop) + ',' + (b.y + (y - b.y) * stop)
}

/** `focus` stands out with what it is linked to. `open` is the page that is read beside the map. */
export function drawGraph(canvas: HTMLCanvasElement, graph: Graph, view: Viewport, focus?: PageNode, open?: PageNode) {
  const context = canvas.getContext('2d')
  if (!context) return
  const {width, height} = view
  const dpr = Math.min(3, window.devicePixelRatio || 1)
  if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr)
  if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr)
  context.setTransform(dpr, 0, 0, dpr, 0, 0)
  context.clearRect(0, 0, width, height)
  const style = getComputedStyle(canvas)
  const colors = Array.from({length: 6}, (_, i) => style.getPropertyValue('--graph-' + i).trim())
  const adjacent = new Set(focus ? [focus, ...focus.incoming, ...focus.outgoing] : [])
  const dense = graph.nodes.length > 1000 && view.scale < 0.5
  function lines(ctx: CanvasRenderingContext2D, edges: Edge[], dotted: boolean, selected: boolean) {
    ctx.beginPath()
    ctx.lineWidth = selected ? 1.6 : dense ? 0.65 : 1.2
    ctx.strokeStyle = selected ? colors[focus!.color] : style.color
    ctx.globalAlpha = selected ? 0.86 : focus ? 0.09 : dense ? 0.26 : 0.42
    ctx.setLineDash(dotted ? [2, 3] : [])
    for (const edge of edges) {
      const active = focus && (edge.from === focus || edge.to === focus)
      if (!!active !== selected) continue
      const a = project(edge.from, view), b = project(edge.to, view)
      if (Math.max(a.x, b.x) < 0 || Math.min(a.x, b.x) > width || Math.max(a.y, b.y) < 0 || Math.min(a.y, b.y) > height) continue
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      if (active) { adjacent.add(edge.from); adjacent.add(edge.to) }
      // With so many lines, an arrow on each of them would be noise. Those of one page say which way they go.
      if (selected && !dotted) {
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy)
        const r = radius(edge.to, view) + 1
        if (d < r + 13) continue
        const x = b.x - dx / d * r, y = b.y - dy / d * r
        ctx.moveTo(x - (dx * 5 + dy * 3) / d, y - (dy * 5 - dx * 3) / d)
        ctx.lineTo(x, y)
        ctx.lineTo(x - (dx * 5 - dy * 3) / d, y - (dy * 5 + dx * 3) / d)
      }
    }
    ctx.stroke()
  }
  for (const selected of focus ? [false, true] : [false]) {
    lines(context, graph.hierarchy, true, selected)
    if (graph.edges.length > arrowLimit) lines(context, graph.edges, false, selected)
  }
  context.setLineDash([])
  // Draw small dots first so that the layer hubs stay legible at fit scale.
  for (let i = graph.labels.length - 1; i >= 0; i--) {
    const node = graph.labels[i]
    const {x, y} = project(node, view)
    const r = radius(node, view)
    if (x < -r || y < -r || x > width + r || y > height + r) continue
    context.fillStyle = colors[node.color]
    if (node === focus || r >= 7 || node.radius >= HUB) {
      context.globalAlpha = focus === node ? 0.24 : 0.11
      context.beginPath()
      context.arc(x, y, r + (focus === node ? 7 : 4), 0, Math.PI * 2)
      context.fill()
    }
    context.globalAlpha = focus && !adjacent.has(node) ? 0.3 : 1
    context.beginPath()
    context.arc(x, y, r, 0, Math.PI * 2)
    context.fill()
  }
  for (const node of new Set([open, focus])) {
    if (!node) continue
    const {x, y} = project(node, view)
    context.globalAlpha = 1
    context.strokeStyle = colors[node.color]
    context.lineWidth = 2
    context.beginPath()
    context.arc(x, y, radius(node, view) + 4, 0, Math.PI * 2)
    context.stroke()
  }
}
