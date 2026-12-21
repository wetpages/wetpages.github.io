// Web3DS CCI/NCCH header parser (Phase 1, unchanged logic).
/* ---------------- binary helpers ---------------- */
const MEDIA_UNIT = 0x200;
function u16le(b, o){ return b[o] | (b[o+1] << 8); }
function u32le(b, o){ return (b[o] | (b[o+1] << 8) | (b[o+2] << 16) | (b[o+3] << 24)) >>> 0; }
function u64hex(b, o){
  let s = '';
  for (let i = 7; i >= 0; i--) s += b[o+i].toString(16).padStart(2, '0');
  return s;
}
function ascii(b, o, len){
  let s = '';
  for (let i = 0; i < len; i++){ const c = b[o+i]; if (c === 0) break; s += String.fromCharCode(c); }
  return s.trim();
}
function hexBytes(b, o, len){
  let s = '';
  for (let i = 0; i < len; i++) s += b[o+i].toString(16).padStart(2, '0');
  return s;
}
function fmtBytes(n){
  if (n == null || isNaN(n)) return '—';
  const units = ['B','KB','MB','GB'];
  let i = 0; while (n >= 1024 && i < units.length - 1){ n /= 1024; i++; }
  return (i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + units[i];
}

/* ---------------- NCCH (one partition / CXI) ---------------- */
const PARTITION_ROLES = ['Executable (CXI)','E-Manual','Download Play child','—','—','—','New 3DS update','Update data'];
function parseNCCHHeader(b){
  if (!b || b.length < 0x200) throw new Error('NCCH header too small');
  const magic = ascii(b, 0x100, 4);
  if (magic !== 'NCCH') throw new Error('No NCCH magic (found "' + (magic || '????') + '")');
  const flags = Array.from(b.slice(0x188, 0x190));
  const unitExp = flags[6] <= 4 ? flags[6] : 0;
  const unit = MEDIA_UNIT << unitExp;
  const typeBits = flags[5];
  const kinds = [];
  if (typeBits & 0x02) kinds.push('Executable');
  if (typeBits & 0x01) kinds.push('RomFS');
  if (typeBits & 0x08) kinds.push('Manual');
  if (typeBits & 0x04) kinds.push('Update/Child');
  if (typeBits & 0x10) kinds.push('Trial');
  const noCrypto = (flags[7] & 0x04) !== 0;
  const fixedKey = (flags[7] & 0x01) !== 0;
  const seedCrypto = (flags[7] & 0x20) !== 0;
  const region = (offAt, sizeAt) => ({ offset: u32le(b, offAt) * unit, size: u32le(b, sizeAt) * unit });
  return {
    magic,
    contentSize: u32le(b, 0x104) * unit,
    partitionId: u64hex(b, 0x108),
    makerCode: ascii(b, 0x110, 2),
    version: u16le(b, 0x112),
    programId: u64hex(b, 0x118),
    productCode: ascii(b, 0x150, 0x10),
    exheaderSize: u32le(b, 0x180),
    flags,
    platform: flags[4] === 1 ? 'CTR (3DS)' : 'platform ' + flags[4],
    kinds,
    isExecutable: (typeBits & 0x02) !== 0,
    crypto: noCrypto ? 'none (decrypted)' : fixedKey ? 'fixed zero key' : seedCrypto ? 'retail + 9.6 seed' : 'retail encrypted',
    decrypted: noCrypto,
    plain: region(0x190, 0x194),
    logo: region(0x198, 0x19C),
    exefs: region(0x1A0, 0x1A4),
    romfs: region(0x1B0, 0x1B4),
  };
}

/* ---------------- NCSD (CCI / .3ds container) ---------------- */
function parseNCSDHeader(b){
  if (!b || b.length < 0x200) throw new Error('File too small to be a CCI (needs at least a 512-byte header)');
  const magic = ascii(b, 0x100, 4);
  if (magic !== 'NCSD') throw new Error('No NCSD magic at 0x100 (found "' + (magic || '????') + '") — not a .cci/.3ds cartridge image');
  const flags = Array.from(b.slice(0x188, 0x190));
  const unitExp = flags[6] <= 4 ? flags[6] : 0;
  const unit = MEDIA_UNIT << unitExp;
  const partitions = [];
  for (let i = 0; i < 8; i++){
    const offset = u32le(b, 0x120 + i * 8) * unit;
    const length = u32le(b, 0x124 + i * 8) * unit;
    partitions.push({
      index: i,
      role: PARTITION_ROLES[i],
      offset, length,
      fsType: b[0x110 + i],
      cryptType: b[0x118 + i],
      partitionId: b.length >= 0x198 ? u64hex(b, 0x190 + i * 8) : null,
      ncch: null, ncchError: null,
    });
  }
  const writableAddr = b.length >= 0x204 ? u32le(b, 0x200) : null;
  return {
    magic,
    imageSize: u32le(b, 0x104) * unit,
    mediaId: u64hex(b, 0x108),
    flags,
    mediaPlatform: flags[4],
    cardType: writableAddr === 0xFFFFFFFF ? 'CARD1 (save on separate chip)' : writableAddr != null ? 'CARD2 (save inside ROM area)' : 'unknown',
    filledSize: b.length >= 0x304 ? u32le(b, 0x300) : null,
    partitions,
  };
}

/* Read only headers (a CCI can be gigabytes — never load it whole). */
async function parseCartridgeFile(file){
  const head = new Uint8Array(await file.slice(0, Math.min(file.size, 0x4000)).arrayBuffer());
  const magic = head.length >= 0x104 ? ascii(head, 0x100, 4) : '';
  if (magic === 'NCCH'){
    const ncch = parseNCCHHeader(head);
    return { format: 'NCCH (CXI/APP)', fileName: file.name, fileSize: file.size,
             mediaId: null, imageSize: ncch.contentSize, cardType: null,
             partitions: [{ index: 0, role: 'Executable (CXI)', offset: 0, length: ncch.contentSize, ncch, ncchError: null }],
             gameId: ncch.programId || ncch.partitionId, main: ncch };
  }
  const ncsd = parseNCSDHeader(head);
  for (const p of ncsd.partitions){
    if (p.length === 0) continue;
    try {
      const ph = new Uint8Array(await file.slice(p.offset, Math.min(file.size, p.offset + 0x200)).arrayBuffer());
      p.ncch = parseNCCHHeader(ph);
    } catch (e){ p.ncchError = e.message; }
  }
  const main = (ncsd.partitions[0] && ncsd.partitions[0].ncch) || null;
  return { format: 'NCSD (CCI/.3ds)', fileName: file.name, fileSize: file.size,
           mediaId: ncsd.mediaId, imageSize: ncsd.imageSize, cardType: ncsd.cardType,
           filledSize: ncsd.filledSize, partitions: ncsd.partitions,
           gameId: (main && (main.programId || main.partitionId)) || ncsd.mediaId, main };
}

export { parseNCSDHeader, parseNCCHHeader, parseCartridgeFile, fmtBytes };
