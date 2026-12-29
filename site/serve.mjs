#!/usr/bin/env node
// Builds the site and shows it on this computer only: node site/serve.mjs [port]
import { createReadStream, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from './build.mjs'

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2' }
const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile() === true

export function serve(folder, port = 0) {
  const root = resolve(folder)
  const server = createServer(({ method, url }, res) => {
    if (method !== 'GET' && method !== 'HEAD') { res.writeHead(405).end(); return }
    let path
    try { path = decodeURIComponent(new URL(url, 'http://127.0.0.1').pathname) } catch { res.writeHead(400).end(); return }
    let file = join(root, path), status = 200
    if (path.includes('\0') || !(file + sep).startsWith(root + sep)) { res.writeHead(400).end(); return }
    if (!path.endsWith('/') && isFile(join(file, 'index.html'))) { res.writeHead(301, { Location: path.replace(/^\/+/, '/') + '/' }).end(); return }
    if (path.endsWith('/')) file = join(file, 'index.html')
    // As static hosts do it: the page of the folder that is nearest.
    if (!isFile(file)) { status = 404; file = join(root, path.startsWith('/ko/') ? 'ko' : '', '404.html') }
    res.writeHead(status, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    if (method === 'HEAD') res.end()
    else createReadStream(file).on('error', () => res.destroy()).pipe(res)
  })
  return new Promise((done, failed) => server.once('error', failed).listen(port, '127.0.0.1', () => done(server)))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await serve(build(join(dirname(fileURLToPath(import.meta.url)), 'dist')), Number(process.argv[2] ?? 4174))
  console.log(`http://127.0.0.1:${server.address().port}/`)
}
