import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(fileURLToPath(new URL("../public/site.js", import.meta.url)), "utf8");

function makeElement(attrs: Record<string, string> = {}) {
  return {
    attrs: { ...attrs },
    textContent: "",
    disabled: false,
    lang: "",
    getAttribute(name: string) {
      return name in this.attrs ? this.attrs[name] : null;
    },
    setAttribute(name: string, value: string) {
      this.attrs[name] = String(value);
    },
    removeAttribute(name: string) {
      delete this.attrs[name];
    },
    addEventListener() {},
    focus() {},
    querySelector() {
      return null;
    },
  };
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

function boot(
  onAppend: (script: Record<string, unknown>) => void,
  fetchMock: ReturnType<typeof vi.fn>,
  setup?: (sandbox: Record<string, unknown>) => void,
  rootAttrs: Record<string, string> = {},
) {
  const root = makeElement({ lang: "en", "data-ab": "hero.b", "data-ab-preview": "0", ...rootAttrs });
  const status = makeElement();
  const holder = makeElement();
  const button = { disabled: false, textContent: "Save my spot" };
  const listeners: Record<string, (ev: { preventDefault(): void }) => void> = {};
  const form = {
    id: "wl",
    action: "/api/waitlist",
    attrs: {
      "data-form": "waitlist",
      "data-sitekey": "site-key",
      "data-msg-joined": "Joined",
      "data-msg-already": "Already",
      "data-msg-invalid": "Invalid",
      "data-msg-verify": "Verify failed",
      "data-msg-limited": "Limited",
      "data-msg-error": "Error",
      "data-msg-sending": "Sending",
    } as Record<string, string>,
    getAttribute(name: string) {
      return name in this.attrs ? this.attrs[name] : null;
    },
    addEventListener(type: string, fn: (ev: { preventDefault(): void }) => void) {
      listeners[type] = fn;
    },
    querySelector(sel: string) {
      return sel.includes('button[type="submit"]') ? button : null;
    },
    reset: vi.fn(),
  };
  const document = {
    documentElement: root,
    referrer: "",
    querySelector(sel: string) {
      if (sel === '[data-status-for="wl"]') return status;
      if (sel === '[data-turnstile-for="wl"]') return holder;
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel === "form[data-form]") return [form];
      return [];
    },
    getElementById() {
      return null;
    },
    createElement() {
      return { src: "", async: false, defer: false, onerror: null as null | (() => void) };
    },
    head: {
      appendChild(script: Record<string, unknown>) {
        onAppend(script);
      },
    },
    addEventListener() {},
  };
  class FakeFormData {
    entries: [string, string][] = [
      ["email", "new@example.com"],
      ["platforms", "macos"],
    ];
    forEach(cb: (value: string, key: string) => void) {
      for (const [key, value] of this.entries) cb(value, key);
    }
    getAll(key: string) {
      return this.entries.filter((e) => e[0] === key).map((e) => e[1]);
    }
  }
  const sandbox: Record<string, unknown> = {
    console,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
    URLSearchParams,
    FormData: FakeFormData,
    matchMedia: () => ({ matches: false }),
    location: { search: "", pathname: "/ko/", protocol: "https:" },
    document,
    fetch: fetchMock,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  if (setup) setup(sandbox);
  vm.runInContext(source, sandbox);
  return { sandbox, status, button, form, listeners, holder };
}

describe("site.js Turnstile load failure", () => {
  it("shows the verify error, restores the button, and does not submit when the script fails", async () => {
    const fetchMock = vi.fn();
    let appends = 0;
    const { status, button, listeners } = boot((script) => {
      appends++;
      script.onerror?.();
    }, fetchMock);
    await flush(); // let the preload failure settle before submitting

    listeners.submit({ preventDefault() {} });
    await flush();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(status.textContent).toBe("Verify failed");
    expect(status.getAttribute("data-kind")).toBe("error");
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe("Save my spot");
    expect(appends).toBeGreaterThanOrEqual(2); // preload + one retry on submit
  });

  it("retries on the next submit and sends the shown A/B variant", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ok: true, status: "joined" }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    let appends = 0;
    let sandboxRef: Record<string, unknown> | null = null;
    const { sandbox, status, button, listeners } = boot((script) => {
      appends++;
      if (appends === 1) {
        script.onerror?.();
        return;
      }
      if (appends === 2) {
        script.onerror?.();
        return;
      }
      // Third attempt: the external script loads.
      const render = vi.fn((_holder: unknown, options: { callback: (token: string) => void }) => {
        options.callback("token-2");
        return "widget-1";
      });
      sandboxRef = sandbox;
      sandboxRef.turnstile = { render, reset: vi.fn() };
      (sandboxRef.__solumTurnstileReady as () => void)();
    }, fetchMock);
    await flush();

    listeners.submit({ preventDefault() {} });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(status.textContent).toBe("Verify failed");
    expect(button.disabled).toBe(false);

    listeners.submit({ preventDefault() {} });
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0] as unknown[];
    const init = call[1] as { body: string };
    const payload = JSON.parse(init.body) as Record<string, unknown>;
    expect(payload.turnstileToken).toBe("token-2");
    expect(payload.abShown).toBe("hero.b");
    expect(payload.platforms).toEqual(["macos"]);
    expect(status.textContent).toBe("Joined");
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe("Save my spot");
  });

  it("does not hang on Sending when render returns undefined: resets the button and shows the retry state", async () => {
    const fetchMock = vi.fn();
    const render = vi.fn(() => undefined as unknown as string);
    const reset = vi.fn();
    const { status, button, listeners, sandbox } = boot(
      () => {},
      fetchMock,
      (sb) => {
        sb.turnstile = { render, reset };
      },
    );
    await flush(); // pre-render settles without a token

    listeners.submit({ preventDefault() {} });
    await flush();

    expect(fetchMock).not.toHaveBeenCalled(); // no request with an empty token
    expect(status.textContent).toBe("Verify failed");
    expect(status.getAttribute("data-kind")).toBe("error");
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe("Save my spot");

    // Turnstile works again on the next try: the form recovers and submits.
    (sandbox.turnstile as { render: unknown }).render = vi.fn((_holder: unknown, options: { callback: (token: string) => void }) => {
      options.callback("token-after-retry");
      return "widget-2";
    });
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ ok: true, status: "joined" }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    listeners.submit({ preventDefault() {} });
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0] as unknown[];
    const payload = JSON.parse((call[1] as { body: string }).body) as Record<string, unknown>;
    expect(payload.turnstileToken).toBe("token-after-retry");
    expect(payload.abPreview).toBe(false);
    expect(status.textContent).toBe("Joined");
    expect(button.disabled).toBe(false);
  });

  it("sends abPreview true when the page was a ?v= preview", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ok: true, status: "joined" }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    let ref: Record<string, unknown> | null = null;
    const { listeners } = boot(
      (script) => {
        if (!ref) return;
        ref.turnstile = {
          render: (_h: unknown, options: { callback: (t: string) => void }) => {
            options.callback("token-preview");
            return "widget-p";
          },
          reset: vi.fn(),
        };
        (ref.__solumTurnstileReady as () => void)();
      },
      fetchMock,
      (sb) => {
        ref = sb;
      },
      { "data-ab-preview": "1" },
    );
    await flush();
    listeners.submit({ preventDefault() {} });
    await flush();
    const payload = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body) as Record<string, unknown>;
    expect(payload.abPreview).toBe(true);
    expect(payload.abShown).toBe("hero.b");
  });

  it("settles with the verify error when the widget never calls back", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn();
      const render = vi.fn(() => "widget-silent");
      const { status, button, listeners } = boot(
        () => {},
        fetchMock,
        (sb) => {
          sb.turnstile = { render, reset: vi.fn() };
        },
      );
      await vi.advanceTimersByTimeAsync(1);
      listeners.submit({ preventDefault() {} });
      await vi.advanceTimersByTimeAsync(31000); // pre-render bound
      await vi.advanceTimersByTimeAsync(31000); // token retry bound
      expect(fetchMock).not.toHaveBeenCalled();
      expect(status.textContent).toBe("Verify failed");
      expect(button.disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
