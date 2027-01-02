# Program logos and names (#946)

Setup, Settings and every model picker name the AI programs that Solum can use. This file records, for each maker,
where a logo came from, when it was read, which rule applies, and why a maker has no logo, so that a plain letter and the
name are shown.
The one catalogue in the app is `apps/desktop/src/components/ProgramBrand.tsx`; a logo is the maker's own file,
unused for anything else than naming that maker's program, and it is not changed.

Read on 2027-01-01 (Asia/Seoul). The files are kept byte for byte as they came from the maker, under
`apps/desktop/src/assets/program-logos/`. Light and dark are the two files of the same mark, and the stylesheet shows
the one for the appearance that is on (`data-theme="light"` or `"dark"`). No picture is loaded from the network:
the window's Content Security Policy allows only `img-src 'self' data:`.

## Makers with an official logo

### OpenAI — Codex, OpenAI API

- Source: <https://openai.com/brand/> (the download links `OpenAI-logos.zip` on `assets.ctfassets.net`), downloaded
  2027-01-01.
- Files: `openai/OAI_OpenAI-Blossom_Black.svg` (light background) and `openai/OAI_OpenAI-Blossom_White.svg`
  (dark background), both from `OpenAI-logos/SVGs/` in the zip, unchanged.
- Rule (read on the same page): "Do use the logo exactly as provided and acknowledge that it belongs to OpenAI";
  "You may not alter the OpenAI trademarks in any manner"; "You may not use the OpenAI trademarks in any manner
  that implies sponsorship or endorsement by OpenAI"; "Do use the logo only when it directly relates to OpenAI
  services"; "The required clear space is built into every logo file. Do not remove or crop it."
- How Solum uses it: the Blossom alone, which the page says "can be used on its own in contexts that call for a
  standalone symbol", to name Codex (a program of OpenAI) and the OpenAI API. It is never placed in a title, name or
  badge of Solum, and nothing suggests a partnership with OpenAI.

### Google Antigravity — Antigravity

- Source: <https://antigravity.google/press/> ("Press assets"), downloaded 2027-01-01.
- Files: `antigravity/antigravity-symbol-one-color.svg` (light background) and
  `antigravity/antigravity-symbol-one-color-reverse.svg` (dark background), the "Icon - one color" and "Icon - white"
  files of the press page, unchanged.
- Rule: the page offers these press assets to name Google Antigravity, with a lockup, wordmark and symbol. Its
  "Open in Antigravity" button examples show the mark used by other projects to say they work with Antigravity. Solum
  uses the symbol only to name the program, unchanged, and implies no endorsement by Google.

### xAI (SpaceX Super Intelligence) — Grok CLI, Grok Build, xAI API

- Source: <https://spacexsi.com/brand>, which is the brand page that xAI's page points to (read 2027-01-01); the
  logo archive is <https://spacexsi.com/images/brand/spacex-logos-svg.zip>, downloaded 2027-01-01.
- Files: `spacexsi/spacex-symbol-black.svg` (light background) and `spacexsi/spacex-symbol-white.svg` (dark
  background), unchanged.
- Rule: "Use our Marks only to accurately refer to us or our services"; "only use our logos exactly as provided ...
  without any alteration or adjustment"; do not use them in any app title, domain name or product name, or in a way
  that implies endorsement, approval or sponsorship. The page says "Both come in black, for light backgrounds, and in
  white, for dark ones. Use the files as they are."
- How Solum uses it: the symbol only to name Grok CLI, Grok Build and the xAI API, unchanged.

### OpenCode — OpenCode

- Source: <https://opencode.ai/brand> ("Brand guidelines"), downloaded 2027-01-01.
- Files: `opencode/opencode-logo-light.svg` (dark ink for light backgrounds) and `opencode/opencode-logo-dark.svg`
  (light ink for dark backgrounds), from `/brand/files/`, unchanged.
- Rule: "Use the light versions on light backgrounds and the dark versions on dark backgrounds. The logo and the
  wordmark are separate, so use one or the other, never both together"; do not recolor, stretch or add shadows; the
  logo is at least 16 × 20 px; "OpenCode and the OpenCode logo are trademarks of Anomaly. Do not use them to suggest
  that Anomaly endorses or sponsors you, in your product or company name, or on merchandise without permission."
- How Solum uses it: the logo alone to name OpenCode, on the appearance's matching file, at 20 px or more, nothing added.

## One size for all

`ProgramMark` in `ProgramBrand.tsx` is the one component that draws a logo. Its place is a square of at least 20 px, which is
what the rule of OpenCode needs. The files have margins of different widths around the mark, so the same size of file would
show marks of different sizes: each logo has a `scale` with which its whole file is drawn, and the mark then fills the place
as far as the others do. The file is not cut and not changed, and its clear space reaches over the place, where nothing else
stands.

## Makers without a logo: a plain letter

The first letter of the name stands in the place of the logo, in the text color of the app on a quiet square, so that the
names of a list begin at one line. It is a letter of Solum's own font and imitates no mark.

Each reason below is also on the catalogue entry (`whyNoLogo`), and `apps/desktop/src/setupProviders.test.tsx`
fails if a maker has neither a logo file nor a reason, or if a reason is missing from this file.

- **Claude Code, Anthropic API** — Anthropic's Trademark Guidelines
  (<https://assets.claude.com/f7874b435aabdaee5f836e888b4439b9b56a934b.pdf>, effective 1 August 2024, read 2027-01-01)
  say: "You may only use our trademarks as specifically permitted by us and only in materials we approve beforehand",
  and ask inquiries to `marketing@anthropic.com`. Its press kit offers files for media, not a permission for another
  app's Setup screen. Reason in the catalogue: "Anthropic's Trademark Guidelines allow its marks only as specifically permitted and in materials approved beforehand, and name marketing@anthropic.com for that approval; until it is given, only the name is used."
- **Cursor CLI** — <https://cursor.com/brand> (read 2027-01-01) offers logos "to represent Cursor consistently and
  accurately" and says Cursor is now Grok Build; it gives no permission to place a Cursor mark inside another app.
  Reason: "cursor.com/brand offers its logos to represent Cursor itself and gives no permission to place a Cursor mark inside another app; cursor.com/brand also says Cursor is now Grok Build. Only the name is used."
- **Ollama** — Ollama has no brand page or logo licence. The only files are inside its own app bundle and in a GitHub
  issue (<https://github.com/ollama/ollama/issues/2152>, read 2027-01-01), where the question whether others may use
  them was not answered. Reason: "Ollama publishes no brand page or licence for its logo; the only files are inside its own app and a GitHub issue. Only the name is used."
- **Apple Intelligence** — Apple's Guidelines for Using Apple Trademarks and Copyrights
  (<https://www.apple.com/legal/intellectual-property/guidelinesfor3rdparties.html>, read 2027-01-01) say the Apple
  Logo may be used "except pursuant to an express written trademark license from Apple", and that "You may not use
  the Apple Logo or any other Apple-owned graphic symbol, logo, or icon on or in connection with ... products ...
  except pursuant to an express written trademark license from Apple". Reason: "Apple's Guidelines for Using Apple Trademarks and Copyrights allow the Apple logo only under an express written trademark licence and other Apple graphic symbols not at all; Apple Intelligence is named in text only."
- **Gemini API** — Google's Brand Resource Center guidance
  (<https://about.google/brand-resource-center/guidance/>, read 2027-01-01) allows referring to Google products in
  plain text, and asks for permission before Google's brand elements are used otherwise; the Gemini API has no press
  page that offers a mark. Reason: "Google's brand guidance asks for permission before its product marks are used outside plain text, and the Gemini API has no press page that offers a mark; only the name is used."
- **Solum Local** — Solum's own mark (`Mark` in `apps/desktop/src/components/ui.tsx`), not a third-party logo.

## Where the same name, logo and order are used

- Setup (`OnboardingModal.tsx`): "Your AI programs" (Claude Code, Codex, Antigravity CLI, Grok CLI, Grok Build, Cursor CLI when
  it is Cursor, OpenCode) and "On this computer".
- The menus of the chat (`HomeModelControls.tsx`): every connected program with its mark, in the order that the person has set.
- Settings → Models: "Programs that Solum may choose" (`ModelChoice.tsx`) and the programs found here (`AiProgramsPanel.tsx`), with their
  installations under "Details" (`ModelPrograms.tsx`).
- Connections: "Local agents" (`LocalAgents.tsx`).
- Without a mark, by the same names: Usage, notices, the checks of the Doctor and everything else that asks `modelName`
  (`modelChoice.ts`).
