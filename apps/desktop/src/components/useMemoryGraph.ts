import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { isImeEvent } from '../commandPalette'
import { useTheme } from '../theme'
import { drawGraph, hitTest, home, viewport, zoomAt, type Camera } from './memoryGraphCanvas'
import type { Graph, PageNode, Point } from './memoryGraphLayout'

function local(event: {clientX: number; clientY: number; currentTarget: HTMLCanvasElement}) {
  const rect = event.currentTarget.getBoundingClientRect()
  return {x: event.clientX - rect.left, y: event.clientY - rect.top}
}
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

/** `current` is the page that is read beside the map. */
export function useMemoryGraph(graph: Graph, open: (path: string) => void, current?: PageNode) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const theme = useTheme()
  const [size, setSize] = useState({width: 560, height: 420})
  const [camera, setCamera] = useState<Camera>(home)
  /** The page that the arrow keys are at. */
  const [selected, select] = useState<string>()
  const [hovered, hover] = useState<string>()
  const chosen = selected ? graph.byPath.get(selected) : undefined
  const focus = (hovered && graph.byPath.get(hovered)) || chosen
  const view = viewport(graph, size.width, size.height, camera)
  const pointers = useRef(new Map<number, Point>())
  const start = useRef<Point | undefined>(undefined)

  useLayoutEffect(() => {
    const element = canvas.current!
    const contacts = pointers.current
    const measure = () => {
      const {clientWidth: width, clientHeight: height} = element
      if (width && height) setSize(previous => previous.width === width && previous.height === height ? previous : {width, height})
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(element)
    return () => { observer?.disconnect(); contacts.clear(); start.current = undefined }
  }, [])

  useLayoutEffect(() => {
    const element = canvas.current!
    if (!element.clientWidth) return
    const frame = requestAnimationFrame(() => drawGraph(element, graph, viewport(graph, size.width, size.height, camera), focus, current))
    return () => cancelAnimationFrame(frame)
  }, [graph, size, camera, focus, current, theme.resolved, theme.highContrast, theme.accent])

  useLayoutEffect(() => {
    const element = canvas.current!
    // React listens to the wheel without a way to keep it from scrolling.
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const factor = Math.exp(-Math.max(-120, Math.min(120, event.deltaY * (event.deltaMode ? 16 : 1))) * 0.004)
      const point = {x: event.clientX - rect.left, y: event.clientY - rect.top}
      hover(undefined)
      setCamera(previous => zoomAt(viewport(graph, size.width, size.height, previous), factor, point))
    }
    element.addEventListener('wheel', wheel, {passive: false})
    return () => element.removeEventListener('wheel', wheel)
  }, [graph, size])

  const fit = useCallback(() => { setCamera(home); hover(undefined); select(undefined) }, [])
  const zoom = (factor: number) => { setCamera(zoomAt(view, factor)); hover(undefined) }
  const center = (node: PageNode) => {
    hover(undefined)
    setCamera({x: node.x, y: node.y, zoom: Math.max(camera.zoom, Math.min(256, 2.5 * camera.zoom / view.scale))})
  }

  function onPointerDown(event: PointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0) return
    const point = local(event)
    event.currentTarget.setPointerCapture(event.pointerId)
    pointers.current.set(event.pointerId, point)
    start.current = pointers.current.size === 1 ? point : undefined
    hover(undefined)
  }

  function onPointerMove(event: PointerEvent<HTMLCanvasElement>) {
    const point = local(event), prior = pointers.current.get(event.pointerId)
    if (!prior) {
      if (!pointers.current.size && event.pointerType !== 'touch') hover(hitTest(graph, view, point)?.page.path)
      return
    }
    if (start.current && distance(point, start.current) <= 4) return
    start.current = undefined
    pointers.current.set(event.pointerId, point)
    const other = [...pointers.current.entries()].find(([key]) => key !== event.pointerId)?.[1]
    setCamera(previous => {
      const frame = viewport(graph, size.width, size.height, previous)
      if (other) return zoomAt(frame, Math.max(1, distance(point, other)) / Math.max(1, distance(prior, other)), other)
      return {...previous, x: previous.x - (point.x - prior.x) / frame.scaleX, y: previous.y - (point.y - prior.y) / frame.scale}
    })
  }

  function onPointerUp(event: PointerEvent<HTMLCanvasElement>) {
    if (!pointers.current.delete(event.pointerId)) return
    const point = local(event)
    if (start.current && distance(point, start.current) <= 4) {
      const node = hitTest(graph, view, point)
      select(undefined)
      if (node) open(node.page.path)
    }
    start.current = undefined
  }

  function onKeyDown(event: KeyboardEvent<HTMLCanvasElement>) {
    if (isImeEvent(event) || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === '+' || event.key === '=') zoom(1.25)
    else if (event.key === '-') zoom(0.8)
    else if (event.key === '0') fit()
    else if (event.key === 'Escape' && chosen) { select(undefined); event.stopPropagation() }
    else if (event.key === 'Enter' && chosen) open(chosen.page.path)
    else if (event.key.startsWith('Arrow') && graph.nodes.length) {
      const step = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1
      const count = graph.nodes.length, from = chosen ?? current
      const index = from ? graph.nodes.indexOf(from) + step : step < 0 ? count - 1 : 0
      const next = graph.nodes[(count + index) % count]
      select(next.page.path)
      center(next)
    } else return
    event.preventDefault()
  }

  return {view, focus, chosen, hover, zoom, fit, canvas,
    handlers: {onKeyDown, onPointerDown, onPointerMove, onPointerUp,
      onBlur: () => select(undefined),
      onDoubleClick: (event: MouseEvent<HTMLCanvasElement>) => {
        const node = hitTest(graph, view, local(event))
        if (node) center(node)
      },
      onPointerLeave: () => hover(undefined),
      onLostPointerCapture: (event: PointerEvent<HTMLCanvasElement>) => pointers.current.delete(event.pointerId)}}
}
