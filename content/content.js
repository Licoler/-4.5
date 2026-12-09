(() => {
  const HOST_ID = "page-lens-host";
  const state = { visible: true, collapsed: false, headings: false, images: false, host: null, root: null, noteField: null, noteStatus: null };
  const originalOutlines = new WeakMap();
  const observedElements = { headings: new Set(), images: new Set() };
  let mutationObserver = null;

  function collectPageStats() {
    const body = document.body;
    let text = "";
    if (body) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const parent = node.parentElement;
          if (!parent || parent.closest(`#${HOST_ID}`) || parent.closest("script, style, noscript, template, svg, [hidden], [aria-hidden='true']")) return NodeFilter.FILTER_REJECT;
          let current = parent;
          while (current && current !== body) {
            const style = getComputedStyle(current);
            if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return NodeFilter.FILTER_REJECT;
            current = current.parentElement;
          }
          return node.nodeValue?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        }
      });
      const chunks = [];
      while (walker.nextNode()) chunks.push(walker.currentNode.nodeValue);
      text = chunks.join(" ");
    }
    const words = text.match(/[\p{L}\p{N}]+(?:[’'_-][\p{L}\p{N}]+)*/gu) || [];
    const links = Array.from(document.querySelectorAll("a[href]"));
    let externalLinksCount = 0;
    for (const link of links) {
      try {
        const url = new URL(link.getAttribute("href"), location.href);
        if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname.toLowerCase() !== location.hostname.toLowerCase()) externalLinksCount += 1;
      } catch { /* Invalid links do not count as external. */ }
    }
    const imagesWithoutAlt = Array.from(document.images).filter((image) => !image.hasAttribute("alt") || image.getAttribute("alt").trim() === "").length;
    return {
      title: document.title || "",
      hostname: location.hostname,
      wordCount: words.length,
      readingTimeMin: Math.max(1, Math.ceil(words.length / 200)),
      headingsCount: document.querySelectorAll("h1, h2, h3").length,
      linksCount: links.length,
      externalLinksCount,
      imagesWithoutAlt
    };
  }

  function rememberAndSetOutline(element, kind, value) {
    let saved = originalOutlines.get(element);
    if (!saved) {
      saved = {};
      originalOutlines.set(element, saved);
    }
    if (!Object.prototype.hasOwnProperty.call(saved, kind)) {
      saved[kind] = { value: element.style.getPropertyValue("outline"), priority: element.style.getPropertyPriority("outline") };
    }
    element.style.setProperty("outline", value, "important");
  }

  function restoreOutline(element, kind) {
    const saved = originalOutlines.get(element)?.[kind];
    if (!saved) return;
    if (saved.value) element.style.setProperty("outline", saved.value, saved.priority);
    else element.style.removeProperty("outline");
    delete originalOutlines.get(element)[kind];
  }

  function matchesFor(kind) {
    if (kind === "headings") return document.querySelectorAll("h1, h2, h3");
    return Array.from(document.images).filter((image) => !image.hasAttribute("alt") || image.getAttribute("alt").trim() === "");
  }

  function applyHighlight(kind, enabled) {
    const value = kind === "headings" ? "2px solid #2563eb" : "3px solid #dc2626";
    const active = observedElements[kind];
    for (const element of active) restoreOutline(element, kind);
    active.clear();
    if (!enabled) return;
    for (const element of matchesFor(kind)) {
      if (element.closest(`#${HOST_ID}`)) continue;
      rememberAndSetOutline(element, kind, value);
      active.add(element);
    }
  }

  function syncControls() {
    if (!state.root) return;
    const headingToggle = state.root.querySelector("#pl-heading-toggle");
    const imageToggle = state.root.querySelector("#pl-image-toggle");
    if (headingToggle) headingToggle.checked = state.headings;
    if (imageToggle) imageToggle.checked = state.images;
  }

  function updateStats() {
    const stats = collectPageStats();
    const values = {
      words: stats.wordCount,
      reading: `${stats.readingTimeMin} мин`,
      headings: stats.headingsCount,
      external: stats.externalLinksCount,
      images: stats.imagesWithoutAlt
    };
    for (const [key, value] of Object.entries(values)) {
      const target = state.root?.querySelector(`[data-stat="${key}"]`);
      if (target) target.textContent = String(value);
    }
  }

  function runtimeMessage(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          const error = chrome.runtime.lastError;
          if (error) return reject(new Error(error.message));
          if (!response?.ok) return reject(new Error(response?.error || "Не удалось выполнить запрос."));
          resolve(response.data);
        });
      } catch (error) { reject(error); }
    });
  }

  function setNoteStatus(message, isError = false) {
    if (!state.noteStatus) return;
    state.noteStatus.textContent = message;
    state.noteStatus.dataset.error = isError ? "true" : "false";
  }

  async function loadNote() {
    try {
      const note = await runtimeMessage({ type: "GET_DOMAIN_NOTE", payload: { hostname: location.hostname } });
      if (state.noteField) state.noteField.value = note.text || "";
      setNoteStatus("");
    } catch { setNoteStatus("Не удалось загрузить заметку.", true); }
  }

  async function saveNote() {
    if (!state.noteField) return;
    const button = state.root.querySelector("#pl-save-note");
    button.disabled = true;
    try {
      const data = await runtimeMessage({ type: "SAVE_DOMAIN_NOTE", payload: { hostname: location.hostname, text: state.noteField.value } });
      state.noteField.value = data.text;
      setNoteStatus(data.deleted ? "Заметка удалена" : "Сохранено");
    } catch { setNoteStatus("Не удалось сохранить заметку. Попробуйте ещё раз.", true); }
    finally { button.disabled = false; }
  }

  function createWidget() {
    const existing = document.getElementById(HOST_ID);
    if (existing?.shadowRoot) {
      state.host = existing;
      state.root = existing.shadowRoot;
      state.noteField = state.root.querySelector("textarea");
      state.noteStatus = state.root.querySelector("[role='status']");
      return;
    }
    existing?.remove();
    const host = document.createElement("div");
    host.id = HOST_ID;
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; position: fixed; right: 18px; bottom: 18px; z-index: 2147483647; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 13px; color: #172033; line-height: 1.4; }
      * { box-sizing: border-box; }
      .panel { width: 310px; max-height: min(78vh, 640px); overflow: auto; border: 1px solid #d6deea; border-radius: 14px; background: #fff; color: #172033; box-shadow: 0 12px 40px rgba(15, 23, 42, .24); }
      header { display:flex; align-items:center; justify-content:space-between; padding: 12px 14px; color:#fff; background:#172554; border-radius:13px 13px 0 0; font-size:15px; font-weight:700; }
      button { font: inherit; cursor:pointer; }
      header button { border:0; color:#fff; background:transparent; font-size:20px; line-height:1; padding:2px 6px; }
      .content { padding: 12px 14px 14px; }
      .stats { display:grid; grid-template-columns:1fr 1fr; gap:7px; margin:0 0 12px; }
      .stat { border-radius:8px; padding:8px; background:#f1f5f9; }
      .stat span { display:block; color:#64748b; font-size:11px; }
      .stat strong { font-size:16px; }
      .wide { grid-column:1 / -1; }
      .refresh, .save { border:0; border-radius:7px; padding:8px 11px; background:#2563eb; color:#fff; font-weight:600; }
      .refresh { width:100%; margin-bottom:12px; }
      .toggles { display:grid; gap:9px; padding:10px 0; border-top:1px solid #e2e8f0; border-bottom:1px solid #e2e8f0; }
      label { display:flex; align-items:center; gap:8px; }
      input[type=checkbox] { accent-color:#2563eb; }
      h2 { margin:12px 0 6px; font-size:13px; }
      textarea { display:block; width:100%; min-height:72px; resize:vertical; border:1px solid #cbd5e1; border-radius:7px; padding:8px; background:#fff; color:#172033; font:inherit; }
      .save { margin-top:7px; }
      [role=status] { min-height:18px; margin-top:5px; color:#15803d; font-size:12px; }
      [role=status][data-error=true] { color:#b91c1c; }
      .collapsed { width:auto; border-radius:999px; }
      .collapsed header { border-radius:999px; padding:11px 15px; }
      .collapsed .content { display:none; }
      @media (prefers-color-scheme: dark) { .panel { background:#111827; color:#f8fafc; border-color:#475569; } .stat { background:#1e293b; } .stat span { color:#cbd5e1; } textarea { background:#0f172a; color:#f8fafc; border-color:#64748b; } .toggles { border-color:#475569; } }
    `;
    const panel = document.createElement("section");
    panel.className = "panel";
    const header = document.createElement("header");
    const title = document.createElement("span"); title.textContent = "Page Lens";
    const collapse = document.createElement("button"); collapse.type = "button"; collapse.setAttribute("aria-label", "Свернуть виджет"); collapse.textContent = "−";
    header.append(title, collapse);
    const content = document.createElement("div"); content.className = "content";
    const stats = document.createElement("div"); stats.className = "stats";
    const statItems = [["Слова", "words"], ["Чтение", "reading"], ["Заголовки", "headings"], ["Внешние ссылки", "external"], ["Изображения без alt", "images"]];
    for (const [label, key] of statItems) {
      const item = document.createElement("div"); item.className = `stat${key === "images" ? " wide" : ""}`;
      const caption = document.createElement("span"); caption.textContent = label;
      const value = document.createElement("strong"); value.dataset.stat = key; value.textContent = "0";
      item.append(caption, value); stats.append(item);
    }
    const refresh = document.createElement("button"); refresh.type = "button"; refresh.className = "refresh"; refresh.textContent = "Обновить";
    const toggles = document.createElement("div"); toggles.className = "toggles";
    const headingLabel = document.createElement("label"); const headingToggle = document.createElement("input"); headingToggle.type = "checkbox"; headingToggle.id = "pl-heading-toggle"; const headingText = document.createElement("span"); headingText.textContent = "Подсветить заголовки (H1-H3)"; headingLabel.append(headingToggle, headingText);
    const imageLabel = document.createElement("label"); const imageToggle = document.createElement("input"); imageToggle.type = "checkbox"; imageToggle.id = "pl-image-toggle"; const imageText = document.createElement("span"); imageText.textContent = "Показать img без alt"; imageLabel.append(imageToggle, imageText);
    toggles.append(headingLabel, imageLabel);
    const noteTitle = document.createElement("h2"); noteTitle.textContent = `Заметка для ${location.hostname}`;
    const textarea = document.createElement("textarea"); textarea.setAttribute("aria-label", "Заметка для домена");
    const save = document.createElement("button"); save.type = "button"; save.id = "pl-save-note"; save.className = "save"; save.textContent = "Сохранить";
    const status = document.createElement("div"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite"); status.dataset.error = "false";
    content.append(stats, refresh, toggles, noteTitle, textarea, save, status);
    panel.append(header, content); root.append(style, panel); document.documentElement.append(host);
    state.host = host; state.root = root; state.noteField = textarea; state.noteStatus = status;
    collapse.addEventListener("click", () => {
      state.collapsed = !state.collapsed; panel.classList.toggle("collapsed", state.collapsed);
      collapse.textContent = state.collapsed ? "+" : "−";
      collapse.setAttribute("aria-label", state.collapsed ? "Развернуть виджет" : "Свернуть виджет");
    });
    refresh.addEventListener("click", updateStats);
    headingToggle.addEventListener("change", () => setHighlight("headings", headingToggle.checked));
    imageToggle.addEventListener("change", () => setHighlight("images", imageToggle.checked));
    save.addEventListener("click", saveNote);
    updateStats();
  }

  function setHighlight(kind, enabled) {
    if (!Object.prototype.hasOwnProperty.call(state, kind) || typeof enabled !== "boolean") return;
    state[kind] = enabled;
    applyHighlight(kind, enabled);
    syncControls();
  }

  function getPublicState() {
    return { stats: collectPageStats(), visible: state.visible, headings: state.headings, images: state.images };
  }

  function startObserver() {
    if (mutationObserver || !document.body) return;
    mutationObserver = new MutationObserver((records) => {
      if (records.every((record) => record.target === state.host || state.host?.contains(record.target))) return;
      if (state.headings) applyHighlight("headings", true);
      if (state.images) applyHighlight("images", true);
    });
    mutationObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["alt", "hidden"] });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    try {
      const payload = message?.payload && typeof message.payload === "object" ? message.payload : {};
      if (message?.type === "GET_STATS") return sendResponse({ ok: true, data: getPublicState() }), false;
      if (message?.type === "TOGGLE_WIDGET") {
        state.visible = typeof payload.visible === "boolean" ? payload.visible : !state.visible;
        if (state.host) state.host.style.display = state.visible ? "block" : "none";
        return sendResponse({ ok: true, data: { visible: state.visible } }), false;
      }
      if (message?.type === "SET_HIGHLIGHT") {
        const kind = payload.kind === "headings" || payload.kind === "images" ? payload.kind : null;
        if (!kind || typeof payload.enabled !== "boolean") return sendResponse({ ok: false, error: "Некорректные параметры подсветки." }), false;
        setHighlight(kind, payload.enabled);
        return sendResponse({ ok: true, data: { kind, enabled: state[kind], ...getPublicState() } }), false;
      }
      if (message?.type === "SYNC_NOTE") {
        const hostname = typeof payload.hostname === "string" ? payload.hostname.toLowerCase() : "";
        if (hostname === location.hostname.toLowerCase() && typeof payload.text === "string") {
          if (state.noteField) state.noteField.value = payload.text;
          setNoteStatus(payload.text ? "Заметка обновлена" : "Заметка удалена");
        }
        return sendResponse({ ok: true, data: { synced: hostname === location.hostname.toLowerCase() } }), false;
      }
      return false;
    } catch (error) { sendResponse({ ok: false, error: error?.message || "Не удалось выполнить команду." }); return false; }
  });

  createWidget();
  startObserver();
  void loadNote();
})();
