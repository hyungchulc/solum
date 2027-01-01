/**
 * The in-page half of scripts/check-layout.mjs (#948). It is serialized into the page with
 * `(${scanLayout.toString()})()`, so it may only use browser globals.
 *
 * Five measured rules, chosen so that taking one of the repairs of #948 back makes it fail:
 *  - control-gap: two controls side by side in one row with less than 4 px between them
 *  - row-centre: two neighbours in one row whose centres differ by 2 to 14 px
 *  - row-space: a row with less than 4 px on one side and more than 7 px on the other
 *  - text-cut: text clipped by a hidden or clipped box without an ellipsis or line clamp
 *  - paragraph-size: a bare <p> whose size matches none of its neighbours
 *
 * It returns plain objects so the runner can put them beside the locale, window size and screen.
 */
export function scanLayout() {
  const out = [];
  const seen = new Set();
  const round = value => Math.round(value * 100) / 100;
  const textOf = el => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  const snippet = (text, max = 72) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
  };
  const selectorOf = el => {
    const parts = [];
    let node = el;
    for (let depth = 0; depth < 4 && node && node.nodeType === 1; depth++, node = node.parentElement) {
      let part = node.tagName.toLowerCase();
      if (node.id) part += '#' + node.id;
      const classes = [...node.classList]
        .filter(name => !name.includes(':') && !/^(flex|grid|block|inline|inline-flex|items-|justify-|gap-|py-|pt-|pb-|px-|pl-|pr-|mt-|mb-|mx-|text-|leading-|font-|w-|h-|min-|max-|basis-|shrink|grow-|space-y-|space-x-|border|rounded|divide-|truncate|overflow-|relative|absolute|inset-|z-|select-|touch-|cursor-|whitespace-|break-|tabular-)/.test(name))
        .slice(0, 3);
      if (classes.length) part += '.' + classes.join('.');
      parts.unshift(part);
    }
    return parts.join(' > ');
  };
  const describe = el => ({ el: selectorOf(el), text: snippet(textOf(el)) });
  const report = (rule, el, message, extra = {}) => {
    const base = { rule, ...describe(el), message, ...extra };
    const key = [rule, base.el, base.text, message].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    out.push(base);
  };
  const style = el => getComputedStyle(el);
  const isVisible = el => {
    if (!(el instanceof Element)) return false;
    const cs = style(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    if (Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false;
    // sr-only boxes and the like
    if (cs.position === 'absolute' && (r.width <= 1.5 || r.height <= 1.5)) return false;
    return true;
  };
  const fixedOrAbsolute = el => {
    const pos = style(el).position;
    return pos === 'absolute' || pos === 'fixed';
  };
  const INTERACTIVE = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="switch"], [role="tab"], [role="checkbox"], [role="radio"], [role="combobox"], [role="slider"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
  const isControl = el => el.matches(INTERACTIVE);
  const textSize = el => parseFloat(style(el).fontSize) || 0;
  const hasDirectText = el => [...el.childNodes].some(node => node.nodeType === 3 && node.textContent.trim().length > 0);

  const all = [...document.querySelectorAll('body *')].filter(isVisible);

  // 1 and 2: rows of a flex or grid container.
  for (const row of all) {
    const cs = style(row);
    const display = cs.display;
    if (!/^(flex|inline-flex|grid|inline-grid)$/.test(display)) continue;
    if (row.closest('svg') || row.closest('.sr-only') || row.matches('.sr-only')) continue;
    if (display.includes('flex') && !cs.flexDirection.startsWith('row')) continue;
    let kids = [...row.children].filter(child => isVisible(child) && !fixedOrAbsolute(child));
    if (kids.length < 2) continue;
    // Group children into visual rows by overlapping vertical ranges.
    kids = kids.map(el => ({ el, r: el.getBoundingClientRect() })).sort((a, b) => (a.r.top + a.r.height / 2) - (b.r.top + b.r.height / 2) || a.r.left - b.r.left);
    const rows = [];
    for (const kid of kids) {
      const current = rows.at(-1);
      if (current) {
        const [top, bottom] = current.range;
        const overlap = Math.min(bottom, kid.r.bottom) - Math.max(top, kid.r.top);
        if (overlap > Math.min(bottom - top, kid.r.height) * 0.35) {
          current.items.push(kid);
          current.range = [Math.min(top, kid.r.top), Math.max(bottom, kid.r.bottom)];
          continue;
        }
      }
      rows.push({ items: [kid], range: [kid.r.top, kid.r.bottom] });
    }
    for (const line of rows) {
      line.items.sort((a, b) => a.r.left - b.r.left);
      for (let index = 1; index < line.items.length; index++) {
        const left = line.items[index - 1], right = line.items[index];
        const gap = right.r.left - left.r.right;
        const centreDiff = Math.abs((left.r.top + left.r.height / 2) - (right.r.top + right.r.height / 2));
        if (isControl(left.el) && isControl(right.el) && gap < 4 - 0.25 && gap > -0.5) {
          report('control-gap', right.el, `two controls ${round(gap)} px apart in one row of .${row.className || row.tagName.toLowerCase()}`, { value: round(gap), container: selectorOf(row), pair: snippet(textOf(left.el)) + ' | ' + snippet(textOf(right.el)) });
        }
        const hasSubstance = item => textOf(item).length > 0 || isControl(item) || item.matches('h1,h2,h3,h4,h5,h6,label,legend');
        if (cs.alignItems === 'center' && centreDiff >= 2 && centreDiff <= 14 && hasSubstance(left.el) && hasSubstance(right.el)) {
          report('row-centre', right.el, `centres in one row differ by ${round(centreDiff)} px`, { value: round(centreDiff), container: selectorOf(row), pair: snippet(textOf(left.el)) + ' | ' + snippet(textOf(right.el)) });
        }
      }
    }
  }

  // 3: a row with less than 4 px on one side and more than 7 px on the other.
  const ROWISH = 'li, article, tr, summary, .settings-row, .disclosure, .local-model, .settings-list';
  for (const el of all) {
    if (!el.matches(ROWISH)) continue;
    if (el.closest('svg')) continue;
    const cs = style(el);
    const top = parseFloat(cs.paddingTop) || 0, bottom = parseFloat(cs.paddingBottom) || 0;
    if (top === bottom) continue;
    if (!(top < 4 && bottom > 7) && !(bottom < 4 && top > 7)) continue;
    // A container whose children carry the vertical padding themselves is not a row of its own.
    const hasPaddedChild = [...el.children].some(child => {
      if (!isVisible(child)) return false;
      const c = style(child);
      return (parseFloat(c.paddingTop) || 0) >= 4 || (parseFloat(c.paddingBottom) || 0) >= 4;
    });
    if (hasPaddedChild && !el.matches('summary, li, article, tr, .settings-row, .disclosure, .local-model, [class*="py-"], [class*="pt-"], [class*="pb-"]')) continue;
    report('row-space', el, `padding is ${round(top)} px above and ${round(bottom)} px below`, { value: [round(top), round(bottom)], container: selectorOf(el.parentElement || el) });
  }

  // 4: text that is cut.
  for (const el of all) {
    if (el.closest('svg')) continue;
    if (!hasDirectText(el) && !el.matches('button, a, summary, label, p, span, h1, h2, h3, h4, h5, h6, li, td, th, dd, dt, strong, small, code')) continue;
    if (!hasDirectText(el)) continue;
    const cs = style(el);
    if (cs.webkitLineClamp && cs.webkitLineClamp !== 'none') continue;
    const clipsX = cs.overflowX === 'hidden' || cs.overflowX === 'clip';
    const clipsY = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
    const ellipsis = cs.textOverflow === 'ellipsis';
    if (clipsX && el.scrollWidth > el.clientWidth + 1 && !ellipsis) {
      report('text-cut', el, `text is ${el.scrollWidth - el.clientWidth} px wider than its clipped box`, { value: el.scrollWidth - el.clientWidth });
    }
    if (clipsY && el.scrollHeight > el.clientHeight + 1) {
      report('text-cut', el, `text is ${el.scrollHeight - el.clientHeight} px taller than its clipped box`, { value: el.scrollHeight - el.clientHeight });
    }
  }

  // 5: a bare paragraph that keeps the body size while everything around it is smaller.
  // Card descriptions and settings blocks are reading text beside smaller captions and controls by design;
  // the compact control lists that are not (such as the Task review list) are checked where they open.
  const bodySize = parseFloat(style(document.body).fontSize) || 13.5;
  for (const p of all) {
    if (p.tagName !== 'P' || p.hasAttribute('class') || !hasDirectText(p)) continue;
    if (p.closest('.sr-only, .card, .settings-group-body')) continue;
    const size = textSize(p);
    if (Math.abs(size - bodySize) > 0.5) continue;
    let container = p.parentElement;
    let neighbours = [];
    for (let depth = 0; depth < 3 && container && container !== document.body; depth++, container = container.parentElement) {
      const candidates = [...container.querySelectorAll('button, a, label, p, span, strong, small, summary, li, td, th, h1, h2, h3, h4, h5, h6')]
        .filter(el => el !== p && !p.contains(el) && !el.contains(p) && isVisible(el) && hasDirectText(el));
      if (candidates.length) { neighbours = candidates; break; }
    }
    if (!neighbours.length) continue;
    const counts = new Map();
    for (const el of neighbours) {
      const s = round(textSize(el));
      counts.set(s, (counts.get(s) || 0) + 1);
    }
    const sizes = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const modal = sizes[0][0];
    if (size - modal >= 0.75) {
      report('paragraph-size', p, `bare paragraph is ${round(size)} px beside ${modal} px neighbours`, { value: round(size), neighbour: modal });
    }
  }

  return out;
}

/** A short allowlist entry is a regex on the finding's rule, element, text and scenario. */
export function findingKey(finding) {
  return [finding.rule, finding.el || finding.element || '', finding.text || '', finding.pair || ''].join(' | ');
}
