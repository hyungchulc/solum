import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, describe, it } from 'node:test'
import { build, readSettings } from './build.mjs'
import { folderOf, languages, pages, texts } from './render.mjs'
import { serve } from './serve.mjs'
import { checkConfig, checkReleases, checkTelemetry } from './settings.mjs'

const here = dirname(fileURLToPath(import.meta.url)), repo = join(here, '..'), read = path => readFileSync(join(repo, path), 'utf8')
const work = mkdtempSync(join(tmpdir(), 'solum-site-'))
after(() => rmSync(work, { recursive: true, force: true }))

// Everything filled in, with made-up values and addresses that belong to nobody.
const BASE = 'https://solum.example/app/'
const full = {
  config: {
    live: true, baseUrl: BASE, version: '1.2.0', inquiryUrl: 'https://forms.solum.example/inquiries?from=site&x=1', contactEmail: 'license@solum.example', blockedCrawlers: ['ExampleBot'],
    downloads: [{ system: 'macos-arm64', url: 'https://files.solum.example/1.2.0/solum.dmg', bytes: 48_200_000, sha256: 'ab12'.repeat(16) }, { system: 'windows-x64', url: 'https://files.solum.example/1.2.0/solum.msi', bytes: 50_000_000, sha256: 'cd34'.repeat(16) }],
  },
  telemetry: { fields: [{ name: 'version', example: '1.2.0 <b>', why: { en: 'To know what to fix.', ko: '무엇을 고칠지 알기 위해.' } }] },
  releases: [{ version: '1.2.0', date: '2027-01-31', notes: [{ en: 'A note & more.', ko: '메모와 그 밖의 것.' }] }],
}
const empty = { config: {}, telemetry: { fields: [] }, releases: [] }
const sites = { draft: build(join(work, 'draft'), empty), full: build(join(work, 'full'), full) }

const files = folder => readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
const html = folder => files(folder).filter(file => file.endsWith('.html')).map(file => ({ file, name: relative(folder, file), text: readFileSync(file, 'utf8') }))
const pageOf = (site, page, lang) => readFileSync(join(sites[site], folderOf(page, lang), 'index.html'), 'utf8')
const attributes = (text, name) => [...text.matchAll(new RegExp(`\\s${name}="([^"]*)"`, 'g'))].map(([, value]) => value.replaceAll('&amp;', '&'))
const each = check => { for (const [site, folder] of Object.entries(sites)) for (const page of html(folder)) check(page, site, folder) }

describe('the pages', () => {
  it('exist in both languages', () => {
    for (const site of Object.keys(sites)) for (const page of pages) for (const lang of languages) {
      const text = pageOf(site, page, lang)
      assert.match(text, new RegExp(`<html lang="${lang}">`))
      assert.equal(text.match(/<h1>/g).length, 1, `${site} ${page} ${lang}`)
    }
    for (const folder of Object.values(sites)) for (const name of ['404.html', 'ko/404.html', 'robots.txt', 'llms.txt']) assert.ok(existsSync(join(folder, name)), name)
  })

  it('have the same structure in both languages', () => {
    const shape = text => [...text.matchAll(/<(\/?[a-z][a-z0-9]*)|\sid="([^"]+)"/g)].map(([, tag, id]) => tag ?? '#' + id)
    for (const site of Object.keys(sites)) for (const page of pages) assert.deepEqual(shape(pageOf(site, page, 'ko')).filter(part => part !== 'strong' && part !== '/strong'), shape(pageOf(site, page, 'en')).filter(part => part !== 'strong' && part !== '/strong'), `${site} ${page}`)
    const keys = value => Array.isArray(value) ? value.map(keys) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, keys(inner)])) : typeof value
    assert.deepEqual(keys(texts.ko), keys(texts.en))
  })

  it('leave no text empty or in the wrong language', () => {
    each(({ name, text }) => assert.doesNotMatch(text, /undefined|\[object|\{\w+\}(?![^<]*<\/script>)|NaN/, name))
    const all = value => typeof value === 'string' ? [value] : Object.values(value ?? {}).flatMap(all)
    assert.ok(all(texts.en).every(text => text.trim()) && all(texts.ko).every(text => text.trim()))
    for (const text of all(texts.en)) if (text !== '한국어') assert.doesNotMatch(text, /[가-힣]/)
    // Names, IDs and addresses stay as they are.
    for (const text of all(texts.ko)) if (text.length > 30) assert.match(text, /[가-힣]/)
  })

  it('are well formed: each element is closed, and no id is there twice', () => {
    const alone = new Set(['meta', 'link', 'img', 'input', 'source', 'path', 'br'])
    each(({ name, text }) => {
      const open = []
      for (const [, end, tag] of text.replace(/<!doctype html>/, '').replace(/<script[^]*?<\/script>/g, '').matchAll(/<(\/?)([a-z][a-z0-9]*)\b[^>]*>/g)) {
        if (alone.has(tag)) continue
        if (end) assert.equal(open.pop(), tag, `${name}: </${tag}>`)
        else open.push(tag)
      }
      assert.deepEqual(open, [], name)
      const ids = attributes(text, 'id')
      assert.equal(new Set(ids).size, ids.length, name)
    })
  })
})

describe('links', () => {
  it('lead to a page, a part or a file that is there', () => {
    each(({ file, name, text }, site, folder) => {
      for (const target of [...attributes(text, 'href'), ...attributes(text, 'src'), ...attributes(text, 'srcset')]) {
        if (/^(mailto:|https:)/.test(target) && !target.startsWith(BASE)) continue
        const own = target.startsWith(BASE) ? '/' + target.slice(BASE.length) : name.endsWith('404.html') && site === 'full' ? target.replace('/app/', '/') : target
        const [path, part] = own.split('#')
        const place = path.startsWith('/') ? join(folder, path) : path ? resolve(dirname(file), path) : file
        const found = place.endsWith('.html') || /\.\w+$/.test(place) ? place : join(place, 'index.html')
        assert.ok(existsSync(found), `${site} ${name}: ${target}`)
        if (part) assert.ok(attributes(readFileSync(found, 'utf8'), 'id').includes(part), `${site} ${name}: ${target}`)
      }
    })
  })

  it('go to nothing outside but GitHub and what the settings name', () => {
    const known = { draft: ['https://github.com/hyungchulc'], full: ['https://github.com/hyungchulc', full.config.inquiryUrl, ...full.config.downloads.map(({ url }) => url)] }
    each(({ name, text }, site) => {
      for (const target of [...attributes(text, 'href'), ...attributes(text, 'action')]) if (target.startsWith('http') && !target.startsWith(BASE)) assert.ok(known[site].includes(target), `${name}: ${target}`)
    })
  })

  it('switch the language and keep the page', () => {
    for (const page of pages) for (const [lang, other] of [['en', 'ko'], ['ko', 'en']]) {
      const target = /<a class="language" href="([^"]+)" lang="(\w+)"/.exec(pageOf('draft', page, lang))
      assert.equal(target[2], other)
      assert.equal(join(folderOf(page, lang), target[1]).replace(/^\.\/$/, ''), folderOf(page, other), page)
    }
  })
})

describe('privacy of the visitor', () => {
  it('loads nothing from elsewhere, and has no script, style, cookie or frame of its own', () => {
    each(({ name, text }) => {
      for (const target of [...attributes(text, 'src'), ...attributes(text, 'srcset'), ...[...text.matchAll(/<link rel="(?:stylesheet|icon|preload)"[^>]*href="([^"]+)"/g)].map(([, href]) => href)]) assert.doesNotMatch(target, /^(\w+:)?\/\//, name)
      assert.doesNotMatch(text, /<(iframe|object|embed|video|audio|base)\b|\son\w+="|\sstyle="|<style|http-equiv="refresh"|javascript:/i, name)
      for (const [, more] of text.matchAll(/<script([^>]*)>/g)) assert.equal(more, ' type="application/ld+json"', name)
      assert.match(text, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action ('none'|'self' https:\/\/forms\.solum\.example); base-uri 'none'">/, name)
    })
    for (const folder of Object.values(sites)) {
      assert.ok(files(folder).every(file => !/\.m?js$/.test(file)))
      const css = readFileSync(join(folder, 'assets/style.css'), 'utf8')
      assert.doesNotMatch(css, /@import|https?:/)
      for (const [, name] of css.matchAll(/url\("([^"]+)"\)/g)) assert.ok(existsSync(join(folder, 'assets', name)), name)
      assert.match(readFileSync(join(folder, 'assets/OFL-Inter.txt'), 'utf8'), /SIL OPEN FONT LICENSE/i)
    }
  })

  it('has no email address that is not in the settings', () => {
    for (const file of [...files(sites.draft), ...files(here).filter(file => !file.startsWith(join(here, 'dist')) && file !== fileURLToPath(import.meta.url))]) {
      if (/\.(webp|png|woff2)$/.test(file) || file.endsWith('OFL-Inter.txt')) continue
      assert.doesNotMatch(readFileSync(file, 'utf8'), /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, file)
    }
  })
})

describe('the draft', () => {
  it('is what is in the repository, says so on every page, and asks crawlers to stay away', () => {
    assert.equal(readSettings().config.live, false)
    for (const { name, text } of html(sites.draft)) {
      assert.match(text, /<meta name="robots" content="noindex">/, name)
      assert.match(text, /<p class="draft">/, name)
      assert.doesNotMatch(text, /rel="canonical"|og:url|og:image/, name)
    }
    assert.equal(readFileSync(join(sites.draft, 'robots.txt'), 'utf8'), 'User-agent: *\nDisallow: /\n')
    assert.ok(!existsSync(join(sites.draft, 'sitemap.xml')))
    assert.match(readFileSync(join(sites.draft, 'llms.txt'), 'utf8'), /draft/)
  })

  it('offers nothing that is not there', () => {
    for (const lang of languages) {
      const download = pageOf('draft', 'download', lang), companies = pageOf('draft', 'companies', lang), home = pageOf('draft', 'home', lang)
      assert.doesNotMatch(download, /class="button"/)
      assert.ok(download.includes(texts[lang].download.none[0]))
      assert.doesNotMatch(companies, /<form|<input|mailto:/)
      assert.match(companies, /https:\/\/github\.com\/hyungchulc/)
      assert.ok(home.includes(texts[lang].home.soon) && !home.includes(texts[lang].home.get))
      assert.ok(!existsSync(join(sites.draft, folderOf('thanks', lang))))
      const facts = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(home)[1])
      assert.equal(facts['@type'], 'SoftwareApplication')
      assert.ok(!('offers' in facts) && !('softwareVersion' in facts) && !('aggregateRating' in facts))
    }
  })
})

describe('with everything filled in', () => {
  it('can be found: canonical links, languages and a sitemap with every page', () => {
    const sitemap = readFileSync(join(sites.full, 'sitemap.xml'), 'utf8'), places = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, place]) => place)
    assert.match(sitemap, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9"/)
    assert.deepEqual(places.toSorted(), pages.flatMap(page => languages.map(lang => BASE + folderOf(page, lang))).toSorted())
    assert.equal(sitemap.match(/<url>/g).length, sitemap.match(/<\/url>/g).length)
    for (const page of pages) for (const lang of languages) {
      const text = pageOf('full', page, lang)
      assert.ok(text.includes(`<link rel="canonical" href="${BASE}${folderOf(page, lang)}">`))
      for (const other of languages) assert.ok(text.includes(`hreflang="${other}" href="${BASE}${folderOf(page, other)}"`))
      assert.doesNotMatch(text, /noindex|class="draft"/)
    }
    assert.match(readFileSync(join(sites.full, 'robots.txt'), 'utf8'), /Allow: \/\n\nUser-agent: ExampleBot\nDisallow: \/\n\nSitemap: https:\/\/solum\.example\/app\/sitemap\.xml/)
    assert.match(readFileSync(join(sites.full, '404.html'), 'utf8'), /noindex[^]*href="\/app\/assets\/style\.css"/)
  })

  it('has the downloads with size and checksum', () => {
    for (const lang of languages) {
      const text = pageOf('full', 'download', lang)
      for (const { url, sha256 } of full.config.downloads) assert.ok(text.includes(`<a class="button" href="${url}">`) && text.includes(sha256))
      assert.ok(text.includes('48.2 MB') && !text.includes(texts[lang].download.none[0]))
      assert.ok(pageOf('full', 'home', lang).includes(texts[lang].home.get))
      assert.equal(JSON.parse(/ld\+json">(.*?)<\/script>/.exec(pageOf('full', 'home', lang))[1]).operatingSystem, 'macOS, Windows')
    }
  })

  it('has a form that needs no script, names who gets the answers, and has a trap for programs', () => {
    for (const lang of languages) {
      const text = pageOf('full', 'companies', lang)
      assert.match(text, /<form method="post" action="https:\/\/forms\.solum\.example\/inquiries\?from=site&amp;x=1"/)
      assert.match(text, /form-action 'self' https:\/\/forms\.solum\.example;/)
      assert.ok(text.includes('forms.solum.example') && text.includes('mailto:license@solum.example'))
      for (const name of ['company', 'name', 'email', 'team', 'message', 'website']) assert.match(text, new RegExp(`<label for="${name}">[^<]+</label><(input|select|textarea) id="${name}" name="${name}"`))
      assert.match(text, /aria-hidden="true"><label for="website">[^<]+<\/label><input id="website" name="website" type="text" tabindex="-1" autocomplete="off">/)
      assert.match(pageOf('full', 'thanks', lang), /noindex/)
    }
  })

  it('lists the fields of the telemetry and the releases', () => {
    for (const lang of languages) {
      const text = pageOf('full', 'privacy', lang)
      assert.ok(text.includes('<code>version</code>') && text.includes('1.2.0 &lt;b&gt;') && text.includes(full.telemetry.fields[0].why[lang]))
      assert.ok(!text.includes(texts[lang].privacy.empty[0]))
      assert.match(pageOf('full', 'changelog', lang), /<h2 id="v1\.2\.0">1\.2\.0<\/h2>/)
    }
  })
})

describe('the settings', () => {
  it('refuse what would end up wrong on a page', () => {
    const [file] = full.config.downloads
    for (const wrong of [
      { live: true }, { live: 'yes' }, { baseUrl: 'http://solum.example' }, { baseUrl: 'solum.example' }, { inquiryUrl: 'javascript:alert(1)' }, { inquiryUrl: 'https://user:secret@forms.example/' },
      { contactEmail: 'nobody' }, { contactEmail: 'a@b.example"><b>' }, { downloads: [file] }, { version: '1.0.0', downloads: [{ ...file, url: 'http://files.example/x' }] }, { version: '1.0.0', downloads: [{ ...file, sha256: 'short' }] },
      { version: '1.0.0', downloads: [{ ...file, system: 'amiga' }] }, { version: '1.0.0', downloads: [file, file] }, { blockedCrawlers: ['a\nAllow: /'] }, { inquiryURL: 'https://forms.example/' },
    ]) assert.throws(() => checkConfig(wrong), JSON.stringify(wrong))
    assert.throws(() => checkTelemetry({ fields: [{ name: 'version', example: '1', why: { en: 'Only English' } }] }))
    assert.throws(() => checkReleases([{ version: '1.0.0', date: '2027-13-01', notes: [{ en: 'a', ko: 'b' }] }]))
  })

  it('keep the site from before when a build fails, and never empty another folder', () => {
    const out = join(work, 'again'), other = join(work, 'other')
    build(out, empty)
    assert.throws(() => build(out, { config: { live: true } }))
    assert.ok(existsSync(join(out, 'index.html')))
    build(out, empty)
    mkdirSync(other); writeFileSync(join(other, 'mine.txt'), 'mine')
    assert.throws(() => build(other, empty), /other files/)
    assert.equal(readFileSync(join(other, 'mine.txt'), 'utf8'), 'mine')
    assert.deepEqual(readdirSync(work).toSorted(), ['again', 'draft', 'full', 'other'])
  })
})

describe('what the site says', () => {
  const said = (site, lang) => pages.map(page => pageOf(site, page, lang).replace(/<pre class="license"[^]*?<\/pre>/, ''))

  it('never calls Solum open source, outside of the license text that denies it', () => {
    for (const site of Object.keys(sites)) for (const lang of languages) for (const text of said(site, lang)) assert.doesNotMatch(text, /open[\s-]?source|free software|오픈\s?소스|공개\s?소스|자유 소프트웨어/i)
    for (const folder of Object.values(sites)) assert.doesNotMatch(readFileSync(join(folder, 'llms.txt'), 'utf8'), /open[\s-]?source/i)
  })

  it('shows the license as it is', () => {
    for (const lang of languages) {
      const shown = /<pre class="license"[^>]*>([^]*?)<\/pre>/.exec(pageOf('draft', 'license', lang))[1].replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
      assert.equal(shown, read('LICENSE'))
    }
  })

  // The next ones fail when the app changes, so that somebody reads the page again.
  it('says about the app what its code and its documents say', () => {
    const settings = read('packages/core/src/settings/settings.ts'), security = read('docs/security.md')
    assert.match(security, /Solum has no telemetry and sends no report/, 'Fill in telemetry.json, and read privacy, home and llms.txt again.')
    assert.match(security, /The database is not encrypted/, 'Read "Limits you should know" and the questions again.')
    assert.match(settings, /routingMode: "manual", defaultProvider: "solum-local"/, 'Read "In short" on the privacy page again.')
    assert.match(settings, /keepSentText: false, sentRetentionDays: 30/, 'Read "The list" on the privacy page again.')
    assert.match(settings, /dataRetentionDays: 0, soundRetentionDays: 0, trashRetentionDays: 0/, 'Read "What is kept" in the guide again.')
    assert.match(read('packages/daemon/src/app.ts'), /memoryHub\.search\(message, \{ limit: 5 \}\)/, 'Read "What each service receives" again.')
    assert.match(read('packages/core/src/languages.ts'), /LANGUAGES = \["en", "ko", "ja"\]/)
  })

  it('names buttons and views as the app does', () => {
    // Names that are not texts of the app.
    const others = new Set(['LLM Wiki', 'Memory Forest', 'A folder of Markdown notes', '마크다운 메모 폴더', 'A backup is not encrypted.', '백업은 암호화되지 않습니다.'])
    for (const lang of languages) {
      const catalog = read(`apps/desktop/src/i18n/locales/${lang}.ts`)
      for (const page of pages.filter(name => name.startsWith('docs/'))) for (const [, words] of JSON.stringify(texts[lang][page].blocks).matchAll(/\*\*([^*]+)\*\*/g)) {
        if (others.has(words)) continue
        // One name can have a comma in it. Otherwise it is a way through the app: "Settings, Models".
        for (const name of catalog.includes(`: "${words}"`) ? [words] : words.split(', ')) assert.ok(catalog.includes(`: "${name}"`), `${lang} ${page}: ${name}`)
      }
    }
  })
})

describe('the look', () => {
  const css = readFileSync(join(here, 'style.css'), 'utf8')
  const tokens = text => Object.fromEntries([...text.matchAll(/--([\w-]+): (#[0-9A-F]{6});/gi)].map(([, name, value]) => [name, value]))
  const light = tokens(/:root \{([^]*?)\n\}/.exec(css)[1]), dark = { ...light, ...tokens(/prefers-color-scheme: dark\) \{\n  :root \{([^]*?)\n  \}/.exec(css)[1]) }
  const luminance = color => [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16) / 255).map(part => part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4).reduce((sum, part, at) => sum + part * [0.2126, 0.7152, 0.0722][at], 0)
  const contrast = (one, two) => { const [high, low] = [luminance(one), luminance(two)].toSorted((a, b) => b - a); return (high + 0.05) / (low + 0.05) }

  it('has enough contrast for every text on every ground, light and dark', () => {
    assert.equal(contrast('#000000', '#FFFFFF').toFixed(0), '21')
    for (const [name, look] of Object.entries({ light, dark })) {
      for (const ground of ['canvas', 'layer-1', 'layer-2', 'layer-3', 'elevated']) for (const text of ['label', 'muted', 'link']) {
        const found = contrast(look[text], look[ground])
        assert.ok(found >= 4.5, `${name}: ${text} on ${ground} is ${found.toFixed(2)}`)
      }
      for (const [text, ground] of [['button-label', 'button'], ['button-label', 'button-hover'], ['deep-label', 'deep'], ['deep-muted', 'deep']]) assert.ok(contrast(look[text], look[ground]) >= 4.5, `${name}: ${text} on ${ground}`)
      for (const ground of ['canvas', 'layer-1', 'layer-2', 'layer-3', 'elevated']) for (const mark of ['focus']) assert.ok(contrast(look[mark], look[ground]) >= 3, `${name}: ${mark} on ${ground}`)
    }
  })

  it('has a text for every picture, a way past the menu, and landmarks', () => {
    each(({ name, text }) => {
      for (const [picture] of text.matchAll(/<img[^>]*>/g)) assert.match(picture, /alt="[^"]{20,}" width="\d+" height="\d+"/, name)
      assert.match(text, /<a class="skip" href="#content">[^]*<header class="top">[^]*<main id="content" tabindex="-1">[^]*<footer/, name)
      const levels = [...text.matchAll(/<h([1-6])\b/g)].map(([, level]) => Number(level))
      levels.reduce((before, level) => { assert.ok(level <= before + 1, `${name}: h${before} and then h${level}`); return level }, 0)
      assert.match(text, /<title>[^<]{5,70}<\/title>\n<meta name="description" content="[^"]{10,200}">/, name)
    })
    assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{ html \{ scroll-behavior: smooth/)
  })

  it('knows the real size of its pictures', () => {
    const size = file => { const bytes = readFileSync(file); assert.equal(bytes.toString('latin1', 12, 16), 'VP8 '); return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff] }
    for (const lang of languages) for (const [, name, width, height] of pageOf('draft', 'home', lang).matchAll(/src="\.\.?\/(?:\.\.\/)?assets\/shots\/([\w-]+)\.webp"[^>]*? width="(\d+)" height="(\d+)"/g)) {
      for (const look of [name, name.replace('light', 'dark')]) assert.deepEqual(size(join(here, 'assets/shots', look + '.webp')), [Number(width), Number(height)], look)
    }
  })
})

describe('the preview', () => {
  it('shows the pages on this computer only, and nothing outside of its folder', async () => {
    const server = await serve(sites.draft), { port, address } = server.address(), get = path => fetch(`http://127.0.0.1:${port}${path}`, { redirect: 'manual' })
    try {
      assert.equal(address, '127.0.0.1')
      assert.equal((await get('/ko/privacy/')).status, 200)
      const moved = await get('/privacy')
      assert.deepEqual([moved.status, moved.headers.get('location')], [301, '/privacy/'])
      const missing = await get('/ko/nothing')
      assert.equal(missing.status, 404)
      assert.match(await missing.text(), /<html lang="ko">/)
      for (const path of ['/..%2f..%2fetc%2fpasswd', '/%2e%2e/%2e%2e/etc/passwd', '/%00', '/%']) assert.ok([400, 404].includes((await get(path)).status), path)
      assert.equal((await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' })).status, 405)
    } finally { server.close(); server.closeAllConnections() }
  })
})
