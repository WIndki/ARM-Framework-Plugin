"use strict";

(function () {
  // Global Lucide icon renderer helper
  window.refreshIcons = function () {
    if (window.lucide && typeof window.lucide.createIcons === "function") {
      window.lucide.createIcons();
    }
  };

  // Lucide icon hydration & sliding indicator sync on load
  window.addEventListener("load", () => {
    window.refreshIcons();
    window.syncAllSlidingControls();
  });

  // 1. Apple-Style Sliding Indicator Controller for all Tabs & Segmented Controls
  const slidingControllers = [];

  window.syncAllSlidingControls = function () {
    slidingControllers.forEach(fn => fn());
  };

  function setupSlidingControl(host, isUnderline) {
    if (!host || host.dataset.slideInit) return;
    host.dataset.slideInit = "1";
    host.classList.add("slide-host");

    const thumb = document.createElement("span");
    thumb.className = "slide-thumb";
    thumb.setAttribute("aria-hidden", "true");
    host.prepend(thumb);

    function positionThumb(instant) {
      const active = host.querySelector("button.active");
      if (!active || active.offsetWidth === 0) return;
      if (instant) thumb.style.transition = "none";
      const x = active.offsetLeft;
      const y = active.offsetTop;
      thumb.style.width = active.offsetWidth + "px";
      if (isUnderline) {
        thumb.style.transform = `translate3d(${x}px, 0, 0)`;
      } else {
        thumb.style.height = active.offsetHeight + "px";
        thumb.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      }
      if (instant) {
        void thumb.offsetWidth;
        thumb.style.transition = "";
      }
    }

    host.addEventListener("click", e => {
      if (e.target.closest("button")) {
        requestAnimationFrame(() => positionThumb(false));
      }
    });

    slidingControllers.push(() => positionThumb(false));
    requestAnimationFrame(() => positionThumb(true));
  }

  function initAllSlidingControls() {
    document.querySelectorAll(".seg-control, .filter-pills, .mode-switch").forEach(el => setupSlidingControl(el, false));
    document.querySelectorAll(".deep-tabs, .code-tabs").forEach(el => setupSlidingControl(el, true));
  }

  initAllSlidingControls();
  window.addEventListener("resize", () => window.syncAllSlidingControls());
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => window.syncAllSlidingControls());
  }

  // 2. Scroll-Triggered Chart Reveal + Smooth Replay on User Switch
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const revealedStages = new WeakSet();

  const chartIO = (!reduceMotion && "IntersectionObserver" in window)
    ? new IntersectionObserver(entries => {
        entries.forEach(e => {
          if (!e.isIntersecting) return;
          revealedStages.add(e.target);
          e.target.classList.add("is-animated");
          chartIO.unobserve(e.target);
        });
      }, { rootMargin: "0px 0px -8% 0px", threshold: 0.12 })
    : null;

  window.prepareStageMotion = function (stageEl, forceReplay) {
    if (!stageEl) return;
    if (reduceMotion) {
      stageEl.classList.add("is-animated");
      return;
    }
    if (forceReplay) {
      revealedStages.add(stageEl);
      stageEl.classList.remove("is-animated");
      void stageEl.offsetWidth;
      stageEl.classList.add("is-animated");
      return;
    }
    if (revealedStages.has(stageEl)) {
      stageEl.classList.add("is-animated");
      return;
    }
    if (chartIO) {
      chartIO.observe(stageEl);
    } else {
      stageEl.classList.add("is-animated");
    }
  };

  // 3. Reading Progress Hairline
  const progressEl = document.getElementById("scroll-progress");
  function syncScrollProgress() {
    if (!progressEl) return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const pct = max > 0 ? Math.min(100, Math.max(0, (window.scrollY / max) * 100)) : 0;
    progressEl.style.width = pct.toFixed(2) + "%";
  }
  syncScrollProgress();
  window.addEventListener("scroll", syncScrollProgress, { passive: true });
  window.addEventListener("resize", syncScrollProgress, { passive: true });

  // 4. Language (EN / 中文) & Theme toggles
  const root = document.documentElement;
  const i18n = window.ARM_I18N || { en: {}, zh: {} };
  let currentLang = "en";
  try {
    if (localStorage.getItem("arm-lang") === "zh") currentLang = "zh";
  } catch (_) {}

  window.getArmLang = function () {
    return currentLang;
  };
  window.tArm = function (key) {
    return (i18n[currentLang] && i18n[currentLang][key]) || (i18n.en && i18n.en[key]) || key;
  };

  const langBtn = document.getElementById("lang-toggle");
  const langLabel = document.getElementById("lang-label");
  const themeBtn = document.getElementById("theme-toggle");
  const themeLabel = document.getElementById("theme-label");
  const themeIconWrap = document.getElementById("theme-icon-wrap");

  function syncThemeUI() {
    const isDark = root.dataset.theme === "dark";
    if (themeLabel) themeLabel.textContent = window.tArm(isDark ? "theme.light" : "theme.dark");
    if (themeIconWrap) themeIconWrap.innerHTML = `<i data-lucide="${isDark ? "sun" : "moon"}" class="ic sm"></i>`;
    window.refreshIcons();
    themeBtn?.setAttribute("aria-label", `Switch to ${isDark ? "light" : "dark"} theme`);
  }

  let activeWebUiKey = "overview";
  const webUiViews = {
    overview: {
      img: "./images/webui-overview.png",
      url: "http://127.0.0.1:4321 · Overview",
      capKey: "plugin.ui.cap1",
      alt: "ARM Local WebUI — Overview and Telemetry",
    },
    vault: {
      img: "./images/webui-vault.png",
      url: "http://127.0.0.1:4321 · Memory Vault & Provenance",
      capKey: "plugin.ui.cap2",
      alt: "ARM Local WebUI — Memory Vault and Provenance Drawer",
    },
    settings: {
      img: "./images/webui-settings.png",
      url: "http://127.0.0.1:4321 · Settings",
      capKey: "plugin.ui.cap3",
      alt: "ARM Local WebUI — Model Settings and Presets",
    },
  };

  function syncWebUiCaption() {
    const cap = document.getElementById("webui-caption");
    const view = webUiViews[activeWebUiKey];
    if (cap && view) cap.textContent = window.tArm(view.capKey);
  }

  function applyLanguage() {
    root.lang = currentLang === "zh" ? "zh-CN" : "en";
    if (langLabel) langLabel.textContent = currentLang === "zh" ? "EN" : "中文";
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const val = window.tArm(el.dataset.i18n);
      if (val) el.textContent = val;
    });
    document.querySelectorAll("[data-i18n-html]").forEach((el) => {
      const val = window.tArm(el.dataset.i18nHtml);
      if (val) el.innerHTML = val;
    });
    syncThemeUI();
    syncWebUiCaption();
    requestAnimationFrame(() => window.syncAllSlidingControls());
    window.dispatchEvent(new CustomEvent("langchange", { detail: currentLang }));
  }

  langBtn?.addEventListener("click", () => {
    currentLang = currentLang === "en" ? "zh" : "en";
    try { localStorage.setItem("arm-lang", currentLang); } catch (_) {}
    applyLanguage();
  });

  themeBtn?.addEventListener("click", () => {
    root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
    try { localStorage.setItem("arm-theme", root.dataset.theme); } catch (_) {}
    syncThemeUI();
    window.dispatchEvent(new CustomEvent("themechange", { detail: root.dataset.theme }));
  });

  applyLanguage();

  // 4b. Apple-style One-Line Install Dock
  const installCommands = {
    unix: {
      prompt: "$",
      cmd: "curl -fsSL https://raw.githubusercontent.com/WIndki/ARM-Framework-Plugin/main/scripts/install.sh | sh",
    },
    win: {
      prompt: "PS>",
      cmd: "irm https://raw.githubusercontent.com/WIndki/ARM-Framework-Plugin/main/scripts/install.ps1 | iex",
    },
    npm: {
      prompt: "$",
      cmd: "npm i -g @windki/arm-cli && arm install all",
    },
  };
  const installPrompt = document.getElementById("install-prompt");
  const installCmd = document.getElementById("install-cmd");
  const installCopyBtn = document.getElementById("install-copy-btn");
  const installCopyLbl = document.getElementById("install-copy-lbl");
  let installCopyTimer = null;

  document.querySelectorAll("#install-tabs .seg").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = installCommands[btn.dataset.install];
      if (!item) return;
      if (installPrompt) installPrompt.textContent = item.prompt;
      if (installCmd) installCmd.textContent = item.cmd;
      document.querySelectorAll("#install-tabs .seg").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", String(on));
      });
    });
  });

  installCopyBtn?.addEventListener("click", async () => {
    if (!installCmd) return;
    try {
      await navigator.clipboard.writeText(installCmd.textContent);
    } catch (_) {
      const ta = document.createElement("textarea");
      ta.value = installCmd.textContent;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    installCopyBtn.classList.add("copied");
    if (installCopyLbl) installCopyLbl.textContent = window.tArm("install.copied");
    showToast(window.tArm("toast.copied"));
    clearTimeout(installCopyTimer);
    installCopyTimer = setTimeout(() => {
      installCopyBtn.classList.remove("copied");
      if (installCopyLbl) installCopyLbl.textContent = window.tArm("install.copy");
    }, 1800);
  });

  // 4c. Local WebUI Interactive Screenshot Switcher
  const webUiImg = document.getElementById("webui-img");
  const webUiUrl = document.getElementById("webui-url");
  document.querySelectorAll("#webui-tabs .seg").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.ui;
      const view = webUiViews[key];
      if (!view) return;
      activeWebUiKey = key;
      if (webUiImg) {
        webUiImg.src = view.img;
        webUiImg.alt = view.alt;
      }
      if (webUiUrl) webUiUrl.textContent = view.url;
      syncWebUiCaption();
      document.querySelectorAll("#webui-tabs .seg").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", String(on));
      });
    });
  });

  // 5. Scroll-Spy
  const navLinks = [...document.querySelectorAll("#hud-nav a[href^='#']")];
  const sections = navLinks.map(a => document.querySelector(a.getAttribute("href"))).filter(Boolean);
  if (sections.length && "IntersectionObserver" in window) {
    const visible = new Set();
    const updateActive = () => {
      const atBottom = Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 4;
      const active = atBottom ? sections[sections.length - 1] : sections.filter(s => visible.has(s.id)).pop();
      navLinks.forEach(a => a.classList.toggle("is-active", !!active && a.getAttribute("href") === "#" + active.id));
    };
    const spy = new IntersectionObserver(entries => {
      entries.forEach(e => e.isIntersecting ? visible.add(e.target.id) : visible.delete(e.target.id));
      updateActive();
    }, { rootMargin: "-18% 0px -64% 0px" });
    sections.forEach(s => spy.observe(s));
  }

  // 6. Mobile navigation drawer
  const menuBtn = document.getElementById("menu-toggle");
  const drawer = document.getElementById("mobile-drawer");
  menuBtn?.addEventListener("click", () => {
    const open = menuBtn.getAttribute("aria-expanded") === "true";
    menuBtn.setAttribute("aria-expanded", String(!open));
    if (drawer) drawer.hidden = open;
  });
  drawer?.querySelectorAll("a").forEach(link => {
    link.addEventListener("click", () => {
      menuBtn?.setAttribute("aria-expanded", "false");
      drawer.hidden = true;
    });
  });

  // 7. Scroll reveal + KPI count-up
  const rvItems = [...document.querySelectorAll(".rv:not(.in)")];
  if (reduceMotion || !("IntersectionObserver" in window)) {
    rvItems.forEach(el => el.classList.add("in"));
  } else {
    const io = new IntersectionObserver(entries => {
      entries.forEach(e => {
        if (!e.isIntersecting) return;
        e.target.classList.add("in");
        io.unobserve(e.target);
      });
    }, { rootMargin: "0px 0px -6% 0px", threshold: 0.05 });
    rvItems.forEach(el => io.observe(el));
  }

  const counters = [...document.querySelectorAll(".count-up")];
  if (!reduceMotion && counters.length && "IntersectionObserver" in window) {
    const cio = new IntersectionObserver(entries => {
      entries.forEach(e => {
        if (!e.isIntersecting) return;
        const node = e.target;
        cio.unobserve(node);
        const target = parseFloat(node.dataset.target);
        const prefix = node.dataset.prefix || "";
        const suffix = node.dataset.suffix || "";
        const dec = node.dataset.decimals ? Number(node.dataset.decimals) : 1;
        const dur = 950;
        const t0 = performance.now();
        function step(now) {
          const p = Math.min(1, (now - t0) / dur);
          const eased = 1 - Math.pow(1 - p, 3);
          node.textContent = prefix + (target * eased).toFixed(dec) + suffix;
          if (p < 1) requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      });
    }, { threshold: 0.4 });
    counters.forEach(c => cio.observe(c));
  }

  // 8. Toast & Paper placeholder
  const toastEl = document.getElementById("toast");
  let toastTimer = null;
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("visible"), 2600);
  }

  document.getElementById("paper-placeholder-btn")?.addEventListener("click", () => {
    showToast(window.tArm("toast.paper"));
  });

  // 9. Copy buttons (BibTeX)
  document.querySelectorAll(".copy-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const target = document.getElementById(btn.dataset.copyTarget);
      if (!target) return;
      try {
        await navigator.clipboard.writeText(target.textContent);
        showToast(window.tArm("toast.copied"));
      } catch (_) {
        const ta = document.createElement("textarea");
        ta.value = target.textContent;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
        showToast(window.tArm("toast.copied"));
      }
    });
  });
})();
