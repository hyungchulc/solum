# Solum Design System (Apple HIG for macOS)

Solum is a native macOS-first Agent OS workspace. Its visual language follows **Apple Human Interface Guidelines (macOS)** — prioritizing content over chrome, calm visual hierarchy, semantic system colors, translucent window materials, and progressive disclosure so users never see raw plumbing unless they open it.

---

## 1. Core Principles

1. **Content over chrome:** Keep toolbars thin, sidebars calm, and cards crisp. Remove decorative borders, gradients, and debug clutter. What lies over a picture of the screen, as in the Timeline, takes no room from it and has no panel: small groups stand on a layer that goes from clear to calm, so that they are readable on any picture.
2. **Glanceable widgets over dense lists:** Favor macOS-style summary widgets (large tabular metric + concise label + semantic status dot) over iOS inset-grouped hairline tables.
3. **Progressive disclosure:** Hide internal logs, raw provenance metadata, MCP JSON payloads, and low-level diagnostics inside collapsible `Disclosure` groups by default. Two things always stay in view: what the user approves (who wants what with which page, file or address, and what would be new or go away), and what went wrong (a failed job, an overlap, a folder that is away).
4. **Adaptive & semantic:** Never hardcode light-only or dark-only hex colors in components. Every surface, label, separator, and accent resolves through semantic CSS custom properties that adapt seamlessly between **Light** and **Dark** appearances and user-selected macOS accent colors.
5. **Respectful motion:** Short, crisp transitions (`150ms–200ms cubic-bezier(0.2, 0.8, 0.2, 1)`), disabled automatically when `prefers-reduced-motion: reduce` is active.

---

## 2. Window & 3-Pane Layout (macOS)

Solum uses the canonical macOS 3-pane workspace geometry on an **8pt spacing grid** (`4, 8, 12, 16, 24, 32px`):

```
+-------------------+--------------------------------------+----------------------+
|  Vibrant Sidebar  |  Unified Toolbar (48px, translucent) |  Optional Inspector  |
|  (224px, toggle)  +--------------------------------------+  (292px, toggle)     |
|                   |                                      |                      |
|  [Traffic Lights] |  Content Canvas                      |  Contextual details  |
|  Workspace        |  (8pt grid, max-w-6xl, calm cards)   |  for selected item   |
|  Automation       |                                      |  or live dashboard   |
|  Footer: Theme &  |                                      |                      |
|  Accent + Status  |                                      |                      |
+-------------------+--------------------------------------+----------------------+
```

- **Tauri macOS Window:** Uses `titleBarStyle: "Overlay"` and `hiddenTitle: true` so macOS traffic lights sit cleanly inside the top of the vibrant sidebar, with `data-tauri-drag-region` on the sidebar header and unified toolbar.
- **Sidebar (`--sidebar-width: 224px`):** Translucent source-list material (`--surface-sidebar`, `backdrop-filter: blur(24px) saturate(180%)`), collapsible via toolbar button or `⌘⌥S`. Grouped sections with `10.5px` uppercase tertiary headers and `29px` source-list rows.
- **Keyboard shortcuts** are rows in `apps/desktop/src/shortcuts.ts`. A handler asks `pressed(event, id)`, and tooltips, the command palette and the list in Help show `shownKeys(id)`, so a new shortcut starts with a row there. `elsewhere` holds the keys of Windows and Linux where a Mac has others: no Windows key, and no Ctrl+Alt with a letter.
- **What a computer can do** comes from solumd (`computer` in the bootstrap) and is read with `useComputer()`. A part that is not there says so in one sentence or is not shown, and its settings are hidden and stay as they are.
- **Help** says what each view and each tab of Settings does in `apps/desktop/src/help.ts`. A change of what one does changes its topic too.
- **Unified Toolbar (`--toolbar-height: 48px`):** Translucent header material (`--surface-toolbar`), hairline bottom separator. Leading: sidebar toggle + view title + concise count/subtitle. Trailing: contextual segmented control or search, primary action button, inspector toggle (`⌘⌥I`).
- **Inspector (`--inspector-width: 292px`):** Collapsible right-hand inspector pane showing contextual properties, live generated dashboards, or metadata without cluttering the main canvas.
- **Layout tokens** live in `apps/desktop/src/index.css`: `--sidebar-width`, `--inspector-width`, `--toolbar-height`, `--radius-control` (`7px`) and `--radius-card` (`11px`).
- **Locked shell:** `html`, `body`, `#root`, and `.workspace-window` stay at the viewport height with no document scroll or rubber-band. The non-scrolling frame is fixed and clipped (with an overflow-hidden fallback); its structural wrappers cannot become scroll containers. The sidebar, content canvas, and inspector each scroll on their own (`overflow-y: auto; overscroll-behavior: none`), including at the edge: `contain` prevents chaining but permits local rubber-band. Independent dialog and overlay panes keep their own scrolling. The unified toolbar stays pinned. No wheel/touch event interception is used. Usage and What leaves your computer share a bounded, keyboard-focusable page scroller; their tabs remain above it, and the KPI/chart grid responds to the available content width after the sidebar and inspector, not the full window.

---

## 3. Typography (Bundled Inter Variable + Pretendard Variable)

To guarantee crisp, consistent typography across native macOS Tauri WebKit and headless Linux verification (never falling back to coarse system fonts), Solum bundles two SIL OFL variable fonts in `apps/desktop/src/assets/fonts/` and loads them via `@font-face`:

- **Inter Variable** (`InterVariable.woff2`, `OFL-Inter.txt`): Latin text, UI labels, and optical tabular numerals (`font-feature-settings: "cv02", "cv03", "cv04", "cv11"`, `font-optical-sizing: auto`).
- **Pretendard Variable** (`PretendardVariable.woff2`, `OFL-Pretendard.txt`): Korean (Hangul) typography with optical weight matching Inter.
- **Per-language fallbacks:** `:root:lang(ko)`, `:root:lang(ja)`, `:root:lang(zh)`, `:root:lang(zh-Hant)` and the `:root:lang(es)`, `:lang(fr)`, `:lang(de)`, `:lang(sv)` rules in `apps/desktop/src/index.css` switch to regional system fonts when they are installed (see [docs/i18n.md](i18n.md)).

All text has one font. What a person or a model has written (a message, a rule, a page, the instructions of a job) stands in `--font-sans` too, with its line breaks: `<pre>` and the class `.plain-text` do that. `--font-mono` is only for code, commands, keys and paths, which stand in `<code>`.

A line never ends inside of a Korean word (`keep-all`), in every language of the app that writes spaces between words. Japanese and Chinese end a line between any two letters, Japanese by its strict rules. A Markdown text says its own language (`lang`), so it does this right in an app of another language too. What is too long for a line breaks anywhere.

```css
--font-sans: "Inter Variable", "Pretendard Variable", -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", system-ui, sans-serif;
--font-mono: "SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace;
```

| Token | Size / Line Height | Weight | Tracking | Usage |
| --- | --- | --- | --- | --- |
| `largeTitle` | `28px / 34px` | 600 (Semibold) | `-0.032em` | Hero welcome heading, primary display |
| `title1` | `21px / 27px` | 600 (Semibold) | `-0.026em` | Primary view headings |
| `title2` | `16px / 22px` | 600 (Semibold) | `-0.020em` | Section & modal titles |
| `title3` | `14px / 20px` | 600 (Semibold) | `-0.015em` | Toolbar title, card headers |
| `headline` | `13px / 18px` | 500 (Medium) | `-0.006em` | Row titles, sidebar items, labels |
| `body` | `13.5px / 20px` | 400 (Regular) | `-0.008em` | Default macOS body copy & controls |
| `callout` | `12.5px / 17px` | 400 (Regular) | `-0.004em` | Secondary descriptions, helper text |
| `subheadline` | `11px / 15px` | 500 (Medium) | `0.02em` | Sidebar section labels, table headers |
| `caption` | `11.5px / 15px` | 400 (Regular) | `0` | Timestamps, muted metadata |

These values are the `--type-*` custom properties in `apps/desktop/src/index.css`, and the tracking column is the `letter-spacing` that file applies.

All numbers, KPIs, scores, and timestamps use `font-variant-numeric: tabular-nums`.

---

## 4. Semantic Color & Vibrancy Tokens

All of these are defined as CSS custom properties in `apps/desktop/src/index.css` (light in `:root, [data-theme="light"]`, dark in `[data-theme="dark"]`).

### Light Appearance
- `--bg-canvas`: `#FAF9F6`
- `--bg-elevated`: `#FFFFFF`
- `--surface-sidebar`: `rgba(243, 242, 237, 0.90)`
- `--surface-toolbar`: `rgba(250, 249, 246, 0.86)`
- `--surface-inspector`: `rgba(247, 246, 242, 0.92)`
- `--label-primary`: `#1A1918`
- `--label-secondary`: `rgba(26, 25, 24, 0.62)`
- `--label-tertiary`: `rgba(26, 25, 24, 0.42)`
- `--separator`: `rgba(26, 25, 24, 0.08)`
- `--fill-subtle`: `rgba(26, 25, 24, 0.045)`
- `--fill-active`: `rgba(26, 25, 24, 0.075)`

### Dark Appearance
- `--bg-canvas`: `#18181A`
- `--bg-elevated`: `#202023`
- `--surface-sidebar`: `rgba(19, 19, 20, 0.92)`
- `--surface-toolbar`: `rgba(24, 24, 26, 0.86)`
- `--surface-inspector`: `rgba(21, 21, 23, 0.94)`
- `--label-primary`: `#EDEDEF`
- `--label-secondary`: `rgba(237, 237, 239, 0.60)`
- `--label-tertiary`: `rgba(237, 237, 239, 0.38)`
- `--separator`: `rgba(255, 255, 255, 0.08)`
- `--fill-subtle`: `rgba(255, 255, 255, 0.05)`
- `--fill-active`: `rgba(255, 255, 255, 0.09)`

### Configurable Accent Colors
The `data-accent` attribute on the root selects one of 6 accents. Each has a light value (in `:root` and `[data-accent=…]`) and a dark value (in `[data-theme="dark"][data-accent=…]`), plus an `--accent-contrast` text color:
- **Blue** (default): `#2563EB` (Light) / `#4D8BFF` (Dark)
- **Purple**: `#7C3AED` / `#A78BFA`
- **Pink**: `#D93860` / `#F47296`
- **Orange**: `#C96A2B` / `#E08A4B`
- **Green**: `#1F8A4C` / `#4ADE80`
- **Graphite**: `#1A1918` / `#EDEDEF`

### Semantic Status Colors
- **Success / Ready** (`--success`): `#1F8A4C` (Light) / `#34C759` (Dark)
- **Warning / Pending** (`--warning`): `#C47A12` / `#E5A024`
- **Destructive / Blocked** (`--destructive`): `#C93B3B` / `#E6574F`
- **Words in these colors** (`--success-text`, `--warning-text`): `#1A7440`, `#915A0D` (Light) / the same as above (Dark). The brighter light values are for dots, bars and icons only, because text needs 4.5:1
- **Info / Active:** Current accent color

---

## 5. Components & Iconography

- **Icons:** `lucide-react` line icons (`16px`, `stroke-width: 1.75`) matching SF Symbols optical weight. No emoji in UI chrome.
- **Controls:**
  - **Primary button:** `28–32px` height, `rounded-[7px]`, accent fill with crisp contrast.
  - **Focus:** The blue ring is for the keyboard. What is clicked never gets one, and neither does what a script gives the focus to after a click, such as the first control of a dialog (`data-pointer` on the root, `focusRing.ts`). Only a field for text shows its edge at all times. A message and a page of the memory have no field around their text: they are written where they are read, and the caret shows where one is. A dialog gives the focus to the first field of its form, when that is one for text. What is chosen has a fill, not a blue line.
  - **Secondary button:** Elevated surface with hairline border and subtle hover fill.
  - **Field:** What can be typed in or chosen from a list has an edge at all times (`.field`, and every list in Settings), and shows the value that counts now. A folder is a `PathField`: it has **Choose…** where the packaged app can open the window of the system for it. The title and the notes of a record are the one exception: they are what its window is there to read, so they show their edge under the pointer and with the focus, and say what belongs there while they are empty.
  - **Group in Settings:** Everything in the card begins `16px` from its edge, rows and panels alike, and the hint below the card begins there too. No control stands in the card by itself: it belongs to a row or to a panel with room around it. Below the card stands one short hint. What takes more words is a `Disclosure` in the card, with named parts.
  - **Segmented control:** macOS-style pill track (`--fill-subtle`) with elevated active segment and subtle shadow.
  - **Menu button** (`MenuButton`): One choice out of several, made right there and never in a dialog. The button shows what is chosen and keeps its place in the row; the menu opens beside it and nothing behind it changes. A row has a name, at most one quiet line, and at its end what somebody wants to know before they choose. Letters go to the best match and Return takes it, the arrows, Home, End and Escape work, and the focus is back on the button afterwards. A choice with only one answer has no button.
  - **Three menus of a message** (`HomeModelControls`): Provider, model and thinking, side by side. Where the row is too narrow for them, the name of the program goes and its logo stays, before anything goes to a second line. No name is cut.
  - **Window over the page** (`Modal` with a `size`): What is pressed opens over the page it was pressed on, which stays as it was, with its place of scrolling and its focus. Escape, a press beside the window and **Close** lead back to it. Another page comes only by a button in the window that says so, with an arrow (`OpenPage`). `App.tsx` holds what is open (`openRecord`, `openPage`), and a page in a window is the same component as at its own place. Three sizes: a `list` (540px), a `record` or one thing of a page (880px) and a whole `page` (1120px), each at most 90% of the width and 85% of the height. The header stays, and below it the content scrolls.
  - **Window of a record** (`RecordForm`): On the left what it is about: title, notes, what came of a task, files and links. All its text begins at one edge, and title and notes look like text until somebody is at them. On the right a quiet column with its properties, every label and field on one grid (`.record-rows`) with one height. Each column scrolls by itself. Where there is no room for both, the properties stand below the title. **Save changes** and **Cancel** are there only once something was changed.
  - **Disclosure:** Collapsible macOS disclosure triangle + label hiding technical details (raw logs, provenance metadata, MCP JSON config).
  - **Details of an answer:** One left edge, which is that of the answer, one gap between the parts and one size of text. No boxes and no lines, and the arrow of what opens stands behind its words.
  - **What has changed in a text** (`ChangedText`): As it reads. What goes away is crossed out, what is new is marked, and a few quiet words stand around it. No line numbers, no `+` and no `-`.
  - **Empty states:** Centered tinted icon well, calm headline, one-line guidance, single primary CTA.
  - **Cards of the dashboard** (`cardBoard.ts`, `CardFace.tsx`): A card stands where somebody puts it and is as large as they make it, to the pixel, and the edges are pulled only to those of its neighbours. What it says keeps its size and is never cut inside of a line: what has no room is behind “3 more”, in the card. A small one says the essential part in one line, by container queries in `em`, so that larger text counts as less room.
  - **Done card** (`DoneCard`): What Solum did for a message. A check mark, the title, one line below it with the kind and the time, and a quiet **Undo** at the end, all in the language of the message (`MessageLanguage`). When it is not so any more, the check mark and Undo are gone and the line says why.
  - **Glanceable Metric Widget:** Rounded `11px` (`--radius-card`) elevated card with `caption` label, `largeTitle` tabular figure, and optional status dot.
