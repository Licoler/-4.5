const NOTE_KEY = "domainNotes";
let noteQueue = Promise.resolve();

function enqueueNoteOperation(operation) {
  const result = noteQueue.then(operation, operation);
  noteQueue = result.catch(() => undefined);
  return result;
}

function normalizeHostname(value) {
  if (typeof value !== "string") return "";
  const hostname = value.trim().toLowerCase();
  if (!hostname || hostname.length > 253 || /[\s/\\]/.test(hostname)) return "";
  try {
    const parsed = new URL(`https://${hostname}`);
    return parsed.hostname === hostname ? hostname : "";
  } catch {
    return "";
  }
}

async function readNotes() {
  const stored = await chrome.storage.local.get(NOTE_KEY);
  const notes = stored[NOTE_KEY];
  return notes && typeof notes === "object" && !Array.isArray(notes) ? notes : {};
}

async function handleMessage(message) {
  const payload = message?.payload && typeof message.payload === "object" ? message.payload : {};

  switch (message?.type) {
    case "GET_DOMAIN_NOTE": {
      const hostname = normalizeHostname(payload.hostname);
      if (!hostname) throw new Error("Укажите корректный домен.");
      const notes = await readNotes();
      const entry = notes[hostname];
      return { hostname, text: typeof entry?.text === "string" ? entry.text : "", updatedAt: entry?.updatedAt || null };
    }
    case "SAVE_DOMAIN_NOTE": {
      const hostname = normalizeHostname(payload.hostname);
      if (!hostname) throw new Error("Укажите корректный домен.");
      if (typeof payload.text !== "string") throw new Error("Текст заметки должен быть строкой.");
      return enqueueNoteOperation(async () => {
        const notes = await readNotes();
        const text = payload.text;
        if (!text.trim()) {
          delete notes[hostname];
          await chrome.storage.local.set({ [NOTE_KEY]: notes });
          return { hostname, deleted: true, text: "", updatedAt: null };
        }
        const updatedAt = new Date().toISOString();
        notes[hostname] = { text, updatedAt };
        await chrome.storage.local.set({ [NOTE_KEY]: notes });
        return { hostname, deleted: false, text, updatedAt };
      });
    }
    case "GET_ALL_NOTES": {
      const notes = await readNotes();
      return Object.entries(notes)
        .filter(([hostname, entry]) => normalizeHostname(hostname) && entry && typeof entry.text === "string" && entry.text.trim())
        .map(([hostname, entry]) => ({ hostname, text: entry.text, updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : null }))
        .sort((a, b) => a.hostname.localeCompare(b.hostname));
    }
    default:
      throw new Error("Неизвестный тип сообщения.");
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!["GET_DOMAIN_NOTE", "SAVE_DOMAIN_NOTE", "GET_ALL_NOTES"].includes(message?.type)) {
    sendResponse({ ok: false, error: "Неизвестный тип сообщения." });
    return false;
  }
  handleMessage(message)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((error) => sendResponse({ ok: false, error: error?.message || "Не удалось обработать запрос." }));
  return true;
});
