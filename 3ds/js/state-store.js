// Web3DS save-state store: localStorage first, IndexedDB overflow (Phase 2 hybrid).
import { fmtBytes } from './cci.js';
/* ---------------- save-state store (localStorage) ---------------- */
function bytesToBase64(bytes){
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK)
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  return btoa(s);
}
function base64ToBytes(b64){
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
async function gzip(bytes){
  if (typeof CompressionStream === 'undefined') return null;
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function gunzip(bytes){
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

class SaveStateStore {
  constructor(storage){
    this.storage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!this.storage) throw new Error('localStorage unavailable');
    this.prefix = 'web3ds:v1:state:';
  }
  key(gameId, slot){ return this.prefix + gameId + ':' + slot; }
  async save(gameId, slot, bytes, meta){
    meta = meta || {};
    const packed = await gzip(bytes);
    const useGzip = packed && packed.length < bytes.length;
    const envelope = {
      app: 'web3ds-state', version: 1,
      gameId, slot,
      gameName: meta.gameName || '',
      core: meta.core || 'shell',
      createdAt: new Date().toISOString(),
      rawSize: bytes.length,
      encoding: useGzip ? 'gzip+base64' : 'base64',
      thumbnail: meta.thumbnail || null,
      data: bytesToBase64(useGzip ? packed : bytes),
    };
    const text = JSON.stringify(envelope);
    try {
      this.storage.setItem(this.key(gameId, slot), text);
    } catch (e){
      const err = new Error('localStorage is full (' + fmtBytes(text.length) + ' state did not fit). Export the state to a file instead, or delete old slots.');
      err.code = 'QUOTA'; err.envelope = envelope;
      throw err;
    }
    return this.summarize(envelope, text.length);
  }
  summarize(env, storedChars){
    return { gameId: env.gameId, slot: env.slot, gameName: env.gameName, core: env.core,
             createdAt: env.createdAt, rawSize: env.rawSize, encoding: env.encoding,
             thumbnail: env.thumbnail || null, storedSize: storedChars || null };
  }
  readEnvelope(gameId, slot){
    const text = this.storage.getItem(this.key(gameId, slot));
    if (!text) return null;
    const env = JSON.parse(text);
    if (env.app !== 'web3ds-state') throw new Error('Not a Web3DS save state');
    return { env, storedChars: text.length };
  }
  async load(gameId, slot){
    const found = this.readEnvelope(gameId, slot);
    if (!found) return null;
    return { meta: this.summarize(found.env, found.storedChars), bytes: await this.decode(found.env) };
  }
  async decode(env){
    const packed = base64ToBytes(env.data);
    const bytes = env.encoding === 'gzip+base64' ? await gunzip(packed) : packed;
    if (bytes.length !== env.rawSize) throw new Error('Save state is corrupted (size mismatch)');
    return bytes;
  }
  list(gameId, slots){
    const out = [];
    for (let slot = 0; slot < (slots || 8); slot++){
      try {
        const found = this.readEnvelope(gameId, slot);
        out.push(found ? this.summarize(found.env, found.storedChars) : null);
      } catch (e){ out.push({ slot, error: e.message }); }
    }
    return out;
  }
  remove(gameId, slot){ this.storage.removeItem(this.key(gameId, slot)); }
  usageBytes(){
    let total = 0;
    for (let i = 0; i < this.storage.length; i++){
      const k = this.storage.key(i);
      if (k && k.startsWith('web3ds:')) total += (k.length + (this.storage.getItem(k) || '').length) * 2;
    }
    return total;
  }
  exportText(gameId, slot){
    const text = this.storage.getItem(this.key(gameId, slot));
    if (!text) throw new Error('That slot is empty');
    return text;
  }
  async importText(text){
    const env = JSON.parse(text);
    if (env.app !== 'web3ds-state' || !env.gameId || env.slot == null) throw new Error('Not a Web3DS save-state file');
    await this.decode(env); // validate before storing anything
    try { this.storage.setItem(this.key(env.gameId, env.slot), text); }
    catch (e){ throw new Error('localStorage is full — the imported state did not fit. Delete old slots first.'); }
    return this.summarize(env, text.length);
  }
}

/* ---------------- Phase 2 hybrid: localStorage first, IndexedDB overflow ----------------
   Real Azahar states can be far larger than the ~5 MB localStorage cap.
   Policy (shown honestly in the UI per slot):
   - state fits  -> stored in localStorage, exactly like Phase 1;
   - too big     -> state bytes go to IndexedDB, while localStorage keeps the
                    slot index entry (game, date, size, thumbnail);
   - export/import to a .web3ds-state file always works either way. */
function indexedDbOverflow() {
  if (typeof indexedDB === 'undefined') return null;
  const open = () => new Promise((resolve, reject) => {
    const req = indexedDB.open('web3ds-states', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('overflow');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const run = async (mode, fn) => {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('overflow', mode);
        const req = fn(tx.objectStore('overflow'));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally { db.close(); }
  };
  return {
    get: (key) => run('readonly', (s) => s.get(key)),
    put: (key, value) => run('readwrite', (s) => s.put(value, key)),
    delete: (key) => run('readwrite', (s) => s.delete(key)),
  };
}

class HybridStateStore {
  constructor(storage, overflow) {
    this.local = new SaveStateStore(storage);
    this.storage = this.local.storage;
    this.overflow = overflow !== undefined ? overflow : indexedDbOverflow();
    this.indexPrefix = 'web3ds:v1:state-index:';
  }
  indexKey(gameId, slot) { return this.indexPrefix + gameId + ':' + slot; }
  overflowKey(gameId, slot) { return gameId + ':' + slot; }
  readIndex(gameId, slot) {
    try {
      const text = this.storage.getItem(this.indexKey(gameId, slot));
      return text ? JSON.parse(text) : null;
    } catch { return null; }
  }
  writeIndex(info) {
    const entry = { ...info, storage: 'indexeddb-overflow' };
    try {
      this.storage.setItem(this.indexKey(info.gameId, info.slot), JSON.stringify(entry));
    } catch {
      // Thumbnail is the bulky part; the index itself must survive.
      this.storage.setItem(this.indexKey(info.gameId, info.slot),
        JSON.stringify({ ...entry, thumbnail: null }));
    }
  }
  async save(gameId, slot, bytes, meta) {
    try {
      const info = await this.local.save(gameId, slot, bytes, meta);
      this.storage.removeItem(this.indexKey(gameId, slot));
      if (this.overflow) await this.overflow.delete(this.overflowKey(gameId, slot)).catch(() => {});
      return { ...info, storage: 'localStorage' };
    } catch (err) {
      if (err.code !== 'QUOTA' || !this.overflow || !err.envelope) throw err;
      const text = JSON.stringify(err.envelope);
      await this.overflow.put(this.overflowKey(gameId, slot), text);
      const info = { ...this.local.summarize(err.envelope, text.length), storage: 'indexeddb-overflow' };
      this.writeIndex(info);
      return info;
    }
  }
  async load(gameId, slot) {
    const local = await this.local.load(gameId, slot);
    if (local) return { meta: { ...local.meta, storage: 'localStorage' }, bytes: local.bytes };
    if (!this.overflow) return null;
    const text = await this.overflow.get(this.overflowKey(gameId, slot));
    if (!text) return null;
    const env = JSON.parse(text);
    if (env.app !== 'web3ds-state') throw new Error('Not a Web3DS save state');
    return {
      meta: { ...this.local.summarize(env, text.length), storage: 'indexeddb-overflow' },
      bytes: await this.local.decode(env),
    };
  }
  list(gameId, slots) {
    const local = this.local.list(gameId, slots);
    return local.map((info, slot) => {
      if (info) return { ...info, storage: 'localStorage' };
      const index = this.readIndex(gameId, slot);
      return index ? { ...index, storage: 'indexeddb-overflow' } : null;
    });
  }
  async remove(gameId, slot) {
    this.local.remove(gameId, slot);
    this.storage.removeItem(this.indexKey(gameId, slot));
    if (this.overflow) await this.overflow.delete(this.overflowKey(gameId, slot)).catch(() => {});
  }
  async exportText(gameId, slot) {
    const localText = this.storage.getItem(this.local.key(gameId, slot));
    if (localText) return localText;
    if (this.overflow) {
      const text = await this.overflow.get(this.overflowKey(gameId, slot));
      if (text) return text;
    }
    throw new Error('That slot is empty');
  }
  async importText(text) {
    const env = JSON.parse(text);
    if (env.app !== 'web3ds-state' || !env.gameId || env.slot == null)
      throw new Error('Not a Web3DS save-state file');
    await this.local.decode(env); // validate before storing anything
    try {
      const info = await this.local.importText(text);
      this.storage.removeItem(this.indexKey(env.gameId, env.slot));
      if (this.overflow) await this.overflow.delete(this.overflowKey(env.gameId, env.slot)).catch(() => {});
      return { ...info, storage: 'localStorage' };
    } catch (err) {
      if (!this.overflow || !/localStorage is full/.test(err.message)) throw err;
      await this.overflow.put(this.overflowKey(env.gameId, env.slot), text);
      const info = { ...this.local.summarize(env, text.length), storage: 'indexeddb-overflow' };
      this.writeIndex(info);
      return info;
    }
  }
  usageBytes() { return this.local.usageBytes(); }
}

export { SaveStateStore, HybridStateStore, bytesToBase64, base64ToBytes };
