import { describe, expect, it } from "vitest";
import {
  SIDEBAR_DEFAULT_SECTIONS, SIDEBAR_LIMITS, SIDEBAR_LAYOUT_VERSION, SIDEBAR_PAGES, SIDEBAR_PROTECTED_PAGES, SIDEBAR_PROTECTED_TARGETS,
  SIDEBAR_SETTINGS_TABS, SIDEBAR_TARGET_KINDS,
  addSidebarItem, addSidebarSection, createDefaultSidebarLayout, isBuiltinSidebarSection, isProtectedSidebarTarget,
  moveSidebarItem, moveSidebarSection, parseSidebarLayout, readSidebarLayout, readSidebarTarget, removeSidebarItem, removeSidebarSection,
  renameSidebarItem, renameSidebarSection, restoreSidebarLayout, serializeSidebarLayout, setSidebarItemHidden, setSidebarItemPinned,
  setSidebarSectionCollapsed, sidebarTargetKey, visibleSidebar,
  type SidebarItem, type SidebarLayout, type SidebarPage, type SidebarTarget,
} from "./sidebarLayout.js";

const sectionOf = (layout: SidebarLayout, id: string) => layout.sections.find((section) => section.id === id)!;
const keysOf = (layout: SidebarLayout, id: string) => sectionOf(layout, id).items.map((item) => sidebarTargetKey(item.target));
const idsOf = (layout: SidebarLayout) => layout.sections.map((section) => section.id);
const pageKeys = (pages: readonly SidebarPage[]) => pages.map((page) => `page:${page}`);
const links = (count: number, offset = 0) =>
  Array.from({ length: count }, (_, i) => ({ id: `link-${offset + i}`, target: { kind: "link", url: `https://example.com/${offset + i}` } }));
const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value as object)) deepFreeze(child);
  }
  return value;
};

describe("createDefaultSidebarLayout", () => {
  it("lists the ten pages of main in the two built-in sections", () => {
    const layout = createDefaultSidebarLayout();
    expect(layout.version).toBe(SIDEBAR_LAYOUT_VERSION);
    expect(idsOf(layout)).toEqual(["workspace", "automation"]);
    expect(keysOf(layout, "workspace")).toEqual(pageKeys(["home", "search", "onedb", "memory", "meetings"]));
    expect(keysOf(layout, "automation")).toEqual(pageKeys(["scheduler", "rules", "connections", "usage", "security"]));
    expect(layout.sections.flatMap((section) => section.items).map((item) => item.id)).toEqual([...SIDEBAR_PAGES].map((page) => `page:${page}`));
    for (const section of layout.sections) {
      expect(section.name).toBeUndefined();
      expect(section.collapsed).toBeUndefined();
      for (const item of section.items) {
        expect(item.label).toBeUndefined();
        expect(item.hidden).toBeUndefined();
        expect(item.pinned).toBeUndefined();
      }
    }
    expect(readSidebarLayout(layout)).toEqual(layout);
    expect(parseSidebarLayout(serializeSidebarLayout(layout))).toEqual(layout);
  });

  it("returns a fresh value each time, so a reset never shares state with an edited layout", () => {
    const first = createDefaultSidebarLayout();
    first.sections[0]!.items.push({ id: "x", target: { kind: "settings", tab: "general" } });
    first.sections[0]!.name = "Changed";
    first.sections.pop();
    expect(createDefaultSidebarLayout()).toEqual({
      version: 1,
      sections: [
        { id: "workspace", items: pageKeys(["home", "search", "onedb", "memory", "meetings"]).map((id) => ({ id, target: { kind: "page", page: id.slice(5) } })) },
        { id: "automation", items: pageKeys(["scheduler", "rules", "connections", "usage", "security"]).map((id) => ({ id, target: { kind: "page", page: id.slice(5) } })) },
      ],
    });
  });

  it("marks Home, Connections and Security as protected pages in the built-in sections", () => {
    expect([...SIDEBAR_PROTECTED_PAGES]).toEqual(["home", "connections", "security"]);
    expect([...SIDEBAR_PROTECTED_TARGETS]).toEqual(["page:home", "page:connections", "page:security"]);
    for (const target of [{ kind: "page", page: "home" }, { kind: "page", page: "connections" }, { kind: "page", page: "security" }] as const) {
      expect(isProtectedSidebarTarget(target)).toBe(true);
    }
    for (const target of [{ kind: "page", page: "search" }, { kind: "settings", tab: "privacy" }, { kind: "link", url: "https://example.com/" }] as const) {
      expect(isProtectedSidebarTarget(target)).toBe(false);
    }
    expect([...SIDEBAR_DEFAULT_SECTIONS]).toEqual(["workspace", "automation"]);
    expect(isBuiltinSidebarSection("workspace")).toBe(true);
    expect(isBuiltinSidebarSection("mine")).toBe(false);
  });
});

describe("sidebarTargetKey and readSidebarTarget", () => {
  it("gives every target kind a stable key", () => {
    expect(sidebarTargetKey({ kind: "page", page: "home" })).toBe("page:home");
    expect(sidebarTargetKey({ kind: "settings", tab: "privacy" })).toBe("settings:privacy");
    expect(sidebarTargetKey({ kind: "view", viewId: "v-1" })).toBe("view:v-1");
    expect(sidebarTargetKey({ kind: "record", recordId: "rec-1" })).toBe("record:rec-1");
    expect(sidebarTargetKey({ kind: "memory", path: "Projects/2026" })).toBe("memory:Projects/2026");
    expect(sidebarTargetKey({ kind: "job", jobId: "job-1" })).toBe("job:job-1");
    expect(sidebarTargetKey({ kind: "command", commandId: "open-palette" })).toBe("command:open-palette");
    expect(sidebarTargetKey({ kind: "link", url: "https://example.com/docs" })).toBe("link:https://example.com/docs");
    expect(new Set([...SIDEBAR_PAGES.map((page) => sidebarTargetKey({ kind: "page", page })), ...SIDEBAR_SETTINGS_TABS.map((tab) => sidebarTargetKey({ kind: "settings", tab }))]).size)
      .toBe(SIDEBAR_PAGES.length + SIDEBAR_SETTINGS_TABS.length);
    expect([...SIDEBAR_TARGET_KINDS]).toEqual(["page", "settings", "view", "record", "memory", "job", "command", "link"]);
  });

  it("normalizes a web link so the same address has one key", () => {
    const a = readSidebarTarget({ kind: "link", url: "  HTTPS://Example.COM:443/docs?a=1#top  " });
    const b = readSidebarTarget({ kind: "link", url: "https://example.com/docs?a=1#top" });
    expect(a).toEqual({ kind: "link", url: "https://example.com/docs?a=1#top" });
    expect(sidebarTargetKey(a)).toBe(sidebarTargetKey(b));
    expect(sidebarTargetKey(readSidebarTarget({ kind: "link", url: "https://example.com" })))
      .toBe(sidebarTargetKey(readSidebarTarget({ kind: "link", url: "https://EXAMPLE.com/" })));
  });

  it("trims ids and drops unknown fields", () => {
    expect(readSidebarTarget({ kind: "view", viewId: "  v-1  ", extra: true })).toEqual({ kind: "view", viewId: "v-1" });
    expect(readSidebarTarget({ kind: "memory", path: " Projects/2026 " })).toEqual({ kind: "memory", path: "Projects/2026" });
    expect(readSidebarTarget({ kind: "command", commandId: "theme:toggle" })).toEqual({ kind: "command", commandId: "theme:toggle" });
  });

  it("refuses unknown kinds and malformed targets", () => {
    expect(() => readSidebarTarget(null)).toThrow(/must be an object/);
    expect(() => readSidebarTarget({ kind: "plugin", pluginId: "p1" })).toThrow(/kind must be one of/);
    expect(() => readSidebarTarget({ kind: "page", page: "settings" })).toThrow(/page must be one of/);
    expect(() => readSidebarTarget({ kind: "page", page: "Home" })).toThrow(/page must be one of/);
    expect(() => readSidebarTarget({ kind: "settings", tab: "sidebar" })).toThrow(/tab must be one of/);
    expect(() => readSidebarTarget({ kind: "view", viewId: "   " })).toThrow(/must not be blank/);
    expect(() => readSidebarTarget({ kind: "view", viewId: "v".repeat(SIDEBAR_LIMITS.targetId + 1) })).toThrow(/at most 200/);
    expect(() => readSidebarTarget({ kind: "record", recordId: "rec\u0000" })).toThrow(/control characters/);
    expect(() => readSidebarTarget({ kind: "memory", path: "Projects/../Secrets" })).toThrow(/must not contain "\.\."/);
    expect(() => readSidebarTarget({ kind: "memory", path: "Projects\\..\\Secrets" })).toThrow(/must not contain "\.\."/);
    expect(() => readSidebarTarget({ kind: "job", jobId: "" })).toThrow(/must be text|must not be blank/);
    expect(() => readSidebarTarget({ kind: "command", commandId: "a\nb" })).toThrow(/control characters/);
  });

  it("refuses links that are not plain http or https addresses", () => {
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi", "mailto:me@example.com", "solum://open", "not a url"]) {
      expect(() => readSidebarTarget({ kind: "link", url }), url).toThrow(/http or https address|web address/);
    }
    expect(() => readSidebarTarget({ kind: "link", url: "https://user:secret@example.com/" })).toThrow(/user name or password/);
    expect(() => readSidebarTarget({ kind: "link", url: `https://example.com/${"a".repeat(SIDEBAR_LIMITS.url)}` })).toThrow(/at most 2048/);
    expect(() => readSidebarTarget({ kind: "link", url: "https://example.com/a\nb" })).toThrow(/control characters/);
  });
});

describe("readSidebarLayout, serializeSidebarLayout and parseSidebarLayout", () => {
  it("returns only the known fields in a fixed order and drops extra fields", () => {
    const stored = {
      version: 1,
      extra: "root",
      sections: [
        {
          id: " workspace ", name: "  Start   here ", collapsed: false, extra: 1,
          items: [{ id: " page:home ", target: { kind: "page", page: "home", extra: true }, label: "  My   home ", hidden: false, pinned: true, extra: "x" }],
        },
        { id: "automation", items: [] },
      ],
    };
    const layout = readSidebarLayout(stored);
    expect(layout).toEqual({
      version: 1,
      sections: [
        { id: "workspace", name: "Start here", items: [{ id: "page:home", target: { kind: "page", page: "home" }, label: "My home", pinned: true }] },
        { id: "automation", items: [] },
      ],
    });
    const text = serializeSidebarLayout(layout);
    expect(text).toBe('{"version":1,"sections":[{"id":"workspace","name":"Start here","items":[{"id":"page:home","target":{"kind":"page","page":"home"},"label":"My home","pinned":true}]},{"id":"automation","items":[]}]}');
    expect(serializeSidebarLayout(parseSidebarLayout(text))).toBe(text);
    expect(text).not.toContain("extra");
  });

  it("accepts custom sections, renamed built-in sections and every target kind", () => {
    let layout = createDefaultSidebarLayout();
    layout = addSidebarSection(layout, { id: "mine", name: "Mine", collapsed: true });
    layout = renameSidebarSection(layout, "workspace", "Start here");
    layout = addSidebarItem(layout, { target: { kind: "link", url: "https://example.com/" }, sectionId: "mine", pinned: true });
    layout = addSidebarItem(layout, { target: { kind: "settings", tab: "privacy" }, label: "Privacy", hidden: true, sectionId: "mine" });
    layout = addSidebarItem(layout, { target: { kind: "view", viewId: "v-1" }, sectionId: "mine" });
    layout = addSidebarItem(layout, { target: { kind: "record", recordId: "rec-1" }, sectionId: "mine" });
    layout = addSidebarItem(layout, { target: { kind: "memory", path: "Projects/2026" }, sectionId: "mine" });
    layout = addSidebarItem(layout, { target: { kind: "job", jobId: "job-1" }, sectionId: "mine" });
    layout = addSidebarItem(layout, { target: { kind: "command", commandId: "toggle-theme" }, sectionId: "mine" });
    expect(readSidebarLayout(layout)).toEqual(layout);
    expect(sectionOf(layout, "mine").items.map((item) => item.target.kind)).toEqual(["link", "settings", "view", "record", "memory", "job", "command"]);
    expect(sectionOf(layout, "mine").collapsed).toBe(true);
    expect(sectionOf(layout, "workspace").name).toBe("Start here");
  });

  it("refuses a wrong version, wrong shape, or a value over a limit", () => {
    const layout = createDefaultSidebarLayout();
    expect(() => readSidebarLayout(null)).toThrow(/must be an object/);
    expect(() => readSidebarLayout([])).toThrow(/must be an object/);
    expect(() => readSidebarLayout({ version: 2, sections: layout.sections })).toThrow(/version 1/);
    expect(() => readSidebarLayout({ sections: layout.sections })).toThrow(/version 1/);
    expect(() => readSidebarLayout({ version: 1 })).toThrow(/sections must be a list/);
    expect(() => readSidebarLayout({ version: 1, sections: [] })).toThrow(/at least one section/);
    expect(() => readSidebarLayout({ version: 1, sections: Array.from({ length: SIDEBAR_LIMITS.sections + 1 }, (_, i) => ({ id: `s-${i}`, name: "S", items: [] })) })).toThrow(/at most 24 sections/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: " ", items: [] }] })).toThrow(/must not be blank/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace" }] })).toThrow(/items must be a list/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace", collapsed: "yes", items: [] }] })).toThrow(/collapsed must be true or false/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "mine", items: [] }] })).toThrow(/name is required for a custom section/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "automation", items: [] }, { id: "workspace", items: links(SIDEBAR_LIMITS.itemsPerSection + 1) }] })).toThrow(/at most 100 items/);
    expect(() => readSidebarLayout({ version: 1, sections: [
      { id: "a", name: "A", items: links(80, 0) }, { id: "b", name: "B", items: links(80, 80) }, { id: "c", name: "C", items: links(80, 160) },
    ] })).toThrow(/at most 200 items/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: [{ id: "x", target: { kind: "page", page: "home" }, hidden: "yes" }] }] })).toThrow(/hidden must be true or false/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: [{ id: "x", target: { kind: "page", page: "home" }, pinned: 1 }] }] })).toThrow(/pinned must be true or false/);
  });

  it("refuses duplicate section ids, duplicate item ids and duplicate targets", () => {
    const target = (page: SidebarPage) => ({ kind: "page", page });
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: [] }, { id: "workspace", items: [] }] })).toThrow(/more than one sidebar section/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: [{ id: "same", target: target("home") }] }, { id: "automation", items: [{ id: "same", target: target("security") }] }] })).toThrow(/more than one sidebar item with id "same"/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: [{ id: "a", target: target("home") }, { id: "b", target: target("home") }] }] })).toThrow(/already has an item for page:home/);
  });

  it("refuses control characters and text over the label and id limits", () => {
    const target = { kind: "page", page: "home" };
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: [{ id: "a", target, label: "two\nlines" }] }] })).toThrow(/control characters/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: [{ id: "a", target, label: "가".repeat(SIDEBAR_LIMITS.label + 1) }] }] })).toThrow(/at most 60 characters/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace", name: "x".repeat(SIDEBAR_LIMITS.label + 1), items: [] }] })).toThrow(/at most 60 characters/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: [{ id: "i".repeat(SIDEBAR_LIMITS.id + 1), target }] }] })).toThrow(/at most 240 characters/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: [{ id: "bad\u0007id", target }] }] })).toThrow(/control characters/);
    expect(() => readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: [{ id: "a", target, label: 5 }] }] })).toThrow(/label must be text/);
  });

  it("refuses text that is not JSON or not a layout", () => {
    expect(() => parseSidebarLayout("{not json")).toThrow(/valid JSON/);
    expect(() => parseSidebarLayout(JSON.stringify({ version: 2, sections: [] }))).toThrow(/version 1/);
    expect(() => parseSidebarLayout(42 as unknown as string)).toThrow(/JSON text/);
  });
});

describe("restoreSidebarLayout", () => {
  it("keeps a valid stored layout as it is, with no repair", () => {
    const layout = createDefaultSidebarLayout();
    expect(restoreSidebarLayout(layout)).toEqual({ layout, usedDefault: false, repaired: false, ignored: 0 });
    let edited = addSidebarSection(layout, { id: "mine", name: "Mine", collapsed: true });
    edited = renameSidebarSection(edited, "workspace", "Start here");
    edited = addSidebarItem(edited, { target: { kind: "link", url: "https://example.com/docs" }, label: "Docs", pinned: true, sectionId: "mine" });
    edited = addSidebarItem(edited, { target: { kind: "settings", tab: "privacy" }, label: "Privacy", hidden: true });
    edited = setSidebarItemHidden(edited, "page:home", true);
    edited = moveSidebarSection(edited, "mine", 0);
    const stored = JSON.parse(serializeSidebarLayout(edited));
    const restored = restoreSidebarLayout(stored);
    expect(restored).toEqual({ layout: edited, usedDefault: false, repaired: false, ignored: 0 });
  });

  it("returns a fresh default layout for a value it cannot read at all", () => {
    const unreadable: unknown[] = [undefined, null, "sidebar", 42, [], {}, { version: 0, sections: [] }, { version: 2, sections: [] }, { version: 1 }, { version: 1, sections: [] }];
    for (const stored of unreadable) {
      const restored = restoreSidebarLayout(stored);
      expect(restored.usedDefault, JSON.stringify(stored)).toBe(true);
      expect(restored.repaired).toBe(true);
      expect(restored.layout).toEqual(createDefaultSidebarLayout());
    }
    const unknown = restoreSidebarLayout({ version: 2, sections: [{ id: "workspace", items: [{ id: "page:home", target: { kind: "page", page: "home" } }] }] });
    expect(unknown.layout).toEqual(createDefaultSidebarLayout());
  });

  it("leaves out unknown target kinds, malformed items and unreadable sections, counting them", () => {
    const stored = {
      version: 1,
      sections: [
        {
          id: "workspace",
          items: [
            { id: "page:home", target: { kind: "page", page: "home" } },
            { id: "plugin-1", target: { kind: "plugin", pluginId: "p1" } },
            "not an item",
            { id: "no-target" },
            { id: "bad-link", target: { kind: "link", url: "javascript:alert(1)" } },
            { id: "page:search", target: { kind: "page", page: "search" } },
          ],
        },
        { id: "automation", items: [] },
        { id: "broken", name: "Broken", items: "not a list" },
      ],
    };
    const restored = restoreSidebarLayout(stored);
    expect(restored.usedDefault).toBe(false);
    expect(restored.repaired).toBe(true);
    expect(restored.ignored).toBe(5);
    expect(keysOf(restored.layout, "workspace")).toEqual(["page:home", "page:search"]);
    expect(keysOf(restored.layout, "automation")).toEqual(["page:connections", "page:security"]);
    expect(idsOf(restored.layout)).toEqual(["workspace", "automation"]);
    expect(readSidebarLayout(restored.layout)).toEqual(restored.layout);
  });

  it("removes duplicate section ids, item ids and targets, keeping the first one", () => {
    const stored = {
      version: 1,
      sections: [
        {
          id: "workspace",
          items: [
            { id: "page:home", target: { kind: "page", page: "home" } },
            { id: "dup", target: { kind: "settings", tab: "privacy" } },
            { id: "dup", target: { kind: "settings", tab: "usage" } },
            { id: "also-privacy", target: { kind: "settings", tab: "privacy" } },
          ],
        },
        { id: "workspace", items: [{ id: "page:memory", target: { kind: "page", page: "memory" } }] },
        { id: "automation", items: [{ id: "page:connections", target: { kind: "page", page: "connections" } }, { id: "page:security", target: { kind: "page", page: "security" } }] },
      ],
    };
    const restored = restoreSidebarLayout(stored);
    expect(restored.repaired).toBe(true);
    expect(restored.ignored).toBe(3);
    expect(idsOf(restored.layout)).toEqual(["workspace", "automation"]);
    expect(keysOf(restored.layout, "workspace")).toEqual(["page:home", "settings:privacy"]);
    expect(sectionOf(restored.layout, "workspace").items[1]).toEqual({ id: "dup", target: { kind: "settings", tab: "privacy" } });
  });

  it("puts a missing protected page back in its default position, but does not restore ordinary pages", () => {
    const stored = {
      version: 1,
      sections: [
        { id: "workspace", items: [{ id: "page:memory", target: { kind: "page", page: "memory" } }, { id: "page:search", target: { kind: "page", page: "search" } }] },
        { id: "automation", items: [{ id: "page:usage", target: { kind: "page", page: "usage" } }, { id: "page:security", target: { kind: "page", page: "security" } }] },
      ],
    };
    const restored = restoreSidebarLayout(stored);
    expect(restored.repaired).toBe(true);
    expect(keysOf(restored.layout, "workspace")).toEqual(["page:home", "page:memory", "page:search"]);
    expect(keysOf(restored.layout, "automation")).toEqual(["page:connections", "page:usage", "page:security"]);
    const home = sectionOf(restored.layout, "workspace").items[0]!;
    expect(home).toEqual({ id: "page:home", target: { kind: "page", page: "home" } });
    expect(readSidebarLayout(restored.layout)).toEqual(restored.layout);
  });

  it("keeps a hidden protected page hidden and in its place", () => {
    let layout = setSidebarItemHidden(createDefaultSidebarLayout(), "page:home", true);
    layout = setSidebarItemHidden(layout, "page:security", true);
    const restored = restoreSidebarLayout(JSON.parse(serializeSidebarLayout(layout)));
    expect(restored.repaired).toBe(false);
    expect(restored.layout).toEqual(layout);
    expect(sectionOf(restored.layout, "workspace").items[0]).toEqual({ id: "page:home", target: { kind: "page", page: "home" }, hidden: true });
    expect(keysOf(restored.layout, "workspace").filter((key) => key === "page:home")).toHaveLength(1);
  });

  it("puts a missing built-in section back when a protected page needs it, and keeps custom sections", () => {
    const stored = {
      version: 1,
      sections: [{ id: "mine", name: "Mine", items: [{ id: "com", target: { kind: "command", commandId: "open-palette" } }] }],
    };
    const restored = restoreSidebarLayout(stored);
    expect(idsOf(restored.layout)).toEqual(["workspace", "automation", "mine"]);
    expect(keysOf(restored.layout, "workspace")).toEqual(["page:home"]);
    expect(keysOf(restored.layout, "automation")).toEqual(["page:connections", "page:security"]);
    expect(keysOf(restored.layout, "mine")).toEqual(["command:open-palette"]);
    expect(readSidebarLayout(restored.layout)).toEqual(restored.layout);
  });

  it("cleans labels and names, cuts a long label, and drops an unnamed custom section", () => {
    const stored = {
      version: 1,
      sections: [
        {
          id: "workspace", name: "Work\t space", collapsed: "yes",
          items: [{ id: "page:home", target: { kind: "page", page: "home" }, label: "  Start\n here ", hidden: false, pinned: true }],
        },
        { id: "automation", items: [{ id: "page:connections", target: { kind: "page", page: "connections" } }, { id: "page:security", target: { kind: "page", page: "security" } }] },
        { id: "blank", name: "   ", items: [{ id: "x", target: { kind: "settings", tab: "general" } }] },
        { id: "long", name: "L", items: [{ id: "page:memory", target: { kind: "page", page: "memory" }, label: "가".repeat(SIDEBAR_LIMITS.label + 1) }] },
      ],
    };
    const restored = restoreSidebarLayout(stored);
    expect(restored.repaired).toBe(true);
    expect(restored.ignored).toBe(1);
    const workspace = sectionOf(restored.layout, "workspace");
    expect(workspace.name).toBe("Work space");
    expect(workspace.collapsed).toBeUndefined();
    const home = workspace.items[0]!;
    expect(home.label).toBe("Start here");
    expect(home.pinned).toBe(true);
    expect("hidden" in home).toBe(false);
    expect(sectionOf(restored.layout, "long").items[0]!.label).toBe(`${"가".repeat(SIDEBAR_LIMITS.label - 1)}…`);
    expect(idsOf(restored.layout)).toEqual(["workspace", "automation", "long"]);
    expect(readSidebarLayout(restored.layout)).toEqual(restored.layout);
  });

  it("derives a missing or bad item id from the target key, and keeps the target key while it fits", () => {
    const longLink = `https://example.com/${"a".repeat(260)}`;
    const stored = {
      version: 1,
      sections: [
        {
          id: "workspace",
          items: [
            { id: "page:home", target: { kind: "page", page: "home" } },
            { target: { kind: "settings", tab: "privacy" } },
            { id: "bad\nid", target: { kind: "view", viewId: "v-1" } },
            { target: { kind: "link", url: longLink } },
          ],
        },
        { id: "automation", items: [{ id: "page:connections", target: { kind: "page", page: "connections" } }, { id: "page:security", target: { kind: "page", page: "security" } }] },
      ],
    };
    const restored = restoreSidebarLayout(stored);
    expect(restored.repaired).toBe(true);
    expect(sectionOf(restored.layout, "workspace").items.map((item) => item.id)).toEqual(["page:home", "settings:privacy", "view:v-1", "link-1"]);
    expect(readSidebarLayout(restored.layout)).toEqual(restored.layout);
  });

  it("leaves out items over the limits and still returns a valid layout with the protected pages", () => {
    const oneHundredOne = restoreSidebarLayout({ version: 1, sections: [{ id: "workspace", items: links(SIDEBAR_LIMITS.itemsPerSection + 1) }] });
    expect(oneHundredOne.ignored).toBe(2);
    expect(readSidebarLayout(oneHundredOne.layout)).toEqual(oneHundredOne.layout);
    expect(sectionOf(oneHundredOne.layout, "workspace").items).toHaveLength(100);
    expect(sectionOf(oneHundredOne.layout, "workspace").items.some((item) => item.target.kind === "page" && item.target.page === "home")).toBe(true);
    expect(oneHundredOne.layout.sections.flatMap((section) => section.items).filter((item) => item.target.kind === "link")).toHaveLength(99);

    const twoHundred = restoreSidebarLayout({
      version: 1,
      sections: [{ id: "workspace", items: links(100, 0) }, { id: "automation", items: links(100, 100) }],
    });
    expect(readSidebarLayout(twoHundred.layout)).toEqual(twoHundred.layout);
    const all = twoHundred.layout.sections.flatMap((section) => section.items);
    expect(all).toHaveLength(200);
    expect(all.map((item) => item.id)).toEqual(expect.arrayContaining(["page:home", "page:connections", "page:security"]));
    expect(twoHundred.ignored).toBe(3);
  });

  it("does not change the stored value it is given", () => {
    const stored = deepFreeze({
      version: 1,
      sections: [{ id: "workspace", items: [{ id: "page:memory", target: { kind: "page", page: "memory" } }, { id: "link-x", target: { kind: "link", url: "https://example.com/x" } }] }],
    });
    const snapshot = JSON.stringify(stored);
    const restored = restoreSidebarLayout(stored);
    expect(restored.usedDefault).toBe(false);
    expect(JSON.stringify(stored)).toBe(snapshot);
    expect(keysOf(restored.layout, "workspace")).toEqual(["page:home", "page:memory", "link:https://example.com/x"]);
  });
});

describe("editing operations", () => {
  it("adds items of every target kind and never adds the same target twice", () => {
    let layout = createDefaultSidebarLayout();
    layout = addSidebarItem(layout, { target: { kind: "link", url: "https://example.com/docs" } });
    layout = addSidebarItem(layout, { target: { kind: "settings", tab: "privacy" }, label: "Privacy settings" });
    layout = addSidebarItem(layout, { target: { kind: "view", viewId: "v-1" }, sectionId: "automation" });
    layout = addSidebarItem(layout, { target: { kind: "record", recordId: "rec-1" } });
    layout = addSidebarItem(layout, { target: { kind: "memory", path: "Projects/2026" } });
    layout = addSidebarItem(layout, { target: { kind: "job", jobId: "job-1" }, sectionId: "automation" });
    layout = addSidebarItem(layout, { target: { kind: "command", commandId: "palette:toggle-theme" } });
    expect(sectionOf(layout, "workspace").items.slice(5).map((item) => item.id))
      .toEqual(["link:https://example.com/docs", "settings:privacy", "record:rec-1", "memory:Projects/2026", "command:palette:toggle-theme"]);
    expect(sectionOf(layout, "workspace").items[6]).toEqual({ id: "settings:privacy", target: { kind: "settings", tab: "privacy" }, label: "Privacy settings" });
    expect(sectionOf(layout, "automation").items.slice(5).map((item) => item.id)).toEqual(["view:v-1", "job:job-1"]);
    const again = addSidebarItem(layout, { target: { kind: "link", url: "HTTPS://EXAMPLE.COM/docs" } });
    expect(again).toEqual(layout);
    expect(addSidebarItem(layout, { target: { kind: "settings", tab: "privacy" }, sectionId: "automation" })).toEqual(layout);
    expect(readSidebarLayout(layout)).toEqual(layout);
  });

  it("validates what is added, accepts a custom id, label and flags, and refuses a missing section or a full layout", () => {
    const layout = createDefaultSidebarLayout();
    const added = addSidebarItem(layout, { target: { kind: "view", viewId: "v-9" }, id: "my-view", label: "  My  view  ", hidden: false, pinned: true });
    const item = sectionOf(added, "workspace").items.at(-1)!;
    expect(item).toEqual({ id: "my-view", target: { kind: "view", viewId: "v-9" }, label: "My view", pinned: true });
    expect("hidden" in item).toBe(false);
    expect(() => addSidebarItem(layout, { target: { kind: "view", viewId: "v-9" }, id: "page:home" })).toThrow(/already a sidebar item with id "page:home"/);
    expect(() => addSidebarItem(layout, { target: { kind: "view", viewId: "v-9" }, sectionId: "nope" })).toThrow(/no sidebar section "nope"/);
    expect(() => addSidebarItem(layout, { target: { kind: "view", viewId: "v-9" }, label: "x".repeat(SIDEBAR_LIMITS.label + 1) })).toThrow(/at most 60 characters/);
    expect(() => addSidebarItem(layout, { target: { kind: "link", url: "javascript:alert(1)" } })).toThrow(/http or https/);
    expect(() => addSidebarItem(layout, { target: { kind: "view", viewId: "v-9" }, hidden: "yes" as unknown as boolean })).toThrow(/hidden must be true or false/);
    expect(() => addSidebarItem(layout, null as unknown as Parameters<typeof addSidebarItem>[1])).toThrow(/must be an object/);

    const full = readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: links(SIDEBAR_LIMITS.itemsPerSection) }] });
    expect(() => addSidebarItem(full, { target: { kind: "settings", tab: "general" } })).toThrow(/at most 100 items/);
    const both = readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: links(100, 0) }, { id: "automation", items: links(100, 100) }] });
    expect(() => addSidebarItem(both, { target: { kind: "settings", tab: "general" } })).toThrow(/at most 200 items/);
  });

  it("removes a custom item, keeps the layout on an unknown id, and refuses to remove a protected page", () => {
    let layout = addSidebarItem(createDefaultSidebarLayout(), { target: { kind: "link", url: "https://example.com/" } });
    layout = removeSidebarItem(layout, "link:https://example.com/");
    expect(layout).toEqual(createDefaultSidebarLayout());
    expect(removeSidebarItem(layout, "missing")).toEqual(layout);
    expect(() => removeSidebarItem(layout, "page:home")).toThrow(/page:home .*cannot be removed.*Hide it instead/);
    expect(() => removeSidebarItem(layout, "page:connections")).toThrow(/cannot be removed/);
    expect(() => removeSidebarItem(layout, "page:security")).toThrow(/cannot be removed/);
    expect(removeSidebarItem(layout, "page:search")).toEqual({ version: 1, sections: [
      { id: "workspace", items: [{ id: "page:home", target: { kind: "page", page: "home" } }, { id: "page:onedb", target: { kind: "page", page: "onedb" } }, { id: "page:memory", target: { kind: "page", page: "memory" } }, { id: "page:meetings", target: { kind: "page", page: "meetings" } }] },
      sectionOf(layout, "automation"),
    ] });
  });

  it("hides, shows and pins items without deleting them, protected pages included", () => {
    let layout = setSidebarItemHidden(createDefaultSidebarLayout(), "page:connections", true);
    expect(sectionOf(layout, "automation").items.find((item) => item.id === "page:connections")).toEqual({ id: "page:connections", target: { kind: "page", page: "connections" }, hidden: true });
    expect(visibleSidebar(layout)[1]!.items.map((item) => item.id)).toEqual(["page:scheduler", "page:rules", "page:usage", "page:security"]);
    const shown = setSidebarItemHidden(layout, "page:connections", false);
    expect(shown).toEqual(createDefaultSidebarLayout());
    const homeHidden = setSidebarItemHidden(layout, "page:home", true);
    expect(sectionOf(homeHidden, "workspace").items[0]!.hidden).toBe(true);
    expect(keysOf(homeHidden, "workspace")).toEqual(pageKeys(["home", "search", "onedb", "memory", "meetings"]));

    let pinned = setSidebarItemPinned(createDefaultSidebarLayout(), "page:meetings", true);
    pinned = setSidebarItemPinned(pinned, "page:memory", true);
    expect(sectionOf(pinned, "workspace").items.at(-2)).toEqual({ id: "page:memory", target: { kind: "page", page: "memory" }, pinned: true });
    expect(visibleSidebar(pinned)[0]!.items.map((item) => item.id)).toEqual(["page:memory", "page:meetings", "page:home", "page:search", "page:onedb"]);
    expect(setSidebarItemPinned(pinned, "page:meetings", false)).toEqual(setSidebarItemPinned(createDefaultSidebarLayout(), "page:memory", true));
    expect(setSidebarItemHidden(layout, "missing", true)).toEqual(layout);
    expect(setSidebarItemPinned(layout, "missing", true)).toEqual(layout);
    expect(() => setSidebarItemHidden(layout, "page:home", "yes" as unknown as boolean)).toThrow(/hidden must be true or false/);
    expect(() => setSidebarItemPinned(layout, "page:home", 1 as unknown as boolean)).toThrow(/pinned must be true or false/);
  });

  it("renames an item, and renames a section while keeping a name on custom sections", () => {
    let layout = renameSidebarItem(createDefaultSidebarLayout(), "page:home", "  Start  ");
    expect(sectionOf(layout, "workspace").items[0]).toEqual({ id: "page:home", target: { kind: "page", page: "home" }, label: "Start" });
    expect(renameSidebarItem(layout, "page:home", null)).toEqual(createDefaultSidebarLayout());
    expect(renameSidebarItem(layout, "page:home", "   ")).toEqual(createDefaultSidebarLayout());
    expect(renameSidebarItem(layout, "missing", "X")).toEqual(layout);
    expect(() => renameSidebarItem(layout, "page:home", "x".repeat(SIDEBAR_LIMITS.label + 1))).toThrow(/at most 60 characters/);
    expect(() => renameSidebarItem(layout, "page:home", 5 as unknown as string)).toThrow(/label must be text or null/);

    layout = renameSidebarSection(createDefaultSidebarLayout(), "workspace", "Start here");
    expect(sectionOf(layout, "workspace").name).toBe("Start here");
    expect(renameSidebarSection(layout, "workspace", null)).toEqual(createDefaultSidebarLayout());
    expect(renameSidebarSection(layout, "workspace", "   ")).toEqual(createDefaultSidebarLayout());
    const custom = addSidebarSection(createDefaultSidebarLayout(), { id: "mine", name: "Mine" });
    expect(sectionOf(renameSidebarSection(custom, "mine", "  My   things "), "mine").name).toBe("My things");
    expect(() => renameSidebarSection(custom, "mine", null)).toThrow(/needs a name/);
    expect(() => renameSidebarSection(custom, "mine", "  ")).toThrow(/needs a name/);
    expect(renameSidebarSection(custom, "nope", "X")).toEqual(custom);
  });

  it("moves an item within and across sections, clamping the index and leaving the input untouched", () => {
    const original = createDefaultSidebarLayout();
    let layout = moveSidebarItem(original, "page:meetings", { sectionId: "workspace", index: 0 });
    expect(keysOf(layout, "workspace")).toEqual(pageKeys(["meetings", "home", "search", "onedb", "memory"]));
    layout = moveSidebarItem(layout, "page:meetings", { sectionId: "automation", index: 1 });
    expect(keysOf(layout, "automation")).toEqual(pageKeys(["scheduler", "meetings", "rules", "connections", "usage", "security"]));
    expect(keysOf(layout, "workspace")).toEqual(pageKeys(["home", "search", "onedb", "memory"]));
    layout = moveSidebarItem(layout, "page:meetings", { sectionId: "automation", index: 99 });
    expect(keysOf(layout, "automation").at(-1)).toBe("page:meetings");
    layout = moveSidebarItem(layout, "page:meetings", { sectionId: "workspace" });
    expect(keysOf(layout, "workspace").at(-1)).toBe("page:meetings");
    expect(original).toEqual(createDefaultSidebarLayout());
    expect(moveSidebarItem(layout, "missing", { sectionId: "workspace", index: 0 })).toEqual(layout);
    expect(() => moveSidebarItem(layout, "page:home", { sectionId: "nope" })).toThrow(/no sidebar section "nope"/);
    expect(() => moveSidebarItem(layout, "page:home", { sectionId: "workspace", index: -1 })).toThrow(/whole number/);
    expect(() => moveSidebarItem(layout, "page:home", { sectionId: "workspace", index: 1.5 })).toThrow(/whole number/);
    const full = readSidebarLayout({ version: 1, sections: [{ id: "workspace", items: links(100) }, { id: "automation", items: [{ id: "only", target: { kind: "settings", tab: "general" } }] }] });
    expect(moveSidebarItem(full, "link-0", { sectionId: "automation" }).sections[1]!.items).toHaveLength(2);
    expect(moveSidebarItem(full, "link-0", { sectionId: "workspace", index: 5 }).sections[0]!.items[5]!.id).toBe("link-0");
    expect(() => moveSidebarItem(full, "only", { sectionId: "workspace" })).toThrow(/at most 100 items/);
  });

  it("moves sections, built-in ones included, and clamps the index", () => {
    let layout = moveSidebarSection(createDefaultSidebarLayout(), "automation", 0);
    expect(idsOf(layout)).toEqual(["automation", "workspace"]);
    layout = moveSidebarSection(layout, "automation", 5);
    expect(idsOf(layout)).toEqual(["workspace", "automation"]);
    expect(moveSidebarSection(layout, "missing", 0)).toEqual(layout);
    expect(() => moveSidebarSection(layout, "workspace", -1)).toThrow(/whole number/);
    expect(() => moveSidebarSection(layout, "workspace", 0.5)).toThrow(/whole number/);
  });

  it("adds custom sections and removes them, returning a protected page to its default section", () => {
    let layout = addSidebarSection(createDefaultSidebarLayout(), { id: "mine", name: "  My group ", collapsed: true });
    expect(layout.sections[2]).toEqual({ id: "mine", name: "My group", collapsed: true, items: [] });
    expect(() => addSidebarSection(layout, { id: "mine", name: "Again" })).toThrow(/already a sidebar section "mine"/);
    expect(() => addSidebarSection(layout, { id: "workspace", name: "Again" })).toThrow(/built-in section id/);
    expect(() => addSidebarSection(layout, { id: "blank", name: "   " })).toThrow(/needs a name/);
    expect(() => addSidebarSection(layout, { id: "x", name: "X", collapsed: "yes" as unknown as boolean })).toThrow(/collapsed must be true or false/);
    expect(idsOf(layout)).toEqual(["workspace", "automation", "mine"]);

    layout = addSidebarSection(createDefaultSidebarLayout(), { id: "mine", name: "Mine" });
    layout = addSidebarItem(layout, { target: { kind: "link", url: "https://example.com/mine" }, sectionId: "mine" });
    layout = moveSidebarItem(layout, "page:security", { sectionId: "mine" });
    layout = setSidebarItemHidden(layout, "page:security", true);
    expect(keysOf(layout, "mine")).toEqual(["link:https://example.com/mine", "page:security"]);
    const removed = removeSidebarSection(layout, "mine");
    expect(idsOf(removed)).toEqual(["workspace", "automation"]);
    expect(keysOf(removed, "automation")).toEqual(pageKeys(["scheduler", "rules", "connections", "usage", "security"]));
    expect(sectionOf(removed, "automation").items.at(-1)).toEqual({ id: "page:security", target: { kind: "page", page: "security" }, hidden: true });
    expect(() => removeSidebarSection(removed, "workspace")).toThrow(/built in and cannot be removed/);
    expect(removeSidebarSection(removed, "missing")).toEqual(removed);
    expect(readSidebarLayout(removed)).toEqual(removed);
  });

  it("folds a section and shows only its pinned items while folded", () => {
    let layout = setSidebarItemPinned(createDefaultSidebarLayout(), "page:memory", true);
    layout = setSidebarSectionCollapsed(layout, "workspace", true);
    const visible = visibleSidebar(layout);
    expect(visible[0]).toEqual({
      id: "workspace", collapsed: true,
      items: [{ id: "page:memory", target: { kind: "page", page: "memory" }, pinned: true, available: true }],
    });
    expect(visible[1]!.collapsed).toBe(false);
    expect(visible[1]!.items.map((item) => item.id)).toEqual(pageKeys(["scheduler", "rules", "connections", "usage", "security"]));
    const unfolded = setSidebarSectionCollapsed(layout, "workspace", false);
    expect(visibleSidebar(unfolded)[0]!.collapsed).toBe(false);
    expect(visibleSidebar(unfolded)[0]!.items).toHaveLength(5);
    const empty = visibleSidebar(setSidebarSectionCollapsed(createDefaultSidebarLayout(), "automation", true));
    expect(empty[1]).toEqual({ id: "automation", collapsed: true, items: [] });
    expect(setSidebarSectionCollapsed(layout, "missing", true)).toEqual(layout);
    expect(() => setSidebarSectionCollapsed(layout, "workspace", "yes" as unknown as boolean)).toThrow(/collapsed must be true or false/);
    const renamed = renameSidebarSection(createDefaultSidebarLayout(), "workspace", "Start here");
    expect(visibleSidebar(renamed)[0]!.name).toBe("Start here");
  });

  it("marks an item whose target is gone as unavailable without dropping it", () => {
    let layout = addSidebarItem(createDefaultSidebarLayout(), { target: { kind: "view", viewId: "v-gone" }, label: "Old view" });
    layout = addSidebarItem(layout, { target: { kind: "link", url: "https://example.com/" } });
    const gone = new Set<string>(["view:v-gone", "link:https://example.com/"]);
    const exists = (target: SidebarTarget) => !gone.has(sidebarTargetKey(target));
    const visible = visibleSidebar(layout, { exists });
    const workspace = visible[0]!.items;
    expect(workspace.map((item) => item.id)).toContain("view:v-gone");
    expect(workspace.find((item) => item.id === "view:v-gone")).toMatchObject({ label: "Old view", available: false });
    expect(workspace.find((item) => item.id === "link:https://example.com/")!.available).toBe(false);
    expect(workspace.find((item) => item.id === "page:home")!.available).toBe(true);
    expect(visibleSidebar(layout)[0]!.items.every((item) => item.available)).toBe(true);
  });

  it("never changes the layout array it is passed", () => {
    const layout = deepFreeze(createDefaultSidebarLayout());
    const snapshot = JSON.stringify(layout);
    let next: SidebarLayout = addSidebarItem(layout, { target: { kind: "settings", tab: "privacy" }, pinned: true });
    next = moveSidebarItem(next, "page:home", { sectionId: "automation", index: 0 });
    next = removeSidebarItem(next, "page:search");
    next = addSidebarSection(next, { id: "mine", name: "Mine" });
    next = renameSidebarSection(next, "workspace", "Start here");
    next = setSidebarSectionCollapsed(next, "automation", true);
    expect(JSON.stringify(layout)).toBe(snapshot);
    expect(JSON.stringify(layout)).toBe(JSON.stringify(createDefaultSidebarLayout()));
    expect(readSidebarLayout(next)).toEqual(next);
    const items: SidebarItem[] = next.sections.flatMap((section) => section.items);
    expect(items.length).toBeGreaterThan(0);
  });
});
