(function () {
  var root = document.documentElement;

  // Appearance toggle: light <-> dark, remembered on this device.
  var toggle = document.querySelector("[data-theme-toggle]");
  if (toggle) {
    toggle.addEventListener("click", function () {
      var current = root.getAttribute("data-theme");
      if (!current) current = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      var next = current === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try { localStorage.setItem("solum_theme", next); } catch (e) {}
    });
  }

  // Remember a language picked by hand, so "/" does not redirect again.
  document.querySelectorAll("[data-set-lang]").forEach(function (a) {
    a.addEventListener("click", function () {
      var lang = a.getAttribute("data-set-lang");
      document.cookie = "solum_lang=" + lang + "; Path=/; Max-Age=31536000; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : "");
    });
  });

  // Gentle reveal on scroll.
  var reveals = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); }
      });
    }, { rootMargin: "0px 0px -8% 0px" });
    reveals.forEach(function (el) { io.observe(el); });
  } else {
    reveals.forEach(function (el) { el.classList.add("in"); });
  }

  // Forms
  var turnstileLoading = null;
  function loadTurnstile() {
    if (window.turnstile && typeof window.turnstile.render === "function") return Promise.resolve();
    if (turnstileLoading) return turnstileLoading;
    turnstileLoading = new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () { fail(); }, 10000);
      function fail() {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        var err = new Error("turnstile script did not load");
        err.solumTurnstile = true;
        reject(err);
      }
      window.__solumTurnstileReady = function () {
        if (settled) return;
        if (window.turnstile && typeof window.turnstile.render === "function") {
          settled = true;
          clearTimeout(timer);
          resolve();
        } else {
          fail();
        }
      };
      var s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__solumTurnstileReady";
      s.async = true;
      s.defer = true;
      s.onerror = fail;
      document.head.appendChild(s);
    });
    // A failed load clears the cache so the next submit tries again; the preload
    // rejection is also marked handled in case no submit follows.
    var loading = turnstileLoading;
    loading.catch(function () { if (turnstileLoading === loading) turnstileLoading = null; });
    return loading;
  }

  function sourceTag() {
    var p = new URLSearchParams(location.search);
    return p.get("utm_source") || p.get("ref") || p.get("source") || "";
  }

  document.querySelectorAll("form[data-form]").forEach(function (form) {
    var kind = form.getAttribute("data-form");
    var id = form.id;
    var status = document.querySelector('[data-status-for="' + id + '"]');
    var holder = document.querySelector('[data-turnstile-for="' + id + '"]');
    var siteKey = form.getAttribute("data-sitekey");
    var widgetId = null;
    var button = form.querySelector('button[type="submit"]');
    var buttonText = button ? button.textContent : "";

    function say(text, kindOf) {
      if (!status) return;
      status.textContent = text;
      status.setAttribute("data-kind", kindOf || "");
    }

    // Draws the widget and settles with a token or "". It always settles: an
    // undefined widget id, a missing render(), a callback error, Turnstile's
    // timeout, or our own bound all resolve "" instead of waiting forever.
    function renderWidget() {
      return new Promise(function (resolve) {
        var settled = false;
        var timer = setTimeout(function () { finish(""); }, 30000);
        function finish(t) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(t || "");
        }
        if (!window.turnstile || typeof window.turnstile.render !== "function") {
          widgetId = null;
          finish("");
          return;
        }
        var dark = root.getAttribute("data-theme") === "dark" || (!root.getAttribute("data-theme") && matchMedia("(prefers-color-scheme: dark)").matches);
        var id;
        try {
          id = window.turnstile.render(holder, {
            sitekey: siteKey,
            action: kind,
            theme: dark ? "dark" : "light",
            appearance: "interaction-only",
            callback: function (t) { finish(t); },
            "error-callback": function () { finish(""); },
            "timeout-callback": function () { finish(""); }
          });
        } catch (e) {
          widgetId = null;
          finish("");
          return;
        }
        if (id === undefined || id === null) {
          widgetId = null;
          finish("");
          return;
        }
        widgetId = id;
      });
    }

    function token() {
      if (!siteKey) return Promise.resolve("");
      return loadTurnstile().then(function () {
        if (widgetId !== null) { try { window.turnstile.reset(widgetId); } catch (e) {} }
        return renderWidget();
      });
    }

    var early = null;
    if (siteKey && holder) {
      early = loadTurnstile().then(function () { return renderWidget(); }).catch(function () { early = null; return ""; });
    }

    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var data = new FormData(form);
      var payload = {};
      data.forEach(function (v, k) {
        if (k === "platforms") return;
        payload[k] = typeof v === "string" ? v : "";
      });
      if (kind === "waitlist") {
        payload.platforms = data.getAll("platforms").filter(function (v) { return typeof v === "string"; });
        payload.abShown = root.getAttribute("data-ab") || "";
        payload.abPreview = root.getAttribute("data-ab-preview") === "1";
      }
      payload.locale = document.documentElement.lang === "ko" ? "ko" : "en";
      payload.referrer = document.referrer || "";
      payload.source = sourceTag();

      if (kind === "waitlist") {
        var email = (payload.email || "").trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          say(form.getAttribute("data-msg-invalid"), "error");
          form.querySelector("input[type=email]").focus();
          return;
        }
      }

      if (button) { button.disabled = true; button.textContent = form.getAttribute("data-msg-sending") || buttonText; }
      say("", "");

      var getToken = early ? early.then(function (t) { if (t) { early = null; return t; } return token(); }) : token();
      getToken
        .then(function (t) {
          if (siteKey && !t) {
            var err = new Error("turnstile did not return a token");
            err.solumTurnstile = true;
            throw err;
          }
          payload.turnstileToken = t;
          return fetch(form.action, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify(payload)
          });
        })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (body) { return { res: res, body: body }; });
        })
        .then(function (r) {
          var b = r.body || {};
          if (r.res.ok && b.ok) {
            if (kind === "waitlist") {
              say(b.status === "already" ? form.getAttribute("data-msg-already") : form.getAttribute("data-msg-joined"), "ok");
            } else {
              say(form.getAttribute("data-msg-sent"), "ok");
            }
            form.reset();
            return;
          }
          var err = b.error;
          if (err === "invalid_email") say(form.getAttribute("data-msg-invalid"), "error");
          else if (err === "invalid_fields") {
            say(form.getAttribute("data-msg-invalid"), "error");
            (b.fields || []).forEach(function (f) {
              var el = form.querySelector('[name="' + f + '"]');
              if (el) el.setAttribute("aria-invalid", "true");
            });
          }
          else if (err === "verification_failed") say(form.getAttribute("data-msg-verify"), "error");
          else if (r.res.status === 429 || err === "rate_limited") say(form.getAttribute("data-msg-limited"), "error");
          else say(form.getAttribute("data-msg-error"), "error");
        })
        .catch(function (err) { say(form.getAttribute(err && err.solumTurnstile ? "data-msg-verify" : "data-msg-error"), "error"); })
        .then(function () {
          if (button) { button.disabled = false; button.textContent = buttonText; }
          early = null;
          if (widgetId !== null && window.turnstile) { try { window.turnstile.reset(widgetId); } catch (e) {} }
        });
    });

    form.addEventListener("input", function (ev) {
      if (ev.target && ev.target.removeAttribute) ev.target.removeAttribute("aria-invalid");
    });
  });

  // Mobile section menu closes after a choice, on Escape, or on an outside tap.
  var menu = document.querySelector("details.nav-menu");
  if (menu) {
    menu.addEventListener("click", function (ev) { if (ev.target.closest && ev.target.closest("a")) menu.open = false; });
    document.addEventListener("keydown", function (ev) { if (ev.key === "Escape" && menu.open) { menu.open = false; menu.querySelector("summary").focus(); } });
    document.addEventListener("click", function (ev) { if (menu.open && !menu.contains(ev.target)) menu.open = false; });
  }

  // The static 404 page is English. Under /ko/, switch it to Korean.
  var nf = document.getElementById("nf-ko-data");
  if (nf && /^\/ko(\/|$)/.test(location.pathname)) {
    var d = nf.dataset;
    root.lang = "ko";
    root.setAttribute("data-nf-ko", "");
    document.title = d.title;
    var each = function (sel, fn) { document.querySelectorAll(sel).forEach(fn); };
    each("[data-nf-nav]", function (a) { var v = d[a.getAttribute("data-nf-nav")]; if (v) a.textContent = v; });
    each("[data-nf-brand]", function (a) { a.setAttribute("href", "/ko/"); if (a.hasAttribute("aria-label")) a.setAttribute("aria-label", d.home); });
    each("[data-nf-theme]", function (b) { b.setAttribute("aria-label", d.theme); });
    each("[data-nf-skip]", function (a) { a.textContent = d.skip; });
    each("[data-nf-mainnav]", function (n) { n.setAttribute("aria-label", d.main); });
    each("[data-nf-foot]", function (a) {
      var k = a.getAttribute("data-nf-foot");
      var v = { tagline: d.tagline, faq: d.faq, compare: d.compare, privacy: d.fprivacy, license: d.license, docs: d.docsFoot, changelog: d.changelog, github: d.github }[k];
      if (v) a.textContent = v;
    });
    // Links were rendered for English. Point them at the Korean pages.
    var koHref = { day: "/ko/#day", forest: "/ko/#forest", docs: "/ko/docs/", privacy: "/ko/privacy/", companies: "/ko/#companies", waitlist: "/ko/#waitlist" };
    each("[data-nf-nav]", function (a) { var h = koHref[a.getAttribute("data-nf-nav")]; if (h) a.setAttribute("href", h); });
    each("[data-nf-foot]", function (a) {
      var k = a.getAttribute("data-nf-foot");
      if (/^(faq|compare|privacy|license)$/.test(k)) a.setAttribute("href", "/ko/" + k + "/");
      else if (k === "docs") a.setAttribute("href", "/ko/docs/");
      else if (k === "changelog") a.setAttribute("href", "/ko/changelog/");
    });
    each("[data-nf-menu]", function (b) { if (d.menu) b.setAttribute("aria-label", d.menu); });
    each("[data-nf-lang]", function (a) {
      a.textContent = d.switchLabel; a.setAttribute("href", "/"); a.setAttribute("hreflang", "en"); a.setAttribute("lang", "en");
      a.setAttribute("aria-label", d.switchLabel + ", " + d.switchName); a.setAttribute("data-set-lang", "en");
    });
  }
})();
