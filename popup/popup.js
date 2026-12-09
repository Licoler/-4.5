(() => {
  const $ = (selector) => document.querySelector(selector);
  const statusEl = $("#status");
  const pageControls = $("#page-controls");
  const controls = [$("#widget-toggle"), $("#heading-toggle"), $("#image-toggle")];
  let activeTab = null;
  let activeHostname = "";
  let controlsReady = false;
  let busy = false;

  function setStatus(message = "") { statusEl.textContent = message; }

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

  function tabMessage(tabId, message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.tabs.sendMessage(tabId, message, (response) => {
          const error = chrome.runtime.lastError;
          if (error) return reject(new Error(error.message));
          if (!response?.ok) return reject(new Error(response?.error || "Инспектор недоступен."));
          resolve(response.data);
        });
      } catch (error) { reject(error); }
    });
  }

  function renderStats(stats) {
    const values = {
      "#stat-words": stats.wordCount,
      "#stat-reading": `${stats.readingTimeMin} мин`,
      "#stat-headings": stats.headingsCount,
      "#stat-links": stats.linksCount,
      "#stat-external": stats.externalLinksCount,
      "#stat-images": stats.imagesWithoutAlt
    };
    for (const [selector, value] of Object.entries(values)) $(selector).textContent = String(value);
  }

  async function sendSyncNote(hostname, text) {
    if (!activeTab?.id || hostname.toLowerCase() !== activeHostname.toLowerCase()) return;
    try { await tabMessage(activeTab.id, { type: "SYNC_NOTE", payload: { hostname, text } }); }
    catch { /* The active tab may not support content scripts. */ }
  }

  function formatDate(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" }).format(date);
  }

  async function loadNotes() {
    const list = $("#notes-list");
    list.replaceChildren();
    try {
      const notes = await runtimeMessage({ type: "GET_ALL_NOTES", payload: {} });
      $("#notes-count").textContent = String(notes.length);
      $("#empty-notes").hidden = notes.length > 0;
      for (const note of notes) {
        const card = document.createElement("article"); card.className = "note";
        const heading = document.createElement("div"); heading.className = "note-head";
        const domain = document.createElement("span"); domain.className = "domain"; domain.textContent = note.hostname;
        const date = document.createElement("span"); date.className = "note-date"; date.textContent = formatDate(note.updatedAt);
        heading.append(domain, date);
        const body = document.createElement("p"); body.className = "note-text"; body.textContent = note.text;
        const actions = document.createElement("div"); actions.className = "note-actions";
        const open = document.createElement("button"); open.type = "button"; open.textContent = "Открыть домен";
        open.addEventListener("click", () => chrome.tabs.create({ url: `https://${note.hostname}/` }));
        const remove = document.createElement("button"); remove.type = "button"; remove.className = "delete"; remove.textContent = "Удалить";
        remove.addEventListener("click", async () => {
          remove.disabled = true;
          try {
            await runtimeMessage({ type: "SAVE_DOMAIN_NOTE", payload: { hostname: note.hostname, text: "" } });
            await sendSyncNote(note.hostname, "");
            await loadNotes();
            if (note.hostname.toLowerCase() === activeHostname.toLowerCase()) setStatus("Заметка удалена.");
          } catch { setStatus("Не удалось удалить заметку."); remove.disabled = false; }
        });
        actions.append(open, remove); card.append(heading, body, actions); list.append(card);
      }
    } catch { $("#empty-notes").hidden = false; setStatus("Не удалось загрузить список заметок."); }
  }

  async function refreshPageState(showUnavailable = true) {
    controlsReady = false;
    for (const control of controls) control.disabled = true;
    pageControls.classList.add("disabled");
    if (!activeTab?.id) {
      if (showUnavailable) setStatus("На этой странице инспектор недоступен");
      return;
    }
    try {
      const state = await tabMessage(activeTab.id, { type: "GET_STATS", payload: {} });
      renderStats(state.stats);
      $("#widget-toggle").checked = state.visible;
      $("#heading-toggle").checked = state.headings;
      $("#image-toggle").checked = state.images;
      controlsReady = true;
      for (const control of controls) control.disabled = false;
      pageControls.classList.remove("disabled");
      setStatus("");
    } catch {
      if (showUnavailable) setStatus("На этой странице инспектор недоступен");
      for (const selector of ["#stat-words", "#stat-reading", "#stat-headings", "#stat-links", "#stat-external", "#stat-images"]) $(selector).textContent = "—";
    }
  }

  async function performControl(control, request) {
    if (!controlsReady || busy || !activeTab?.id) return;
    busy = true;
    control.disabled = true;
    try {
      const data = await tabMessage(activeTab.id, request);
      if (request.type === "TOGGLE_WIDGET") $("#widget-toggle").checked = data.visible;
      if (request.type === "SET_HIGHLIGHT") $(request.payload.kind === "headings" ? "#heading-toggle" : "#image-toggle").checked = data.enabled;
      await refreshPageState(false);
    } catch {
      controlsReady = false;
      controls.forEach((item) => { item.disabled = true; });
      pageControls.classList.add("disabled");
      setStatus("На этой странице инспектор недоступен");
    } finally { busy = false; }
  }

  $("#widget-toggle").addEventListener("change", (event) => performControl(event.currentTarget, { type: "TOGGLE_WIDGET", payload: { visible: event.currentTarget.checked } }));
  $("#heading-toggle").addEventListener("change", (event) => performControl(event.currentTarget, { type: "SET_HIGHLIGHT", payload: { kind: "headings", enabled: event.currentTarget.checked } }));
  $("#image-toggle").addEventListener("change", (event) => performControl(event.currentTarget, { type: "SET_HIGHLIGHT", payload: { kind: "images", enabled: event.currentTarget.checked } }));
  $("#refresh").addEventListener("click", async () => { await refreshPageState(); await loadNotes(); });

  async function init() {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      activeTab = tabs[0] || null;
      try { activeHostname = new URL(activeTab?.url || "").hostname; } catch { activeHostname = ""; }
      $("#page-host").textContent = activeHostname || "Текущая страница";
      await Promise.all([refreshPageState(), loadNotes()]);
    } catch {
      setStatus("Не удалось определить активную вкладку.");
      await loadNotes();
    }
  }

  void init();
})();
