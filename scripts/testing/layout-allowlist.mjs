/**
 * Deliberate exceptions to scripts/check-layout.mjs (#948).
 *
 * Every row needs a reason. The list is meant to stay short: repair the layout first, and allowlist only
 * something that is meant to look that way.
 */
export const LAYOUT_ALLOWLIST = [
  {
    rule: "control-gap",
    match: /\.segments/,
    reason: "a segmented control is one joined group of choices, with 2 px between its buttons inside the group padding",
  },
  {
    rule: "paragraph-size",
    match: /\.markdown/,
    reason: "assistant answer prose is the body size; the answer header and its sources are captions",
  },
  {
    rule: "paragraph-size",
    match: /\.help-text/,
    reason: "the Help window's reading text is the body size beside its smaller navigation",
  },
];

/** Returns { kept, allowed } with the allowlist entries matched to each finding. */
export function applyAllowlist(findings, allowlist = LAYOUT_ALLOWLIST) {
  const kept = [], allowed = [];
  for (const finding of findings) {
    const haystack = [finding.rule, finding.el, finding.text, finding.pair, finding.message, finding.scene].join(" ");
    const entry = allowlist.find(item => item.rule === finding.rule && item.match.test(haystack));
    if (entry) allowed.push({ ...finding, reason: entry.reason });
    else kept.push(finding);
  }
  return { kept, allowed };
}
