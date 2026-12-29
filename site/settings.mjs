// What the owner decides, checked before anything is written. A typing mistake must stop the build and not end up on a page.
const EMPTY = { live: false, baseUrl: '', version: '', downloads: [], inquiryUrl: '', contactEmail: '', blockedCrawlers: [] }
const SYSTEMS = ['macos-arm64', 'macos-x64', 'windows-x64', 'windows-arm64', 'linux-x64', 'linux-arm64']
export const systemNames = { 'macos-arm64': 'macOS (Apple silicon)', 'macos-x64': 'macOS (Intel)', 'windows-x64': 'Windows (x64)', 'windows-arm64': 'Windows (ARM64)', 'linux-x64': 'Linux (x64)', 'linux-arm64': 'Linux (ARM64)' }

const need = (ok, what) => { if (!ok) throw new Error(what) }
const text = value => typeof value === 'string' && value.trim() !== ''
function https(value, name) {
  need(text(value) && URL.canParse(value), `${name} has to be a whole https address.`)
  const url = new URL(value)
  need(url.protocol === 'https:' && !url.username && !url.password && !url.hash, `${name} has to be a whole https address.`)
  return url
}
const both = (value, name) => need(text(value?.en) && text(value?.ko), `${name} needs a text in "en" and "ko".`)
const only = (value, keys, name) => { for (const key of Object.keys(value)) need(keys.includes(key), `${name} has "${key}", which nothing reads.`) }

export function checkConfig(given) {
  only(given, Object.keys(EMPTY), 'config.json')
  const config = { ...EMPTY, ...given }
  need(typeof config.live === 'boolean', '"live" has to be true or false.')
  if (config.baseUrl) {
    const url = https(config.baseUrl, '"baseUrl"')
    need(!url.search, '"baseUrl" cannot have a query.')
    config.baseUrl = url.href.replace(/\/*$/, '/')
  }
  // Search engines would index pages that cannot say where they are.
  need(!config.live || config.baseUrl, 'A live site needs its "baseUrl".')
  if (config.inquiryUrl) https(config.inquiryUrl, '"inquiryUrl"')
  if (config.contactEmail) need(/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(config.contactEmail), '"contactEmail" is no email address.')
  need(Array.isArray(config.blockedCrawlers) && config.blockedCrawlers.every(name => /^[\w.-]+$/.test(name)), '"blockedCrawlers" has to be a list of names from the documentation of the crawlers.')
  need(Array.isArray(config.downloads), '"downloads" has to be a list.')
  need(!config.downloads.length || /^\d+\.\d+\.\d+/.test(config.version), 'With "downloads", "version" has to be a version such as 1.0.0.')
  for (const file of config.downloads) {
    only(file, ['system', 'url', 'bytes', 'sha256'], 'A download')
    need(SYSTEMS.includes(file.system), `A download needs a "system" of ${SYSTEMS.join(', ')}.`)
    https(file.url, `The "url" for ${file.system}`)
    need(Number.isSafeInteger(file.bytes) && file.bytes > 0, `The download for ${file.system} needs its size in "bytes".`)
    need(/^[0-9a-f]{64}$/.test(file.sha256), `The download for ${file.system} needs its "sha256".`)
  }
  need(new Set(config.downloads.map(({ system }) => system)).size === config.downloads.length, 'Two downloads are for the same system.')
  return config
}

/** The one list of what Solum collects. It has to name exactly what the app sends, so it is empty while the app sends nothing. */
export function checkTelemetry(telemetry) {
  need(Array.isArray(telemetry?.fields), 'telemetry.json needs a list "fields".')
  for (const field of telemetry.fields) {
    only(field, ['name', 'example', 'why'], 'A field')
    need(text(field.name) && text(field.example), 'A field needs a "name" and an "example".')
    both(field.why, `"why" of ${field.name}`)
  }
  return telemetry
}

/** Newest first. */
export function checkReleases(releases) {
  need(Array.isArray(releases), 'releases.json has to be a list.')
  for (const { version, date, notes } of releases) {
    need(/^\d+\.\d+\.\d+/.test(version), 'A release needs a "version" such as 1.0.0.')
    need(/^\d{4}-\d\d-\d\d$/.test(date) && !Number.isNaN(Date.parse(date)), `Release ${version} needs a "date" such as 2027-01-31.`)
    need(Array.isArray(notes) && notes.length, `Release ${version} needs "notes".`)
    notes.forEach(note => both(note, `A note of ${version}`))
  }
  return releases
}
