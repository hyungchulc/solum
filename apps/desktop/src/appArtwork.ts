import { useEffect, useReducer } from 'react'
import { usesManagedDaemon } from './daemonConnection'
import { isApplePlatform } from './shortcuts'

/** The icon of an app, and the colors of its bars on the rail (Reprise `TimelineArtwork`). */
export interface AppArtwork { icon: string; colors: readonly string[] }

/** So many apps are held at most (Reprise `TimelineArtworkCache`). Nothing stands for one that this Mac does not have. */
const KEPT = 96
const known = new Map<string, AppArtwork | undefined>(), asking = new Map<string, Promise<void>>()

/**
 * Up to three colors of an icon, the strongest first (Reprise `TimelineArtwork.palette`): pixels are gathered by hue, saturation
 * and brightness, and a color has to differ from those before it. Gray is none: where macOS draws all icons clear or in black and
 * white, it would tell no app from another.
 */
export function paletteOf(pixels: ArrayLike<number>): string[] {
  const groups = new Map<number, { count: number; rgb: [number, number, number]; saturation: number }>()
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3]! <= 0.75 * 255) continue
    const rgb: [number, number, number] = [pixels[i]! / 255, pixels[i + 1]! / 255, pixels[i + 2]! / 255]
    const { hue, saturation, brightness } = hsb(rgb)
    const key = Math.floor(hue * 12) * 12 + Math.floor(saturation * 2.99) * 4 + Math.floor(brightness * 3.99)
    const group = groups.get(key) ?? { count: 0, rgb: [0, 0, 0], saturation: 0 }
    group.count++
    group.saturation += saturation
    rgb.forEach((part, index) => { group.rgb[index]! += part })
    groups.set(key, group)
  }
  const weight = ({ count, saturation }: { count: number; saturation: number }) => count * 0.2 + saturation
  const colors: [number, number, number][] = []
  for (const { count, rgb } of [...groups.values()].filter(({ count }) => count >= 6).sort((a, b) => weight(b) - weight(a))) {
    const color = rgb.map(part => part / count) as [number, number, number]
    if (hsb(color).saturation < 0.15) continue
    if (colors.some(other => other.reduce((sum, part, index) => sum + Math.abs(part - color[index]!), 0) < 0.55)) continue
    colors.push(color)
    if (colors.length === 3) break
  }
  return colors.map(color => `rgb(${color.map(part => Math.round(part * 255)).join(' ')})`)
}

function hsb([r, g, b]: readonly [number, number, number]) {
  const brightness = Math.max(r, g, b), range = brightness - Math.min(r, g, b)
  const sixth = !range ? 0 : brightness === r ? (g - b) / range : brightness === g ? (b - r) / range + 2 : (r - g) / range + 4
  return { hue: (sixth / 6 + 1) % 1, saturation: brightness ? range / brightness : 0, brightness }
}

async function load(bundleId: string) {
  const { invoke } = await import('@tauri-apps/api/core')
  const png = await invoke<string | null>('app_icon', { bundleId })
  let artwork: AppArtwork | undefined
  if (png) {
    const image = new Image()
    image.src = 'data:image/png;base64,' + png
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: 32, height: 32 }), context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0, 32, 32)
    artwork = { icon: image.src, colors: paletteOf(context.getImageData(0, 0, 32, 32).data) }
  }
  if (known.size >= KEPT) known.delete(known.keys().next().value!)
  known.set(bundleId, artwork)
}

/** The icons of these apps, as the Mac app gets them from macOS. Everywhere else, and until one is there, there is none. */
export function useAppArtwork(bundleIds: readonly string[]): (bundleId?: string) => AppArtwork | undefined {
  const [, arrived] = useReducer((times: number) => times + 1, 0)
  const wanted = bundleIds.join('\n')
  useEffect(() => {
    if (!wanted || !usesManagedDaemon() || !isApplePlatform()) return
    let live = true
    for (const bundleId of wanted.split('\n')) {
      if (known.has(bundleId)) continue
      if (!asking.has(bundleId)) asking.set(bundleId, load(bundleId).catch(() => undefined).finally(() => asking.delete(bundleId)))
      void asking.get(bundleId)!.then(() => { if (live) arrived() })
    }
    return () => { live = false }
  }, [wanted])
  return bundleId => bundleId ? known.get(bundleId) : undefined
}
