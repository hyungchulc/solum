import { describe, expect, it } from "vitest";
import {
  canRetrieveItem,
  filterRetrievableItems,
  RETRIEVAL_RBAC_LIMITS,
  RETRIEVAL_RBAC_REASONS,
  validateRetrievalItemMeta,
  type RetrievalAccessPolicy,
  type RetrievalItemMeta,
  type RetrievalPrincipal,
} from "./retrievalRbac.js";

interface Doc extends RetrievalItemMeta {
  title: string;
}

const ceo: RetrievalPrincipal = { id: "u-ceo", roles: ["ceo"], groups: ["executive"] };
const intern: RetrievalPrincipal = { id: "u-intern", roles: ["marketing_intern"], groups: ["marketing"] };
const financeManager: RetrievalPrincipal = { id: "u-fin", roles: ["finance_manager"], groups: ["finance"] };
const member: RetrievalPrincipal = { id: "u-member", roles: ["member"], groups: [] };

/**
 * One company policy used by everybody: the CEO's tier reaches every folder and tag that no deny rule holds back,
 * finance and HR see their own folders, marketing sees marketing, and anyone sees public-tagged items. Explicit
 * denies keep payroll/salary/HR-confidential data, and the payroll folders, away from marketing roles.
 */
const companyPolicy: RetrievalAccessPolicy = {
  roleHierarchy: ["guest", "member", "senior", "manager", "director", "ceo"],
  allow: [
    { minRole: "ceo" },
    { allowedGroups: ["finance"], folders: ["finance"] },
    { allowedGroups: ["hr"], folders: ["hr"] },
    { allowedGroups: ["marketing"], folders: ["marketing"] },
    { tags: ["public"] },
  ],
  explicitDeny: [
    { tags: ["payroll", "salary", "hr-confidential"], allowedRoles: ["marketing_intern"] },
    { tags: ["payroll", "salary", "hr-confidential"], allowedGroups: ["marketing"] },
    { folders: ["finance/payroll", "hr/salaries"], allowedRoles: ["marketing_intern"] },
    { folders: ["finance/payroll", "hr/salaries"], allowedGroups: ["marketing"] },
  ],
};

const docs: Doc[] = [
  { id: "doc-payroll", title: "2026 salary table", path: "finance/payroll/2026.md", tags: ["payroll", "salary", "confidential"] },
  { id: "doc-budget", title: "FY26 budget", path: "finance/budget.md", tags: ["finance"] },
  { id: "doc-severance", title: "Severance policy", path: "hr/salaries/severance.md", tags: ["hr-confidential"] },
  { id: "doc-campaign", title: "Q1 campaign brief", path: "marketing/campaigns/q1.md", tags: ["marketing"] },
  { id: "doc-blog", title: "Public launch note", path: "marketing/public/launch.md", tags: ["public"] },
  { id: "doc-faq", title: "Public FAQ", path: "company/faq.md", tags: ["public"] },
  { id: "doc-trap", title: "Handbook with a mislabeled payroll section", path: "marketing/public/handbook.md", tags: ["public", "payroll"] },
  { id: "doc-mkt-trap", title: "Campaign notes that mention payroll", path: "marketing/campaigns/salary-notes.md", tags: ["marketing", "payroll"] },
];

const ids = (items: readonly Doc[]) => items.map((item) => item.id);

describe("who gets which retrieval candidates", () => {
  it("lets the CEO retrieve every candidate, including payroll, finance and HR documents", () => {
    expect(ids(filterRetrievableItems(ceo, docs, companyPolicy))).toEqual([
      "doc-payroll", "doc-budget", "doc-severance", "doc-campaign", "doc-blog", "doc-faq", "doc-trap", "doc-mkt-trap",
    ]);
    expect(canRetrieveItem(ceo, docs[0]!, companyPolicy)).toEqual({ allowed: true, reason: "Allowed: matched allow rule 0." });
  });

  it("never offers the marketing intern salary, finance or HR candidates", () => {
    const visible = filterRetrievableItems(intern, docs, companyPolicy);
    expect(ids(visible)).toEqual(["doc-campaign", "doc-blog", "doc-faq"]);
    const text = JSON.stringify(visible);
    expect(text).not.toContain("payroll");
    expect(text).not.toContain("salary");
    expect(text).not.toContain("hr-confidential");
    expect(text).not.toContain("finance/");
    for (const doc of [docs[0]!, docs[1]!, docs[2]!]) {
      expect(canRetrieveItem(intern, doc, companyPolicy).allowed).toBe(false);
    }
  });

  it("denies the intern an allowed marketing/public item that also carries a denied payroll tag", () => {
    const decision = canRetrieveItem(intern, docs[6]!, companyPolicy);
    expect(decision).toEqual({ allowed: false, reason: "Denied: matched explicit deny rule 0." });
  });

  it("denies an item inside the marketing folder when an explicit deny rule matches it, though the folder rule allows marketing", () => {
    expect(canRetrieveItem(intern, docs[7]!, companyPolicy)).toEqual({ allowed: false, reason: "Denied: matched explicit deny rule 0." });
    expect(canRetrieveItem(ceo, docs[7]!, companyPolicy).allowed).toBe(true); // the CEO is not in a denied role or group
  });

  it("lets a finance manager read the finance folder (payroll included) but not HR or marketing internals", () => {
    expect(ids(filterRetrievableItems(financeManager, docs, companyPolicy))).toEqual(["doc-payroll", "doc-budget", "doc-blog", "doc-faq", "doc-trap"]);
    expect(canRetrieveItem(financeManager, docs[2]!, companyPolicy).allowed).toBe(false);
    expect(canRetrieveItem(financeManager, docs[3]!, companyPolicy).allowed).toBe(false);
  });

  it("checks explicit deny before a broad allow, even for the CEO", () => {
    const policy: RetrievalAccessPolicy = {
      allow: [{ allowedRoles: ["ceo"] }],
      explicitDeny: [{ tags: ["payroll"] }],
    };
    expect(canRetrieveItem(ceo, docs[0]!, policy)).toEqual({ allowed: false, reason: "Denied: matched explicit deny rule 0." });
    expect(canRetrieveItem(ceo, docs[1]!, policy)).toEqual({ allowed: true, reason: "Allowed: matched allow rule 0." });
  });

  it("uses the role hierarchy for minRole and the highest role the principal has", () => {
    const policy: RetrievalAccessPolicy = { roleHierarchy: ["guest", "member", "manager", "director", "ceo"], allow: [{ minRole: "manager" }] };
    const doc: RetrievalItemMeta = { id: "d", path: "company/plan.md", tags: [] };
    expect(canRetrieveItem({ id: "a", roles: ["director"], groups: [] }, doc, policy).allowed).toBe(true);
    expect(canRetrieveItem({ id: "b", roles: ["guest"], groups: [] }, doc, policy).allowed).toBe(false);
    expect(canRetrieveItem({ id: "c", roles: ["guest", "ceo"], groups: [] }, doc, policy).allowed).toBe(true);
    // A role that is not in the hierarchy grants no rank.
    expect(canRetrieveItem({ id: "d", roles: ["unknown_role"], groups: [] }, doc, policy).allowed).toBe(false);
  });

  it("matches any value in a list and requires every field of a rule (AND across fields, OR within one)", () => {
    const policy: RetrievalAccessPolicy = {
      allow: [{ allowedRoles: ["ceo", "finance_manager"], allowedGroups: ["finance", "executive"], folders: ["finance"] }],
    };
    const doc: RetrievalItemMeta = { id: "d", path: "finance/budget.md", tags: [] };
    expect(canRetrieveItem(financeManager, doc, policy).allowed).toBe(true);
    expect(canRetrieveItem(ceo, doc, policy).allowed).toBe(true); // executive group + ceo role
    expect(canRetrieveItem({ id: "solo", roles: ["finance_manager"], groups: [] }, doc, policy).allowed).toBe(false); // group missing
    expect(canRetrieveItem({ id: "grp", roles: ["member"], groups: ["finance"] }, doc, policy).allowed).toBe(false); // role missing
    expect(canRetrieveItem(financeManager, { id: "d2", path: "marketing/budget.md", tags: [] }, policy).allowed).toBe(false); // folder mismatch
  });

  it("is default-deny: an empty allow list allows nothing and no rule means no access", () => {
    const policy: RetrievalAccessPolicy = { allow: [] };
    expect(canRetrieveItem(ceo, docs[0]!, policy)).toEqual({ allowed: false, reason: "Denied: no allow rule matched." });
    expect(filterRetrievableItems(ceo, docs, policy)).toEqual([]);
    expect(filterRetrievableItems(ceo, docs, { allow: [{ allowedRoles: ["finance_manager"] }] })).toEqual([]);
  });

  it("normalizes roles, groups, tags and paths (case, NFC, leading #)", () => {
    const policy: RetrievalAccessPolicy = {
      allow: [{ allowedRoles: ["CEO"], allowedGroups: ["Marketing"], folders: ["cafe\u0301"], tags: ["#Payroll"] }],
    };
    const principal: RetrievalPrincipal = { id: "u", roles: ["ceo"], groups: ["marketing"] };
    const doc: RetrievalItemMeta = { id: "d", path: "CAF\u00c9/report.md", tags: [" payroll "] };
    expect(canRetrieveItem(principal, doc, policy).allowed).toBe(true);
    // Sibling prefix and another folder are not covered even after normalization.
    expect(canRetrieveItem(principal, { ...doc, path: "caf\u00e9-archive/report.md" }, policy).allowed).toBe(false);
  });
});

describe("folders and path safety", () => {
  const policy: RetrievalAccessPolicy = { allow: [{ folders: ["finance"] }] };

  it("matches the folder itself and paths inside it, at a segment boundary only", () => {
    expect(canRetrieveItem(member, { id: "a", path: "finance" }, policy).allowed).toBe(true);
    expect(canRetrieveItem(member, { id: "b", path: "finance/report.md" }, policy).allowed).toBe(true);
    expect(canRetrieveItem(member, { id: "c", path: "finance/2026/q4/report.md" }, policy).allowed).toBe(true);
    expect(canRetrieveItem(member, { id: "d", path: "Finance/Report.md" }, policy).allowed).toBe(true);
    // Sibling prefixes that merely share the first characters must not match.
    for (const path of ["finance-archive/report.md", "finance2/report.md", "finances/report.md", "finance_old/x.md"]) {
      expect(canRetrieveItem(member, { id: "x", path }, policy).allowed, path).toBe(false);
    }
    const nested: RetrievalAccessPolicy = { allow: [{ folders: ["finance/payroll"] }] };
    expect(canRetrieveItem(member, { id: "n1", path: "finance/payroll/2026.md" }, nested).allowed).toBe(true);
    expect(canRetrieveItem(member, { id: "n2", path: "finance/payroll-archive/2026.md" }, nested).allowed).toBe(false);
    expect(canRetrieveItem(member, { id: "n3", path: "finance/payrolls/2026.md" }, nested).allowed).toBe(false);
  });

  it.each([
    "../finance/secret.md",
    "finance/../hr/salaries.md",
    "finance/../../etc/passwd",
    "finance/%2e%2e/hr/salaries.md",
    "finance/%2E%2E/hr/salaries.md",
    "finance/%252e%252e/hr/salaries.md",
    "finance/%2f..%2fhr/salaries.md",
    "/finance/secret.md",
    "finance\\secret.md",
    "finance//secret.md",
    "finance/./secret.md",
    "finance/secret.md/",
    "finance/.solum-meta/x.md",
    "finance/.SOLUM-META/x.md",
    "finance/sec\u0000ret.md",
    "finance/sec:ret.md",
    "finance/trailing.",
    "finance/trailing ",
  ])("refuses a traversal or malformed item path instead of matching it: %s", (path) => {
    const decision = canRetrieveItem(member, { id: "x", path }, policy);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toMatch(/malformed/);
    expect(filterRetrievableItems(member, [{ id: "x", path }], policy)).toEqual([]);
  });

  it.each([
    "../finance", "finance/../hr", "finance/%2e%2e/hr", "/finance", "finance/", "finance//x", "finance\\x",
    "fin*ance", "finance/?", ".solum-meta", "finance/.solum-meta", "finance ", "fin:ance", "",
  ])("rejects a malformed folder in the policy and denies everything: %s", (folder) => {
    const bad = { allow: [{ folders: [folder] }] } as unknown as RetrievalAccessPolicy;
    const decision = canRetrieveItem(member, { id: "x", path: "finance/report.md" }, bad);
    expect(decision).toEqual({ allowed: false, reason: "Denied: the retrieval access policy is malformed." });
    expect(filterRetrievableItems(member, [{ id: "x", path: "finance/report.md" }], bad)).toEqual([]);
  });
});

describe("fail-closed principal, metadata and policy", () => {
  const policy: RetrievalAccessPolicy = { allow: [{ allowedRoles: ["ceo"] }] };
  const item: RetrievalItemMeta = { id: "d", path: "finance/report.md", tags: ["finance"] };

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "u-ceo"],
    ["no id", { roles: ["ceo"], groups: [] }],
    ["blank id", { id: "   ", roles: ["ceo"], groups: [] }],
    ["non-string id", { id: 42, roles: ["ceo"], groups: [] }],
    ["id with a control character", { id: "u\u0000", roles: ["ceo"], groups: [] }],
    ["missing roles", { id: "u", groups: ["executive"] }],
    ["missing groups", { id: "u", roles: ["ceo"] }],
    ["roles not a list", { id: "u", roles: "ceo", groups: [] }],
    ["groups not a list", { id: "u", roles: ["ceo"], groups: "executive" }],
    ["empty roles and groups", { id: "u", roles: [], groups: [] }],
    ["blank role", { id: "u", roles: [""], groups: [] }],
    ["non-string group", { id: "u", roles: ["ceo"], groups: [7] }],
    ["too many memberships", { id: "u", roles: Array.from({ length: RETRIEVAL_RBAC_LIMITS.memberships + 1 }, (_, i) => `r${i}`), groups: [] }],
  ])("denies every candidate for an empty or malformed principal (%s)", (_label, principal) => {
    const bad = principal as unknown as RetrievalPrincipal;
    expect(canRetrieveItem(bad, item, policy)).toEqual({
      allowed: false,
      reason: "Denied: the retrieval principal is missing, empty or malformed.",
    });
    expect(filterRetrievableItems(bad, [item], policy)).toEqual([]);
  });

  it.each([
    ["null", null],
    ["a string", "d"],
    ["missing id", { path: "finance/report.md", tags: ["public"] }],
    ["blank id", { id: " ", path: "finance/report.md", tags: ["public"] }],
    ["path wrong type", { id: "d", path: 42, tags: ["public"] }],
    ["path empty", { id: "d", path: "", tags: ["public"] }],
    ["path null", { id: "d", path: null, tags: ["public"] }],
    ["tags wrong type", { id: "d", path: "finance/report.md", tags: "public" }],
    ["tags null", { id: "d", path: "finance/report.md", tags: null }],
    ["tag empty", { id: "d", path: "finance/report.md", tags: [""] }],
    ["tag only #", { id: "d", path: "finance/report.md", tags: ["#"] }],
    ["non-string tag", { id: "d", path: "finance/report.md", tags: [7] }],
    ["no path and no tags", { id: "d" }],
  ])("denies an item with missing or malformed metadata (%s)", (_label, metadata) => {
    const decision = canRetrieveItem(ceo, metadata as unknown as RetrievalItemMeta, policy);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toMatch(/metadata/i);
    expect(filterRetrievableItems(ceo, [metadata as RetrievalItemMeta], policy)).toEqual([]);
  });

  it("denies an item missing path when the policy names folders, even if a tag rule would match", () => {
    const mixed: RetrievalAccessPolicy = { allow: [{ allowedGroups: ["marketing"], folders: ["marketing"] }, { tags: ["public"] }] };
    const noPath: RetrievalItemMeta = { id: "d", tags: ["public"] };
    expect(canRetrieveItem(intern, noPath, mixed)).toEqual({
      allowed: false,
      reason: "Denied: the item lacks path or tags metadata that the policy needs.",
    });
  });

  it("denies an item missing tags when the policy names tags, even if a folder rule would match", () => {
    const mixed: RetrievalAccessPolicy = { allow: [{ allowedGroups: ["marketing"], folders: ["marketing"] }, { tags: ["public"] }] };
    const noTags: RetrievalItemMeta = { id: "d", path: "marketing/campaigns/q1.md" };
    expect(canRetrieveItem(intern, noTags, mixed)).toEqual({
      allowed: false,
      reason: "Denied: the item lacks path or tags metadata that the policy needs.",
    });
    // An explicit empty list states that the item is known to carry no tags, so it can pass a role-only rule.
    const roleOnly: RetrievalAccessPolicy = { allow: [{ allowedRoles: ["ceo"] }], explicitDeny: [{ tags: ["payroll"] }] };
    expect(canRetrieveItem(ceo, { id: "d", path: "finance/report.md", tags: [] }, roleOnly).allowed).toBe(true);
    expect(canRetrieveItem(ceo, { id: "d", path: "finance/report.md" }, roleOnly)).toEqual({
      allowed: false,
      reason: "Denied: the item lacks path or tags metadata that the policy needs.",
    });
  });

  it("denies an item with neither path nor tags even under a role-only rule", () => {
    expect(canRetrieveItem(ceo, { id: "d" }, policy)).toEqual({
      allowed: false,
      reason: "Denied: the item has neither path nor tags metadata.",
    });
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["an array", []],
    ["a string", "allow all"],
    ["missing allow", { explicitDeny: [] }],
    ["allow not a list", { allow: "ceo" }],
    ["an empty rule", { allow: [{}] }],
    ["a null rule", { allow: [null] }],
    ["an unknown policy key", { allow: [{ allowedRoles: ["ceo"] }], explicitDenies: [{ tags: ["payroll"] }] }],
    ["an unknown rule key", { allow: [{ folder: ["finance"] }] }],
    ["minRole without a roleHierarchy", { allow: [{ minRole: "ceo" }] }],
    ["minRole not in the roleHierarchy", { roleHierarchy: ["member", "manager"], allow: [{ minRole: "ceo" }] }],
    ["an empty roleHierarchy", { roleHierarchy: [], allow: [{ allowedRoles: ["ceo"] }] }],
    ["a repeated role in roleHierarchy", { roleHierarchy: ["ceo", "CEO"], allow: [{ allowedRoles: ["ceo"] }] }],
    ["roleHierarchy not a list", { roleHierarchy: "ceo", allow: [{ allowedRoles: ["ceo"] }] }],
    ["empty folders", { allow: [{ folders: [] }] }],
    ["folders not a list", { allow: [{ folders: "finance" }] }],
    ["empty tags", { allow: [{ tags: [] }] }],
    ["empty allowedRoles", { allow: [{ allowedRoles: [] }] }],
    ["empty allowedGroups", { allow: [{ allowedGroups: [] }] }],
    ["blank allowedGroups entry", { allow: [{ allowedGroups: [" "] }] }],
    ["explicitDeny not a list", { allow: [{ allowedRoles: ["ceo"] }], explicitDeny: "payroll" }],
    ["an empty explicitDeny rule", { allow: [{ allowedRoles: ["ceo"] }], explicitDeny: [{}] }],
  ])("denies everything for a malformed policy (%s)", (_label, badPolicy) => {
    const bad = badPolicy as unknown as RetrievalAccessPolicy;
    expect(canRetrieveItem(ceo, item, bad)).toEqual({
      allowed: false,
      reason: "Denied: the retrieval access policy is malformed.",
    });
    expect(filterRetrievableItems(ceo, [item], bad)).toEqual([]);
  });
});

describe("filterRetrievableItems", () => {
  it("returns a new array with the original allowed items in order, without changing any input", () => {
    const frozenItems = docs.map((doc) => Object.freeze({ ...doc, tags: Object.freeze([...(doc.tags ?? [])]) }));
    const frozenPrincipal = Object.freeze({ ...intern, roles: Object.freeze([...intern.roles]), groups: Object.freeze([...intern.groups]) });
    const frozenPolicy = Object.freeze({
      ...companyPolicy,
      allow: Object.freeze(companyPolicy.allow.map((rule) => Object.freeze({ ...rule, folders: rule.folders && Object.freeze([...rule.folders]), tags: rule.tags && Object.freeze([...rule.tags]) }))),
      explicitDeny: Object.freeze(companyPolicy.explicitDeny!.map((rule) => Object.freeze({ ...rule, folders: rule.folders && Object.freeze([...rule.folders]), tags: rule.tags && Object.freeze([...rule.tags]) }))),
    });
    const before = JSON.stringify({ frozenPrincipal, frozenPolicy, frozenItems });

    const result = filterRetrievableItems(frozenPrincipal, frozenItems, frozenPolicy);
    expect(result).not.toBe(frozenItems);
    expect(ids(result)).toEqual(["doc-campaign", "doc-blog", "doc-faq"]);
    expect(result[0]).toBe(frozenItems[3]);
    expect(result[1]).toBe(frozenItems[4]);
    expect(result[2]).toBe(frozenItems[5]);
    expect(JSON.stringify({ frozenPrincipal, frozenPolicy, frozenItems })).toBe(before);
    expect(frozenItems).toHaveLength(8);
  });

  it("drops malformed items from a mixed list without dropping the valid ones", () => {
    const mixed = [
      { id: "ok", path: "marketing/campaigns/q1.md", tags: ["marketing"] },
      null,
      { id: "", path: "marketing/x.md", tags: ["marketing"] },
      { id: "no-path", tags: ["public"] },
      { id: "bad-path", path: "../marketing/x.md", tags: ["marketing"] },
      { id: "public-faq", path: "company/faq.md", tags: ["public"] },
    ] as unknown as RetrievalItemMeta[];
    expect(filterRetrievableItems(intern, mixed, companyPolicy).map((entry) => entry.id)).toEqual(["ok", "public-faq"]);
  });

  it("returns an empty list for non-array items, a missing principal or a malformed policy", () => {
    expect(filterRetrievableItems(intern, null as unknown as RetrievalItemMeta[], companyPolicy)).toEqual([]);
    expect(filterRetrievableItems(null as unknown as RetrievalPrincipal, docs, companyPolicy)).toEqual([]);
    expect(filterRetrievableItems(intern, docs, { allow: [{ folder: ["marketing"] }] } as unknown as RetrievalAccessPolicy)).toEqual([]);
  });
});

describe("validateRetrievalItemMeta and the decision reasons", () => {
  it("accepts item metadata the filter can read: an id alone, a path, tags, or both", () => {
    for (const meta of [
      { id: "doc-1" },
      { id: "doc-2", path: "marketing/campaigns/q1.md" },
      { id: "doc-3", tags: [] },
      { id: "doc-4", path: "company/faq.md", tags: ["public", "#FAQ"] },
      { id: "doc-5", path: "marketing\u00e9/summary.md", tags: ["marketing"] },
    ]) {
      expect(() => validateRetrievalItemMeta(meta), JSON.stringify(meta)).not.toThrow();
    }
  });

  it("refuses item metadata the filter cannot read, with a TypeError", () => {
    const bad: [string, unknown][] = [
      ["not an object", "doc-1"],
      ["null", null],
      ["a list", []],
      ["no id", { path: "marketing/q1.md" }],
      ["a blank id", { id: "   " }],
      ["a non-text id", { id: 7 }],
      ["an id over 200 characters", { id: "x".repeat(201) }],
      ["a non-text path", { id: "doc", path: 5 }],
      ["a traversal path", { id: "doc", path: "../secret/x.md" }],
      ["an absolute path", { id: "doc", path: "/etc/passwd" }],
      ["a percent-encoded traversal", { id: "doc", path: "%2e%2e/x.md" }],
      ["tags that are not a list", { id: "doc", tags: "public" }],
      ["a non-text tag", { id: "doc", tags: [42] }],
      ["an empty tag", { id: "doc", tags: ["  "] }],
      ["a tag over 100 characters", { id: "doc", tags: ["x".repeat(101)] }],
      ["more than 200 tags", { id: "doc", tags: Array.from({ length: 201 }, (_, index) => `tag${index}`) }],
    ];
    for (const [label, meta] of bad) {
      expect(() => validateRetrievalItemMeta(meta), label).toThrow(TypeError);
    }
  });

  it("gives the malformed-item reason the filter returns, and fixed wording for every reason", () => {
    expect(canRetrieveItem(ceo, { id: "doc", path: "../secret/x.md" } as RetrievalItemMeta, companyPolicy)).toEqual({
      allowed: false,
      reason: RETRIEVAL_RBAC_REASONS.malformedItem,
    });
    expect(RETRIEVAL_RBAC_REASONS.malformedItem).toBe("Denied: the item metadata is missing or malformed.");
    for (const reason of Object.values(RETRIEVAL_RBAC_REASONS)) {
      expect(reason.startsWith("Denied: ")).toBe(true);
    }
  });
});
