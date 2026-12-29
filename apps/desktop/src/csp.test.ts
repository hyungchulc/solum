import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The window has a Content-Security-Policy (issue #243). These checks keep it from going back to null or
// widening to a remote origin, and tie what it allows to what the app actually loads.

const here = new URL('.', import.meta.url)
const read = (path: string) => readFileSync(new URL(path, here), 'utf8')
const config = JSON.parse(read('../src-tauri/tauri.conf.json')) as {
  app: { security: { csp?: unknown; devCsp?: unknown; dangerousDisableAssetCspModification?: unknown } }
}
const security = config.app.security

function directives(policy: string): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/).filter(Boolean)
    if (name) map.set(name.toLowerCase(), sources)
  }
  return map
}

const loopback = /^http:\/\/127\.0\.0\.1(?::\*|:\d+)?$/
const daemon = /^export const endpoint = '(http:\/\/127\.0\.0\.1:\d+)'$/m;

describe('the content security policy of the Tauri window', () => {
  it('is set, for the built app and for development, and is left for Tauri to harden', () => {
    expect(typeof security.csp).toBe('string')
    expect((security.csp as string).trim()).not.toBe('')
    expect(typeof security.devCsp).toBe('string')
    expect((security.devCsp as string).trim()).not.toBe('')
    // Tauri adds hashes and nonces to script-src and style-src. Turning that off, even for style-src, would
    // drop the script hashes, and a nonce in style-src would make browsers ignore 'unsafe-inline' there.
    expect(security.dangerousDisableAssetCspModification).toBeUndefined()
  })

  it('allows only the bundled interface and IPC in the built app, not an unverified daemon', () => {
    const csp = security.csp as string
    const map = directives(csp)
    expect(map.get('default-src')).toEqual(["'self'"])
    expect(map.get('script-src')).toEqual(["'self'"])
    expect(map.get('style-src')).toEqual(["'self'", "'unsafe-inline'"])
    expect(map.get('img-src')).toEqual(["'self'", 'data:'])
    expect(map.get('font-src')).toEqual(["'self'"])
    expect(map.get('media-src')).toEqual(["'self'", 'solum-media://localhost'])
    expect(map.get('connect-src')).toEqual(["'self'", 'ipc:', 'http://ipc.localhost'])
    expect(map.get('worker-src')).toEqual(["'self'"])
    expect(map.get('object-src')).toEqual(["'none'"])
    expect(map.get('frame-src')).toEqual(["'none'"])
    expect(map.get('base-uri')).toEqual(["'none'"])
    expect(map.get('form-action')).toEqual(["'self'"])

    for (const [name, sources] of map) {
      for (const source of sources) {
        const allowed = source === "'self'" || source === "'none'" || source === 'ipc:' || source === 'http://ipc.localhost'
          || (name === 'media-src' && source === 'solum-media://localhost') || (name === 'img-src' && source === 'data:') || (name === 'style-src' && source === "'unsafe-inline'")
        expect(allowed, `${name} ${source}`).toBe(true)
      }
    }
    expect(csp).not.toContain('unsafe-eval')
    expect(csp).not.toContain('blob:')
    expect(csp).not.toContain('https://')
    expect([...new Set([...map.values()].flat().filter((source) => source.includes('*')))]).toEqual([])
    expect(csp.replaceAll('http://ipc.localhost', '').replaceAll('solum-media://localhost', '')).not.toContain('localhost')
  })

  it('allows Vite refresh and loopback development transport only in devCsp', () => {
    const dev = directives(security.devCsp as string)
    const built = directives(security.csp as string)
    expect(dev.get('script-src')).toEqual(["'self'", "'unsafe-inline'"])
    expect(dev.get('connect-src')).toEqual(["'self'", 'ws://127.0.0.1:1420', 'http://127.0.0.1:*', 'ipc:', 'http://ipc.localhost'])
    for (const [name, sources] of dev) {
      if (name === 'script-src' || name === 'connect-src' || name === 'media-src') {
        if (name === 'script-src') expect(sources).toEqual(["'self'", "'unsafe-inline'"])
        continue
      }
      expect(sources, name).toEqual(built.get(name))
    }
    for (const source of dev.get('connect-src') ?? []) {
      expect(source === "'self'" || source === 'ipc:' || source === 'http://ipc.localhost' || source === 'ws://127.0.0.1:1420' || loopback.test(source), source).toBe(true)
    }
  })

  it('has no inline style element that would make Tauri add a nonce to style-src and void unsafe-inline', () => {
    const html = read('../index.html')
    // Tauri stamps every <style> element with a nonce and appends 'nonce-…' to style-src. With a nonce there, a
    // browser ignores 'unsafe-inline', and every React style attribute in the app stops applying.
    expect(html).not.toMatch(/<style[\s>]/i)
    expect(html).not.toMatch(/<script\b(?![^>]*\bsrc=)[^>]*>\s*\S/i)
    // The app still sets inline style attributes, so style-src keeps 'unsafe-inline'.
    const sources = readdirSync(here, { recursive: true }) as string[]
    const styled = sources.filter(name => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)).some(name => /\bstyle=\{\{/.test(readFileSync(new URL(name, here), 'utf8')))
    expect(styled).toBe(true)
    expect(directives(security.csp as string).get('style-src')).toContain("'unsafe-inline'")
  })

  it('permits daemon calls and playback only in development; packaged loopback remains blocked', () => {
    const api = read('./api.ts')
    const match = daemon.exec(api)
    expect(match?.[1]).toBe('http://127.0.0.1:47821')
    const port = match![1]!
    const fits = (policy: string, name: string) => {
      const sources = directives(policy).get(name) ?? []
      return sources.includes(port) || sources.includes('http://127.0.0.1:*')
    }
    // fetch() to the daemon, and the <audio> element that plays a recording from it.
    expect(fits(security.csp as string, 'connect-src')).toBe(false)
    expect(fits(security.csp as string, 'media-src')).toBe(false)
    expect(fits(security.devCsp as string, 'connect-src')).toBe(true)
    expect(fits(security.devCsp as string, 'media-src')).toBe(true)
    // Thumbnails decode their data: addresses themselves; connect-src does not have to allow data:.
    expect(read('./thumbnails.ts')).not.toContain('fetch(dataUrl)')
    expect(directives(security.csp as string).get('connect-src')).not.toContain('data:')
  })
})
