// Kid-easy save-state slots (like Web3DS): 8 slots per game, thumbnails,
// localStorage-first with IndexedDB overflow, export/import .sav.
// Real core path: adapter.saveStateFile() -> bytes, loadStateFile(bytes).
export const SLOT_COUNT = 8;
export const LS_LIMIT = 3_000_000; // base64 chars; LS quota is ~5MB total
export const metaKey = gid => `webwii:v1:states:${gid}`;
export const dataKey = (gid, i) => `webwii:v1:state:${gid}:${i}`;
export const chooseWhere = b64len => (b64len <= LS_LIMIT ? "localStorage" : "IndexedDB");

export function bytesToB64(u8) {
  let bin = ""; const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) bin += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  return btoa(bin);
}
export function b64ToBytes(b64) {
  const bin = atob(b64); const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}
async function pipe(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}
export async function gzipBytes(u8) {
  if (typeof CompressionStream === "undefined") return { bytes: u8, gz: false };
  try { return { bytes: await pipe(u8, new CompressionStream("gzip")), gz: true }; }
  catch { return { bytes: u8, gz: false }; }
}
export async function gunzipBytes(u8, gz) {
  if (!gz) return u8;
  return pipe(u8, new DecompressionStream("gzip"));
}

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("webwii-states", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("states");
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbPut(key, bytes) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction("states", "readwrite");
    tx.objectStore("states").put(bytes, key);
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  });
}
async function idbGet(key) {
  const db = await idb();
  return new Promise((res, rej) => {
    const rq = db.transaction("states").objectStore("states").get(key);
    rq.onsuccess = () => res(rq.result ? new Uint8Array(rq.result) : null);
    rq.onerror = () => rej(rq.error);
  });
}
async function idbDel(key) {
  const db = await idb();
  return new Promise(res => {
    const tx = db.transaction("states", "readwrite");
    tx.objectStore("states").delete(key); tx.oncomplete = tx.onerror = () => res();
  });
}

export function captureThumbnail() {
  try {
    const c = document.querySelector("#screen"); if (!c) return null;
    const w = c.clientWidth || c.width, h = c.clientHeight || c.height;
    if (!w || !h) return null;
    const snap = document.createElement("canvas"); snap.width = 160; snap.height = 120;
    const ctx = snap.getContext("2d", { alpha: false }); if (!ctx) return null;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, 160, 120);
    // center-crop source to 4:3 (picture inside 16:9 box)
    const sw = Math.min(w, h * 4 / 3), sx = (w - sw) / 2;
    ctx.drawImage(c, sx, 0, sw, h, 0, 0, 160, 120);
    return snap.toDataURL("image/jpeg", 0.7);
  } catch { return null; }
}

export function createSaveSlots({ container, getGameId, captureState, loadState, onStatus }) {
  let selected = 0, busy = false;
  const gid = () => getGameId() || "unknown";
  const readMeta = () => {
    try { const m = JSON.parse(localStorage.getItem(metaKey(gid())) || "{}");
      return Array.from({ length: SLOT_COUNT }, (_, i) => m.slots?.[i] || null);
    } catch { return Array(SLOT_COUNT).fill(null); }
  };
  const writeMeta = slots => { try { localStorage.setItem(metaKey(gid()), JSON.stringify({ slots })); } catch {} };
  const status = (m, e) => onStatus?.(m, e);

  async function store(i, rawBytes, thumb) {
    const { bytes, gz } = await gzipBytes(rawBytes);
    const b64 = bytesToB64(bytes);
    let where = chooseWhere(b64.length);
    if (where === "localStorage") {
      try { localStorage.setItem(dataKey(gid(), i), b64); }
      catch { where = "IndexedDB"; }
    }
    if (where === "IndexedDB") { await idbPut(dataKey(gid(), i), bytes); localStorage.removeItem(dataKey(gid(), i)); }
    else idbDel(dataKey(gid(), i));
    const slots = readMeta();
    slots[i] = { ts: Date.now(), size: rawBytes.length, where, gz, thumb: thumb || null };
    writeMeta(slots); refresh();
    return slots[i];
  }
  async function fetchBytes(i) {
    const meta = readMeta()[i]; if (!meta) return null;
    let bytes = null;
    if (meta.where === "localStorage") {
      const b64 = localStorage.getItem(dataKey(gid(), i));
      if (b64) bytes = b64ToBytes(b64);
    } else bytes = await idbGet(dataKey(gid(), i));
    if (!bytes) return null;
    return gunzipBytes(bytes, meta.gz);
  }

  async function save(i) {
    if (busy) return; selected = i;
    const meta = readMeta()[i];
    if (meta && !confirm(`Slot ${i + 1} already has a save (${new Date(meta.ts).toLocaleString()}). Overwrite it?`)) { refresh(); return; }
    busy = true; status(`Saving to slot ${i + 1}… (a few seconds)`);
    try {
      const thumb = captureThumbnail();
      const r = await captureState();
      if (!r?.bytes) throw new Error(r?.error || "core returned no state");
      const m = await store(i, new Uint8Array(r.bytes), thumb);
      status(`💾 Saved to slot ${i + 1} (${(m.size / 1048576).toFixed(1)} MB, ${m.where})`);
    } catch (e) { status(`Save failed: ${e?.message || e}`, "error"); }
    finally { busy = false; refresh(); }
  }
  async function load(i) {
    if (busy) return; selected = i;
    if (!readMeta()[i]) { status(`Slot ${i + 1} is empty — press 💾 Save first`, "error"); refresh(); return; }
    busy = true; status(`Loading slot ${i + 1}…`);
    try {
      const bytes = await fetchBytes(i);
      if (!bytes) throw new Error("saved data missing");
      const r = await loadState(bytes);
      if (!r?.loaded) throw new Error(r?.error || `core rejected state (rc=${r?.rc ?? "?"})`);
      status(`▶ Loaded slot ${i + 1}`);
    } catch (e) { status(`Load failed: ${e?.message || e}`, "error"); }
    finally { busy = false; refresh(); }
  }
  async function remove(i) {
    if (!confirm(`Delete the save in slot ${i + 1}?`)) return;
    localStorage.removeItem(dataKey(gid(), i)); await idbDel(dataKey(gid(), i));
    const slots = readMeta(); slots[i] = null; writeMeta(slots); refresh();
    status(`Slot ${i + 1} deleted`);
  }
  async function download(i) {
    const bytes = await fetchBytes(i); if (!bytes) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    a.download = `${gid()}-slot${i + 1}.sav`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  const importInput = document.createElement("input");
  importInput.type = "file"; importInput.accept = ".sav"; importInput.hidden = true;
  document.body.appendChild(importInput);
  let importSlot = 0;
  importInput.addEventListener("change", async () => {
    const f = importInput.files?.[0]; importInput.value = ""; if (!f) return;
    const bytes = new Uint8Array(await f.arrayBuffer());
    await store(importSlot, bytes, null);
    status(`Imported ${f.name} into slot ${importSlot + 1} — press ▶ Load to play it`);
  });

  function refresh() {
    if (!container) return;
    const slots = readMeta();
    container.innerHTML = "";
    slots.forEach((m, i) => {
      const card = document.createElement("div");
      card.className = "save-slot" + (i === selected ? " selected" : "");
      card.innerHTML = `
        <button type="button" class="slot-main" aria-label="Select slot ${i + 1}">
          ${m?.thumb ? `<img alt="" src="${m.thumb}">` : `<span class="slot-empty">${m ? "💾" : "·"}</span>`}
          <span class="slot-label">Slot ${i + 1}${i === selected ? " ⭐" : ""}</span>
          <span class="slot-meta">${m ? `${new Date(m.ts).toLocaleDateString()} ${new Date(m.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} · ${(m.size / 1048576).toFixed(1)}MB` : "empty"}</span>
        </button>
        <div class="slot-btns">
          <button type="button" data-act="save">💾 Save</button>
          <button type="button" data-act="load" ${m ? "" : "disabled"}>▶ Load</button>
          <button type="button" data-act="dl" ${m ? "" : "disabled"} title="Download .sav">⬇</button>
          <button type="button" data-act="imp" title="Import .sav into this slot">⬆</button>
          <button type="button" data-act="del" ${m ? "" : "disabled"} title="Delete">🗑</button>
        </div>`;
      card.querySelector(".slot-main").addEventListener("click", () => { selected = i; refresh(); });
      card.querySelectorAll("[data-act]").forEach(b => b.addEventListener("click", () => {
        const act = b.dataset.act;
        if (act === "save") save(i); else if (act === "load") load(i);
        else if (act === "del") remove(i); else if (act === "dl") download(i);
        else if (act === "imp") { importSlot = i; selected = i; importInput.click(); }
      }));
      container.appendChild(card);
    });
  }
  refresh();
  return { refresh, save, load, get selected() { return selected; },
           saveSelected: () => save(selected), loadSelected: () => load(selected) };
}
