/// <reference types="vite/client" />
// The notice list made from the lock files when Solum is built (#953). It is bundled into the app as text and
// read here, so the page needs no network and the file does not become a type of its own in the compiler.
import raw from './generated/third-party-notices.json?raw'

export interface NoticeComponent {
  name: string
  version: string
  licence: string
  /** The key of its text in `texts`. */
  text: string
  file?: string
}
export interface NoticeGroup {
  id: string
  components: NoticeComponent[]
}
export interface ThirdPartyNotices {
  schema: number
  generatedFrom: string[]
  texts: Record<string, string>
  groups: NoticeGroup[]
}

export const thirdPartyNotices = JSON.parse(raw) as ThirdPartyNotices
