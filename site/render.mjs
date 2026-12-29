// The pages, once for all languages. Only the texts come from content/, so no language can miss a part.
import en from './content/en.mjs'
import ko from './content/ko.mjs'
import { systemNames } from './settings.mjs'

export const texts = { en, ko }
export const languages = Object.keys(texts)
export const docs = ['docs/install', 'docs/models', 'docs/memory', 'docs/backup', 'docs/updates', 'docs/privacy']
/** Where each page is. The English ones are at the top, the others in a folder of their language. */
export const pages = ['home', 'download', 'privacy', 'license', 'companies', 'docs', ...docs, 'changelog']
export const folderOf = (page, lang) => (lang === 'en' ? '' : `${lang}/`) + ({ home: '', thanks: 'companies/thanks/' }[page] ?? `${page}/`)

export const escape = value => String(value).replace(/[&<>"]/g, sign => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[sign]))
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, name) => values[name])
const GITHUB = 'https://github.com/hyungchulc'
const MARK = '<path d="M16 2 29 9.5 16 17 3 9.5 16 2Z" fill="currentColor"/><path d="m3 16 13 7.5L29 16M3 22.5 16 30l13-7.5" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/>'
const mark = size => `<svg class="mark" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 32 32" fill="none">${MARK}</svg>`

export function render(page, lang, { config, telemetry, releases, license }) {
  const t = texts[lang], { ui } = t, own = t[page], here = folderOf(page, lang)
  // Links go from page to page without the address of the site, so that it works in any folder. The error page is shown at any address.
  const root = page === 'missing' ? new URL(config.baseUrl || 'http://x/').pathname : '../'.repeat(here.split('/').length - 1) || './'
  const to = (target, language = lang) => {
    const [name, part] = target.split('#')
    if (!pages.includes(name)) throw new Error(`No page "${name}", linked on ${page}.`)
    return root + folderOf(name, language) + (part ? '#' + part : '')
  }
  const link = (target, inner, more = '') => `<a href="${target.startsWith('https://') ? escape(target) : to(target)}"${more}>${inner}</a>`
  const md = text => escape(text).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, inner, target) => link(target, inner))
  const list = (items, tag = 'ul', more = '') => `<${tag}${more}>${items.map(item => `<li>${md(item)}</li>`).join('')}</${tag}>`
  // On a phone each row becomes a block, and with that the browser forgets that it is a table. The roles keep it.
  const table = (head, rows, label) => `<table role="table" aria-label="${escape(label)}"><thead role="rowgroup"><tr role="row">${head.map(cell => `<th role="columnheader" scope="col">${md(cell)}</th>`).join('')}</tr></thead><tbody role="rowgroup">${
    rows.map(([first, ...rest]) => `<tr role="row"><th role="rowheader" scope="row">${md(first)}</th>${rest.map((cell, at) => `<td role="cell"><span class="label" aria-hidden="true">${escape(head[at + 1])}</span>${md(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  const shot = (name, alt, [width, height], more = '') => `<picture><source media="(prefers-color-scheme: dark)" srcset="${root}assets/shots/${name}-${lang}-dark.webp"><img src="${root}assets/shots/${name}-${lang}-light.webp" alt="${escape(alt)}" width="${width}" height="${height}"${more}></picture>`
  const lazy = ' loading="lazy" decoding="async"'

  function blocks(items) {
    let title = own.title
    return items.map(item => {
      if (typeof item === 'string') return `<p>${md(item)}</p>`
      if (Array.isArray(item)) return list(item)
      if (item.h) { title = item.h; return `<h2 id="${item.id}">${md(item.h)}</h2>` }
      if (item.steps) return list(item.steps, 'ol')
      if (item.table) return table(item.table, item.rows, title)
      if (item.with) return `<p>${md(config.downloads.length ? item.with : item.without)}</p>`
      if (item.telemetry) return telemetry.fields.length
        ? `<p>${md(own.fields[0])}</p>${table(own.fields.slice(1), telemetry.fields.map(({ name, example, why }) => [`\`${name}\``, example, why[lang]]), title)}`
        : own.empty.map(text => `<p>${md(text)}</p>`).join('')
      throw new Error('Unknown part of a page: ' + JSON.stringify(item))
    }).join('\n')
  }
  const head = (more = '') => `<header class="page-head"><h1>${escape(own.title)}</h1><p class="lead">${md(own.lead)}</p>${more}</header>`
  /** A long page has a list of its parts beside it. */
  const long = (items, aside, more) => `<div class="wrap columns"><aside>${aside}</aside><article class="prose">${head(more)}\n${blocks(items)}`
  const parts = items => `<nav aria-label="${escape(ui.layers)}"><p>${escape(ui.layers)}</p><ul>${items.filter(({ h }) => h).map(({ h, id }) => `<li><a href="#${id}">${md(h)}</a></li>`).join('')}</ul></nav>`

  const main = {
    home: () => `<section class="hero"><div class="wrap">
<h1>${escape(own.headline)}</h1>
<div class="hero-text"><p class="lead">${md(own.lead)}</p>
<div class="hero-act">${config.downloads.length ? `<p class="actions">${link('download', escape(own.get), ' class="button"')}${link('privacy', escape(own.privacy), ' class="more"')}</p>`
      : `<p class="soon">${escape(own.soon)}</p><p class="actions">${link('home#stage', escape(own.status), ' class="button"')}${link('privacy', escape(own.privacy), ' class="more"')}</p>`}</div></div>
<div class="shot shot-hero">${shot('chat', own.shot, [2000, 1276], ' fetchpriority="high"')}</div>
<p class="made">${escape(ui.made)}</p>
<ul class="facts">${own.facts.map(([title, text]) => `<li><h2>${escape(title)}</h2><p>${md(text)}</p></li>`).join('')}</ul>
</div></section>
<section class="layer layer-1" aria-labelledby="line"><div class="wrap">
<div class="intro"><h2 id="line">${escape(own.line.title)}</h2><p>${md(own.line.lead)}</p></div>
<div class="line">${[['here', own.line.here], ['out', own.line.out]].map(([side, [title, items]]) => `<div class="line-${side}"><h3>${escape(title)}</h3>${list(items)}</div>`).join('')}</div>
<figure><div class="shot">${shot('sent', own.line.shot, [1600, 1434], lazy)}</div><figcaption>${md(own.line.caption)} ${link('privacy', escape(own.line.more), ' class="more"')}</figcaption></figure>
</div></section>
<section class="layer layer-2"><div class="wrap">
<div class="feature"><div class="intro"><h2 id="records">${escape(own.db.title)}</h2><p>${md(own.db.text)}</p></div><div class="shot">${shot('board', own.db.shot, [1800, 1175], lazy)}</div></div>
<div class="pair">${['memory', 'meetings'].map(name => `<div class="feature"><div class="intro"><h2 id="${name}">${escape(own[name].title)}</h2><p>${md(own[name].text)}</p></div><div class="shot">${shot(name, own[name].shot, [1600, 1137], lazy)}</div></div>`).join('')}</div>
<h2 id="more" class="small">${escape(own.more.title)}</h2><dl class="more-list">${own.more.items.map(([name, text]) => `<div><dt>${escape(name)}</dt><dd>${md(text)}</dd></div>`).join('')}</dl>
</div></section>
<section class="layer layer-3"><div class="wrap">
<div class="intro"><h2 id="models">${escape(own.models.title)}</h2><p>${md(own.models.text)}</p></div>${table(own.models.head, own.models.rows, own.models.title)}
<div class="intro"><h2 id="stage">${escape(own.stage.title)}</h2><p>${md(own.stage.lead)}</p></div>
<div class="stage">${own.stage.columns.map(([title, items]) => `<div><h3>${escape(title)}</h3>${list(items)}</div>`).join('')}</div>
<h2 id="questions">${escape(own.faq.title)}</h2><div class="faq">${own.faq.items.map(([question, answer]) => `<div><h3>${escape(question)}</h3><p>${md(answer)}</p></div>`).join('')}</div>
</div></section>`,
    download: () => `<div class="wrap"><article class="prose wide">${head()}${config.downloads.length
      ? `<p class="version">${escape(fill(own.version, { version: config.version }))} · ${link('changelog', escape(ui.links.changelog))}</p><ul class="files">${config.downloads.map(({ system, url, bytes, sha256 }) => `<li><a class="button" href="${escape(url)}">${escape(fill(own.button, { name: systemNames[system] }))}</a><p>${escape(fill(own.size, { size: (bytes / 1e6).toFixed(1) }))}</p><p class="sum">${escape(own.sum)} <code>${sha256}</code></p></li>`).join('')}</ul>`
      : `<div class="notice"><h2>${escape(own.none[0])}</h2><p>${md(own.none[1])}</p></div>`}
<h2 id="systems">${escape(own.systemsTitle)}</h2>${table(own.head, own.systems.map(([name, state]) => {
        const files = config.downloads.filter(({ system }) => system.startsWith(name.toLowerCase()))
        return [name, files.length ? files.map(({ system }) => systemNames[system]).join(', ') : state]
      }), own.systemsTitle)}
<h2 id="needs">${escape(own.needsTitle)}</h2>${list(own.needs)}<p>${md(own.after)}</p></article></div>`,
    privacy: () => `${long(own.blocks, parts(own.blocks), `<p class="note">${escape(own.note)}</p>`)}</article></div>`,
    license: () => `<div class="wrap"><article class="prose wide">${head()}<div class="notice"><h2 id="short">${escape(own.shortTitle)}</h2><p>${escape(own.shortNote)}</p>${list(own.short)}</div>
<h2 id="text">${escape(own.fullTitle)}</h2><p>${escape(own.fullNote)}</p><pre class="license" lang="en" tabindex="0" role="region" aria-labelledby="text">${escape(license)}</pre>
<p class="note">${fill(escape(own.parts), { link: `<a href="${root}assets/OFL-Inter.txt">${escape(own.partsLink)}</a>` })}</p></article></div>`,
    companies: () => `<div class="wrap"><article class="prose">${head()}<h2 id="ask">${escape(own.askTitle)}</h2><p>${md(own.ask)}</p>${
      config.contactEmail ? `<p>${fill(escape(own.mail), { mail: `<a href="mailto:${escape(config.contactEmail)}">${escape(config.contactEmail)}</a>` })}</p>` : ''}${config.inquiryUrl ? form() : ''}
<h2 id="know">${escape(own.knowTitle)}</h2>${list(own.know)}</article></div>`,
    thanks: () => `<div class="wrap"><article class="prose">${head()}<p>${link('home', escape(own.back))}</p></article></div>`,
    missing: () => `<div class="wrap"><article class="prose">${head()}<p>${link('home', escape(own.back))}</p></article></div>`,
    changelog: () => `<div class="wrap"><article class="prose">${head()}${releases.length
      ? releases.map(({ version, date, notes }) => `<section class="release"><h2 id="v${escape(version)}">${escape(version)}</h2><p class="note">${escape(own.released)} <time datetime="${date}">${new Date(date).toLocaleDateString(lang, { dateStyle: 'long', timeZone: 'UTC' })}</time></p>${list(notes.map(note => note[lang]))}</section>`).join('')
      : `<section class="release"><h2 id="next">${escape(own.open)}</h2><p>${escape(own.none)}</p><p>${md(own.notes)}</p></section>`}</article></div>`,
    docs: () => `<div class="wrap"><article class="prose wide">${head()}<ul class="guides">${docs.map(name => `<li>${link(name, escape(t[name].title))}<p>${escape(t[name].description)}</p></li>`).join('')}</ul></article></div>`,
  }
  const guide = () => {
    const next = docs[docs.indexOf(page) + 1]
    const all = `<nav aria-label="${escape(ui.docsNav)}"><p>${link('docs', escape(ui.docsNav))}</p><ul>${docs.map(name => `<li>${link(name, escape(t[name].title), name === page ? ' aria-current="page"' : '')}</li>`).join('')}</ul></nav>`
    return `${long(own.blocks, all)}${next ? `<p class="next">${escape(ui.next)}: ${link(next, escape(t[next].title))}</p>` : ''}</article></div>`
  }
  function form() {
    const { form: f } = own
    const field = (name, label, input) => `<p><label for="${name}">${escape(label)}</label>${input}</p>`
    const line = (name, label, type, complete) => field(name, label, `<input id="${name}" name="${name}" type="${type}" autocomplete="${complete}" maxlength="200" required>`)
    return `<h2 id="form">${escape(f.title)}</h2><form method="post" action="${escape(config.inquiryUrl)}" accept-charset="utf-8" aria-describedby="form-note"><p class="note">${escape(f.all)}</p>
<input type="hidden" name="language" value="${lang}">
${line('company', f.company, 'text', 'organization')}${line('name', f.name, 'text', 'name')}${line('email', f.email, 'email', 'email')}
${field('team', f.team, `<select id="team" name="team" required><option value="">${escape(f.choose)}</option>${f.teams.map((label, at) => `<option value="${['1-10', '11-50', '51-250', '251+'][at]}">${escape(label)}</option>`).join('')}</select>`)}
${field('message', f.message, '<textarea id="message" name="message" rows="6" maxlength="4000" required></textarea>')}
<p class="trap" aria-hidden="true"><label for="website">${escape(f.trap)}</label><input id="website" name="website" type="text" tabindex="-1" autocomplete="off"></p>
<p class="note" id="form-note">${escape(fill(f.note, { host: new URL(config.inquiryUrl).host }))}</p>
<p><button class="button">${escape(f.send)}</button></p></form>`
  }

  const other = languages.find(code => code !== lang), special = page === 'thanks' || page === 'missing'
  const address = (code, name = page) => (config.baseUrl || root) + folderOf(name, code)
  const title = page === 'home' ? own.title : `${own.title}${own.title.includes('Solum') ? '' : ' · Solum'}`
  const nav = ['download', 'privacy', 'docs', 'companies'], current = name => (name === page || name === 'docs' && page.startsWith('docs/') ? ' aria-current="page"' : '')
  const links = names => names.map(name => `<li>${link(name, escape(ui.links[name]), current(name))}</li>`).join('')
  // The answer to the form leads back to this site, and some browsers check that step too.
  const allow = config.inquiryUrl && page === 'companies' ? `'self' ${new URL(config.inquiryUrl).origin}` : "'none'"
  const facts = page === 'home' && {
    '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'Solum', description: own.description, applicationCategory: 'UtilitiesApplication',
    operatingSystem: config.downloads.length ? [...new Set(config.downloads.map(({ system }) => systemNames[system].split(' ')[0]))].join(', ') : 'macOS',
    inLanguage: ['en', 'ko', 'ja'], author: { '@type': 'Person', name: 'Hyungchul Choi', url: GITHUB },
    ...(config.baseUrl && { url: address(lang), license: address(lang, 'license') }),
    // Nobody can get it before there is a file, so there is no offer and no version until then.
    ...(config.downloads.length ? { softwareVersion: config.version, offers: { '@type': 'Offer', price: 0, priceCurrency: 'USD', description: t.download.lead } } : { creativeWorkStatus: 'In development' }),
  }
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action ${allow}; base-uri 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<meta name="description" content="${escape(own.description)}">
${!config.live || special ? '<meta name="robots" content="noindex">\n' : ''}<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#FAF9F6" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#18181A" media="(prefers-color-scheme: dark)">
${special ? '' : `${config.baseUrl ? `<link rel="canonical" href="${escape(address(lang))}">\n` : ''}${languages.map(code => `<link rel="alternate" hreflang="${code}" href="${escape(address(code))}">`).join('')}<link rel="alternate" hreflang="x-default" href="${escape(address('en'))}">
`}<meta property="og:type" content="website"><meta property="og:site_name" content="Solum"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(own.description)}"><meta property="og:locale" content="${{ en: 'en_US', ko: 'ko_KR' }[lang]}">
${config.baseUrl ? `<meta property="og:url" content="${escape(address(lang))}"><meta property="og:image" content="${escape(config.baseUrl)}assets/card-${lang}.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${escape(ui.tagline)}"><meta name="twitter:card" content="summary_large_image">\n` : ''}<link rel="icon" type="image/svg+xml" href="${root}assets/favicon.svg">
<link rel="preload" as="font" type="font/woff2" href="${root}assets/InterVariable.woff2" crossorigin>
<link rel="stylesheet" href="${root}assets/style.css">
${facts ? `<script type="application/ld+json">${JSON.stringify(facts).replaceAll('<', '\\u003c')}</script>\n` : ''}</head>
<body class="page-${page.replace('/', '-')}">
<a class="skip" href="#content">${escape(ui.skip)}</a>
<header class="top">${config.live ? '' : `<p class="draft">${escape(ui.draft)}</p>`}<div class="wrap">
<a class="brand" href="${to('home')}" aria-label="${escape(ui.home)}">${mark(22)}<span>Solum</span></a>
<nav class="wide-nav" aria-label="${escape(ui.nav)}"><ul>${links(nav)}</ul></nav>
<a class="language" href="${special ? to('home', other) : to(page, other)}" lang="${other}" hreflang="${other}">${escape(ui.other)}</a>
<details class="small-nav"><summary>${escape(ui.menu)}</summary><nav aria-label="${escape(ui.nav)}"><ul>${links([...nav, 'changelog'])}</ul></nav></details>
</div></header>
<main id="content" tabindex="-1">${(main[page] ?? guide)()}</main>
<footer class="bottom"><div class="wrap"><p class="brand">${mark(28)}<span>${escape(ui.tagline)}</span></p>
<nav aria-label="${escape(ui.footer)}"><ul>${links([...nav, 'license', 'changelog'])}<li><a href="${GITHUB}">@hyungchulc</a></li>${config.contactEmail ? `<li><a href="mailto:${escape(config.contactEmail)}">${escape(ui.contact)}</a></li>` : ''}</ul></nav>
<p class="copyright">© ${escape(/Copyright \(c\) (.+?)\./.exec(license)[1])}</p></div></footer>
</body>
</html>
`
}
