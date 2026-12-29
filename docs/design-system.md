# Solum Design System (Apple HIG for macOS)

Solum is a native macOS-first Agent OS workspace. Its visual language follows **Apple Human Interface Guidelines (macOS)** — prioritizing content over chrome, calm visual hierarchy, semantic system colors, translucent window materials, and progressive disclosure so users never see raw plumbing unless they open it.

---

## 1. Core Principles

1. **Content over chrome:** Keep toolbars thin, sidebars calm, and cards crisp. Remove decorative borders, gradients, and debug clutter.
2. **Glanceable widgets over dense lists:** Favor macOS-style summary widgets (large tabular metric + concise label + semantic status dot) over iOS inset-grouped hairline tables.
3. **Progressive disclosure:** Hide internal logs, raw provenance metadata, MCP JSON payloads, and low-level diagnostics inside collapsible `Disclosure` groups by default. Two things always stay in view: what the user approves (the whole path, whether it overwrites, and where it came from), and what went wrong (a failed job, an overlap, a folder that is away).
4. **Adaptive & semantic:** Never hardcode light-only or dark-only hex colors in components. Every surface, label, separator, and accent resolves through semantic CSS custom properties that adapt seamlessly between **Light** and **Dark** appearances and user-selected macOS accent colors.
5. **Respectful motion:** Short, crisp transitions (`150ms–200ms cubic-bezier(0.2, 0.8, 0.2, 1)`), disabled automatically when `prefers-reduced-motion: reduce` is active.

---

## 2. Window & 3-Pane Layout (macOS)

Solum uses the canonical macOS 3-pane workspace geometry on an **8pt spacing grid** (`4, 8, 12, 16, 24, 32px`):

```
+-------------------+--------------------------------------+----------------------+
|  Vibrant Sidebar  |  Unified Toolbar (52px, translucent) |  Optional Inspector  |
|  (232px, toggle)  +--------------------------------------+  (296px, toggle)     |
|                   |                                      |                      |
|  [Traffic Lights] |  Content Canvas                      |  Contextual details  |
|  Workspace        |  (8pt grid, max-w-6xl, calm cards)   |  for selected item   |
|  Automation       |                                      |  or live dashboard   |
|  Footer: Theme &  |                                      |                      |
|  Accent + Status  |                                      |                      |
+-------------------+--------------------------------------+----------------------+
```

- **Tauri macOS Window:** Uses `titleBarStyle: "Overlay"` and `hiddenTitle: true` so macOS traffic lights sit cleanly inside the top of the vibrant sidebar, with `data-tauri-drag-region` on the sidebar header and unified toolbar.
- **Sidebar (`232px`):** Translucent source-list material (`--surface-sidebar`, `backdrop-filter: blur(24px) saturate(180%)`), collapsible via toolbar button or `⌘⌥S`. Grouped sections with `11px` medium tertiary headers and `32px` source-list rows.
- **Keyboard shortcuts** are rows in `apps/desktop/src/shortcuts.ts`. A handler asks `pressed(event, id)`, and tooltips, the command palette and the list in Help show `shownKeys(id)`, so a new shortcut starts with a row there.
- **Help** says what each view and each tab of Settings does in `apps/desktop/src/help.ts`. A change of what one does changes its topic too.
- **Unified Toolbar (`52px`):** Translucent header material (`--surface-toolbar`), hairline bottom separator. Leading: sidebar toggle + view title + concise count/subtitle. Trailing: contextual segmented control or search, primary action button, inspector toggle (`⌘⌥I`).
- **Inspector (`296px`):** Collapsible right-hand inspector pane showing contextual properties, live generated dashboards, or metadata without cluttering the main canvas.

---

## 3. Typography (Bundled Inter Variable + Pretendard Variable)

To guarantee crisp, consistent typography across native macOS Tauri WebKit and headless Linux verification (never falling back to coarse system fonts), Solum bundles two SIL OFL variable fonts in `apps/desktop/src/assets/fonts/` and loads them via `@font-face`:

- **Inter Variable** (`InterVariable.woff2`, `OFL-Inter.txt`): Latin text, UI labels, and optical tabular numerals (`font-feature-settings: "cv02", "cv03", "cv04", "cv11"`, `font-optical-sizing: auto`).
- **Pretendard Variable** (`PretendardVariable.woff2`, `OFL-Pretendard.txt`): Korean (Hangul) typography with optical weight matching Inter.

Line breaking follows the root document language: Korean wraps at word boundaries (`keep-all`) with emergency breaks for overlong tokens, Japanese uses strict line-break rules, and other languages retain their defaults.

```css
--font-sans: "Inter Variable", "Pretendard Variable", -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", system-ui, sans-serif;
--font-mono: "SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace;
```

| Token | Size / Line Height | Weight | Tracking | Usage |
| --- | --- | --- | --- | --- |
| `largeTitle` | `28px / 34px` | 600 (Semibold) | `-0.032em` | Hero welcome heading, primary display |
| `title1` | `21px / 27px` | 600 (Semibold) | `-0.024em` | Primary view headings |
| `title2` | `16px / 22px` | 600 (Semibold) | `-0.018em` | Section & modal titles |
| `title3` | `14px / 20px` | 600 (Semibold) | `-0.014em` | Toolbar title, card headers |
| `headline` | `13px / 18px` | 500 (Medium) | `-0.008em` | Row titles, sidebar items, labels |
| `body` | `13.5px / 20px` | 400 (Regular) | `-0.006em` | Default macOS body copy & controls |
| `callout` | `12.5px / 17px` | 400 (Regular) | `-0.004em` | Secondary descriptions, helper text |
| `subheadline` | `11px / 15px` | 500 (Medium) | `0.02em` | Sidebar section labels, table headers |
| `caption` | `11.5px / 15px` | 400 (Regular) | `0` | Timestamps, muted metadata |

All numbers, KPIs, scores, and timestamps use `font-variant-numeric: tabular-nums`.

--- | --- | --- | --- | --- |
| `largeTitle` | `26px / 32px` | 700 (Bold) | `-0.022em` | Hero widget numbers, welcome header |
| `title1` | `22px / 28px` | 600 (Semibold) | `-0.018em` | Primary view headings |
| `title2` | `17px / 22px` | 600 (Semibold) | `-0.014em` | Section & modal titles |
| `title3` | `15px / 20px` | 600 (Semibold) | `-0.010em` | Toolbar title, card headers |
| `headline` | `13px / 18px` | 600 (Semibold) | `-0.005em` | Row titles, emphasized labels |
| `body` | `13px / 19px` | 400 (Regular) | `0` | Default macOS body copy & controls |
| `callout` | `12px / 16px` | 400 (Regular) | `0` | Secondary descriptions, helper text |
| `subheadline` | `11px / 15px` | 500 (Medium) | `0.01em` | Sidebar section labels, table headers |
| `caption` | `11px / 14px` | 400 (Regular) | `0` | Timestamps, muted metadata |

All numbers, KPIs, scores, and timestamps use `font-variant-numeric: tabular-nums`.

---

## 4. Semantic Color & Vibrancy Tokens

### Light Appearance
- `--bg-canvas`: `#F5F5F7` (`secondarySystemBackground`)
- `--bg-elevated`: `#FFFFFF` (`systemBackground`)
- `--surface-sidebar`: `rgba(242, 242, 247, 0.84)`
- `--surface-toolbar`: `rgba(255, 255, 255, 0.80)`
- `--surface-inspector`: `rgba(248, 248, 250, 0.86)`
- `--label-primary`: `#1D1D1F`
- `--label-secondary`: `rgba(29, 29, 31, 0.66)`
- `--label-tertiary`: `rgba(29, 29, 31, 0.44)`
- `--separator`: `rgba(0, 0, 0, 0.08)`
- `--fill-subtle`: `rgba(0, 0, 0, 0.04)`

### Dark Appearance
- `--bg-canvas`: `#161618`
- `--bg-elevated`: `#1F1F22`
- `--surface-sidebar`: `rgba(30, 30, 34, 0.84)`
- `--surface-toolbar`: `rgba(26, 26, 29, 0.80)`
- `--surface-inspector`: `rgba(28, 28, 31, 0.88)`
- `--label-primary`: `#F5F5F7`
- `--label-secondary`: `rgba(245, 245, 247, 0.68)`
- `--label-tertiary`: `rgba(245, 245, 247, 0.44)`
- `--separator`: `rgba(255, 255, 255, 0.10)`
- `--fill-subtle`: `rgba(255, 255, 255, 0.06)`

### Configurable macOS System Accent Colors
Users can switch between 6 native macOS system accent colors:
- **Blue** (default): `#007AFF` (Light) / `#0A84FF` (Dark)
- **Purple**: `#AF52DE` / `#BF5AF2`
- **Pink**: `#FF2D55` / `#FF375F`
- **Orange**: `#FF9500` / `#FF9F0A`
- **Green**: `#34C759` / `#30D158`
- **Graphite**: `#6E6E73` / `#8E8E93`

### Semantic Status Colors
- **Success / Ready:** System Green (`#28A745` / `#30D158`)
- **Warning / Pending:** System Orange (`#D97706` / `#FF9F0A`)
- **Destructive / Blocked:** System Red (`#DC2626` / `#FF453A`)
- **Info / Active:** Current System Accent

---

## 5. Components & Iconography

- **Icons:** `lucide-react` line icons (`16px`, `stroke-width: 1.75`) matching SF Symbols optical weight. No emoji in UI chrome.
- **Controls:**
  - **Primary button:** `28–32px` height, `rounded-[7px]`, accent fill with crisp contrast and focus ring.
  - **Secondary button:** Elevated surface with hairline border and subtle hover fill.
  - **Segmented control:** macOS-style pill track (`--fill-subtle`) with elevated active segment and subtle shadow.
  - **Disclosure:** Collapsible macOS disclosure triangle + label hiding technical details (raw logs, provenance metadata, MCP JSON config).
  - **Empty states:** Centered tinted icon well, calm headline, one-line guidance, single primary CTA.
  - **Glanceable Metric Widget:** Rounded `12px` elevated card with `caption` label, `largeTitle` tabular figure, and optional status dot.
