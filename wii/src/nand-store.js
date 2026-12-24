// In-game save (Wii NAND) persistence.
//
// The Dolphin core keeps its user dir at /dolphin-user (Wii NAND at
// /dolphin-user/Wii) in MEMFS, and the core was NOT linked with IDBFS —
// so in-game saves died on reload. This module snapshots the save files
// to IndexedDB from JS instead: restore before CoreInit, re-snapshot
// every 10 s + on hide/unload. No core rebuild needed.

export const NAND_ROOT = "/dolphin-user";
export const NAND_DB = "webwii-nand";
export const NAND_SYNC_MS = 10000;
// Disposable/regenerable dirs are excluded; everything else under the
// user dir (Wii NAND incl. title save data + SYSCONF, Config, GC) persists.
const EXCLUDED = ["Cache", "Shaders", "Dump", "ScreenShots", "Logs", "WiiSession", "StateSaves"];
export function shouldPersistPath(path) {
  if (!path.startsWith(NAND_ROOT + "/")) return false;
  const top = path.slice(NAND_ROOT.length + 1).split("/")[0];
  return !EXCLUDED.includes(top);
}

// Export bundle: one JSON file, base64 per file. Paths are relative to
// the user dir so it can be imported on another browser/machine.
export function encodeBundle(files) {
  const out = { format: "webwii-nand", version: 1, exportedAt: new Date().toISOString(), files: {} };
  for (const [path, bytes] of Object.entries(files)) {
    let bin = "";
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (let i = 0; i < u8.length; i += 0x8000)
      bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    out.files[path.replace(NAND_ROOT + "/", "")] = btoa(bin);
  }
  return new TextEncoder().encode(JSON.stringify(out));
}
export function decodeBundle(bytes) {
  const obj = JSON.parse(new TextDecoder().decode(bytes));
  if (obj.format !== "webwii-nand" || !obj.files) throw new Error("not a WebWii save file");
  const files = {};
  for (const [rel, b64] of Object.entries(obj.files)) {
    if (rel.includes("..")) continue;
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    files[`${NAND_ROOT}/${rel}`] = u8;
  }
  return files;
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(NAND_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const txDone = tx => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });

export async function idbLoadAll() {
  const db = await openDb();
  const store = db.transaction("files").objectStore("files");
  const [keys, vals] = await Promise.all([
    new Promise((res, rej) => { const r = store.getAllKeys(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }),
    new Promise((res, rej) => { const r = store.getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); })
  ]);
  db.close();
  const files = {};
  keys.forEach((k, i) => { files[k] = new Uint8Array(vals[i]); });
  return files;
}
export async function idbApply(changed, removed) {
  if (!Object.keys(changed).length && !removed.length) return;
  const db = await openDb();
  const tx = db.transaction("files", "readwrite");
  const store = tx.objectStore("files");
  for (const [path, bytes] of Object.entries(changed))
    store.put(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), path);
  for (const path of removed) store.delete(path);
  await txDone(tx);
  db.close();
}

// Walk MEMFS under the user dir -> {path: {size, mtime}} for persistable files.
export function scanFs(FS) {
  const found = {};
  const walk = dir => {
    let names;
    try { names = FS.readdir(dir); } catch { return; }
    for (const name of names) {
      if (name === "." || name === "..") continue;
      const path = `${dir}/${name}`;
      let st;
      try { st = FS.stat(path); } catch { continue; }
      if (FS.isDir(st.mode)) { if (shouldPersistPath(path + "/x")) walk(path); }
      else if (shouldPersistPath(path)) found[path] = { size: st.size, mtime: st.mtime?.getTime?.() ?? st.mtime ?? 0 };
    }
  };
  walk(NAND_ROOT);
  return found;
}
export function ensureParentDirs(FS, path) {
  let cur = "";
  for (const part of path.split("/").slice(0, -1).filter(Boolean)) {
    cur += "/" + part;
    try { FS.mkdir(cur); } catch { /* exists */ }
  }
}
