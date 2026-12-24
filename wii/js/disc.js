// Wii / GameCube disc image header parsing (headers only, never whole file).
// Works in browser (window.WebWiiDisc) and Node (module.exports) for tests.
(function (root) {
  'use strict';
  const WII_MAGIC = 0x5d1c9ea3, GC_MAGIC = 0xc2339f3d;
  const REGIONS = { E: 'USA (NTSC-U)', P: 'Europe/Australia (PAL)', J: 'Japan (NTSC-J)',
    K: 'Korea', W: 'Taiwan', D: 'Germany (PAL)', F: 'France (PAL)', I: 'Italy (PAL)',
    S: 'Spain (PAL)', H: 'Netherlands (PAL)', R: 'Russia', X: 'Europe (PAL)', Y: 'Europe (PAL)', Z: 'Europe (PAL)' };
  const MAKERS = { '01': 'Nintendo', '08': 'Capcom', '41': 'Ubisoft', '52': 'Activision',
    '5D': 'Midway', '69': 'Electronic Arts', '7D': 'Vivendi', 'A4': 'Konami', 'AF': 'Namco',
    'B2': 'Bandai', 'D9': 'Banpresto', 'DA': 'Tomy', 'E9': 'Natsume', 'EB': 'Atlus', 'F3': 'Sega' };
  const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const ascii = (b, o, n) => Array.from(b.subarray(o, o + n), c => (c >= 32 && c < 127) ? String.fromCharCode(c) : '').join('').trim();

  function parseGameHeader(b, base) {
    // Standard GC/Wii disc header at `base`: game code 0x00, maker 0x04,
    // disc number 0x06, version 0x07, Wii magic 0x18, GC magic 0x1C, title 0x20.
    const gameId = ascii(b, base, 6);
    const makerCode = ascii(b, base + 4, 2);
    const wii = b.length >= base + 0x20 && u32be(b, base + 0x18) === WII_MAGIC;
    const gc = b.length >= base + 0x20 && u32be(b, base + 0x1c) === GC_MAGIC;
    return {
      gameId, makerCode, maker: MAKERS[makerCode] || ('Unknown (' + makerCode + ')'),
      discNumber: b[base + 6], version: b[base + 7],
      region: REGIONS[gameId[3]] || 'Unknown',
      system: wii ? 'Wii' : gc ? 'GameCube' : 'Unknown',
      wiiMagic: wii, gcMagic: gc,
      title: ascii(b, base + 0x20, 0x60),
    };
  }

  function parseDiscHeader(bytes, fileName, fileSize) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const name = (fileName || '').toLowerCase();
    const out = { fileName: fileName || '', fileSize: fileSize ?? b.length, format: 'unknown', ok: false, notes: [] };
    if (b.length < 0x60) { out.notes.push('File too small to contain a disc header.'); return out; }
    const magic4 = ascii(b, 0, 4);
    if (magic4 === 'WBFS') {
      out.format = 'WBFS';
      out.wbfs = { hdSectors: u32be(b, 4), hdSectorSize: 1 << b[8], wbfsSectorSize: 1 << b[9], version: b[10] };
      // First disc's header copy lives in the disc info table after the 12-byte
      // header + disc table; exact offset depends on sector size, so scan the
      // first WBFS sector region for the Wii/GC magic pair instead of guessing.
      let found = -1;
      for (let o = 0x100; o + 0x80 < Math.min(b.length, 0x10000); o += 4) {
        if (u32be(b, o + 0x18) === WII_MAGIC || u32be(b, o + 0x1c) === GC_MAGIC) { found = o; break; }
      }
      if (found >= 0) { Object.assign(out, parseGameHeader(b, found)); out.ok = true; }
      else out.notes.push('WBFS container detected; game header not in the first bytes read.');
      return out;
    }
    if (magic4.startsWith('RVZ') || magic4.startsWith('WIA')) {
      out.format = magic4.startsWith('RVZ') ? 'RVZ' : 'WIA';
      out.notes.push(out.format + ' is Dolphin\'s compressed format; header fields are inside compressed data (Phase 2 core will read them).');
      return out;
    }
    if (name.endsWith('.wbfs')) out.format = 'WBFS (by extension)';
    else if (name.endsWith('.rvz')) out.format = 'RVZ (by extension)';
    else if (name.endsWith('.gcm')) out.format = 'GCM';
    else if (name.endsWith('.iso')) out.format = 'ISO';
    else if (name.endsWith('.ciso')) out.format = 'CISO';
    else if (name.endsWith('.nkit.iso')) out.format = 'NKit ISO';
    const h = parseGameHeader(b, 0);
    Object.assign(out, h);
    out.ok = h.wiiMagic || h.gcMagic;
    if (!out.ok) out.notes.push('No Wii (0x5D1C9EA3) or GameCube (0xC2339F3D) disc magic found — not a raw GC/Wii disc image, or it is encrypted/compressed.');
    return out;
  }
  const api = { parseDiscHeader, WII_MAGIC, GC_MAGIC };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.WebWiiDisc = api;
})(typeof window !== 'undefined' ? window : globalThis);
