#!/usr/bin/env node
// Writes the website: node site/build.mjs [outDir]. No dependency, and nothing is read from the network. See README.md.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { escape, folderOf, languages, pages, render, texts } from './render.mjs'
import { checkConfig, checkReleases, checkTelemetry } from './settings.mjs'

const here = dirname(fileURLToPath(import.meta.url)), app = join(here, '../apps/desktop')
const json = name => JSON.parse(readFileSync(join(here, name), 'utf8'))
/** So that a folder which is no website is never emptied. */
const MARKER = '.solum-site'

export const readSettings = () => ({ config: json('config.json'), telemetry: json('telemetry.json'), releases: json('releases.json') })

export function build(outDir, given = {}) {
  const read = readSettings()
  const site = {
    config: checkConfig(given.config ?? read.config), telemetry: checkTelemetry(given.telemetry ?? read.telemetry), releases: checkReleases(given.releases ?? read.releases),
    license: readFileSync(join(here, '../LICENSE'), 'utf8'),
  }
  const { config } = site, out = resolve(outDir)
  if (existsSync(out) && readdirSync(out).length && !existsSync(join(out, MARKER))) throw new Error(`${out} has other files in it. Choose a new folder.`)
  mkdirSync(dirname(out), { recursive: true })
  // Beside its place first, so that a build that fails leaves the one from before.
  const work = mkdtempSync(out + '-')
  try {
    const write = (path, text) => { const file = join(work, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
    write(MARKER, '')
    for (const lang of languages) {
      for (const page of config.inquiryUrl ? [...pages, 'thanks'] : pages) write(folderOf(page, lang) + 'index.html', render(page, lang, site))
      write((lang === 'en' ? '' : lang + '/') + '404.html', render('missing', lang, site))
    }
    write('robots.txt', robots(config))
    write('llms.txt', llms(config))
    if (config.baseUrl) write('sitemap.xml', sitemap(config))
    write('assets/style.css', readFileSync(join(here, 'style.css')))
    write('assets/favicon.svg', readFileSync(join(app, 'public/favicon.svg')))
    for (const name of ['InterVariable.woff2', 'OFL-Inter.txt']) write('assets/' + name, readFileSync(join(app, 'src/assets/fonts', name)))
    cpSync(join(here, 'assets'), join(work, 'assets'), { recursive: true })
    rmSync(out, { recursive: true, force: true })
    renameSync(work, out)
  } catch (error) {
    rmSync(work, { recursive: true, force: true })
    throw error
  }
  return out
}

/** A draft that ends up on a server by mistake asks every crawler to stay away, also those that do not know `noindex`. */
const robots = ({ live, baseUrl, blockedCrawlers }) => !live ? 'User-agent: *\nDisallow: /\n'
  : `User-agent: *\nAllow: /\n${blockedCrawlers.map(name => `\nUser-agent: ${name}\nDisallow: /\n`).join('')}\nSitemap: ${baseUrl}sitemap.xml\n`

/** Only whole addresses are valid in it, so there is none before the site has one. */
const sitemap = ({ baseUrl }) => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${pages.flatMap(page => languages.map(lang => `<url><loc>${escape(baseUrl + folderOf(page, lang))}</loc>${languages.map(code => `<xhtml:link rel="alternate" hreflang="${code}" href="${escape(baseUrl + folderOf(page, code))}"/>`).join('')}</url>`)).join('\n')}
</urlset>
`

/** For assistants that read a short text instead of the pages. https://llmstxt.org */
function llms({ live, baseUrl, downloads }) {
  const t = texts.en, line = page => `- [${t[page].title}](${baseUrl || '/'}${folderOf(page, 'en')}): ${t[page].description}`
  return `# Solum

> ${t.home.description}
${live ? '' : '\nThis is a draft of the website. It is not published.\n'}
- Solum is a closed app under its own license: free for individuals for personal, non-commercial use. Companies and organizations need a separate license.
- ${downloads.length ? 'It can be downloaded from the download page.' : 'It is in development and developed on macOS. There is no public version yet.'}
- Data is stored on the computer of the user. When the user asks a model in the cloud (Claude or Codex, through their own command-line programs), that request leaves the computer.
- Solum has no accounts and no telemetry. The database is not encrypted by Solum yet.

## Pages

${pages.filter(page => page !== 'home' && !page.startsWith('docs')).map(line).join('\n')}

## Documentation

${pages.filter(page => page.startsWith('docs/')).map(line).join('\n')}

## Korean

- [${texts.ko.home.title}](${baseUrl || '/'}ko/): ${texts.ko.home.description}
`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = build(process.argv[2] ?? join(here, 'dist')), { config } = readSettings()
  console.log(`${out}\n${config.live ? 'Live' : 'Draft'}: ${config.baseUrl || 'no address yet, so no sitemap and no canonical links'}`)
}
