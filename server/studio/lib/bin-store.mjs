import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  GRAPHIC_SETS,
  ANIME_SETS,
  COORDINATE_SETS,
  parsePalette,
  parseSharedPalette,
  parseGraphic,
  renderIndexedToRgba,
  parseGraphicInfoAt,
  encodeGraphicInfoRecord,
  parseAnimeBlocks,
  encodeAnimeBlocks,
  lzo1xDecompress,
} from './cg-codec.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BIN_DIR = path.resolve(__dirname, '..', '..');
const DEFAULT_BACKUP_DIR = path.resolve(__dirname, '..', 'backups');

export class BinStore {
  constructor({ binDir = DEFAULT_BIN_DIR, backupDir = DEFAULT_BACKUP_DIR } = {}) {
    this.binDir = path.resolve(binDir);
    this.parentRoot = path.dirname(this.binDir);
    this.backupDir = path.resolve(backupDir);
    this.journalPath = path.join(this.backupDir, 'journal.json');

    this.graphicPacks = new Array(GRAPHIC_SETS.length).fill(null);
    this.tileIndex = new Map(); // tileId -> { packIdx, off, recId }
    this.tileAllIndex = new Map(); // tileId -> Array<{ packIdx, recId, off }>

    this.animePacks = new Map(); // packIdx -> { packIdx, label, info, data, infoPath, dataPath, fd, fileSize, recordsById, recordsList }
    this.animeIndex = new Map(); // animeId -> meta (last pack wins)
    this.animePreviewCache = new Map(); // `${packIdx}:${animeId}` -> preview meta
    this.coordIndex = new Map(); // animeId -> { animeId, addr, count, packIdx }
    this.coordFds = new Map();

    this.palettes = new Map(); // filename -> Uint32Array(256)
    this.paletteRaw = new Map(); // filename -> Buffer
    this.paletteNames = [];

    this.sharedPaletteTileIds = [];
    this.sharedPaletteCache = new Map();

    this.journal = [];
    this._writeQueue = Promise.resolve();
    this._txSeq = 0;
  }

  init() {
    this.close();
    fs.mkdirSync(this.backupDir, { recursive: true });
    this._loadJournal();
    this._loadPalettes();
    this._loadGraphicPacks();
    this._loadAnimePacks();
    this._loadCoordinates();
    this._buildSharedPaletteTable();
    return this.getSummary();
  }

  close() {
    for (const p of this.graphicPacks) {
      if (p && p.gfxFd != null) {
        try { fs.closeSync(p.gfxFd); } catch {}
        p.gfxFd = null;
      }
    }
    for (const p of this.animePacks.values()) {
      if (p && p.fd != null) {
        try { fs.closeSync(p.fd); } catch {}
        p.fd = null;
      }
    }
    for (const c of this.coordFds.values()) {
      if (c && c.fd != null) {
        try { fs.closeSync(c.fd); } catch {}
        c.fd = null;
      }
    }
    this.animePreviewCache.clear();
  }

  _loadJournal() {
    if (fs.existsSync(this.journalPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.journalPath, 'utf8'));
        this.journal = Array.isArray(parsed) ? parsed : [];
      } catch {
        this.journal = [];
      }
    } else {
      this.journal = [];
    }
  }

  _saveJournal() {
    fs.mkdirSync(this.backupDir, { recursive: true });
    const tmp = this.journalPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.journal, null, 2), 'utf8');
    fs.renameSync(tmp, this.journalPath);
  }

  _ensureOriginalBackup(relPath, absPath) {
    const safeName = relPath.replace(/[\\/]+/g, '__') + '.orig.bak';
    const bakPath = path.join(this.backupDir, safeName);
    if (!fs.existsSync(bakPath) && fs.existsSync(absPath)) {
      fs.copyFileSync(absPath, bakPath);
    }
    return bakPath;
  }

  _loadPalettes() {
    this.palettes.clear();
    this.paletteRaw.clear();
    this.paletteNames = [];
    const palDir = path.join(this.binDir, 'pal');
    if (!fs.existsSync(palDir)) return;
    const files = fs.readdirSync(palDir)
      .filter((f) => f.toLowerCase().endsWith('.cgp'))
      .sort((a, b) => a.localeCompare(b));
    for (const name of files) {
      const buf = fs.readFileSync(path.join(palDir, name));
      this.paletteRaw.set(name, buf);
      this.palettes.set(name, parsePalette(new Uint8Array(buf)));
      this.paletteNames.push(name);
    }
  }

  _loadGraphicPack(packIdx) {
    const set = GRAPHIC_SETS[packIdx];
    if (!set) return null;
    const infoPath = path.join(this.binDir, set.info);
    const dataPath = path.join(this.binDir, set.data);
    if (!fs.existsSync(infoPath) || !fs.existsSync(dataPath)) {
      this.graphicPacks[packIdx] = null;
      return null;
    }

    const prev = this.graphicPacks[packIdx];
    if (prev && prev.gfxFd != null) {
      try { fs.closeSync(prev.gfxFd); } catch {}
    }

    const infoBuf = fs.readFileSync(infoPath);
    const recCount = Math.floor(infoBuf.length / 40);
    const gfxFd = fs.openSync(dataPath, 'r');
    const gfxSize = fs.fstatSync(gfxFd).size;
    let recFallbackMap = null;
    let maxRecId = -1;

    for (let i = 0; i < recCount; i++) {
      const off = i * 40;
      const rid = infoBuf.readUInt32LE(off);
      if (rid > maxRecId) maxRecId = rid;
      if (rid !== i) {
        if (!recFallbackMap) recFallbackMap = new Map();
        recFallbackMap.set(rid, off);
      }
    }

    const pack = {
      packIdx,
      label: set.label,
      info: set.info,
      data: set.data,
      infoPath,
      dataPath,
      infoBuf,
      recCount,
      maxRecId,
      gfxFd,
      gfxSize,
      recFallbackMap,
    };
    this.graphicPacks[packIdx] = pack;
    return pack;
  }

  _rebuildGraphicPackRecMap(pack) {
    let recFallbackMap = null;
    let maxRecId = -1;
    const b = pack.infoBuf;
    for (let i = 0; i < pack.recCount; i++) {
      const off = i * 40;
      const rid = b.readUInt32LE(off);
      if (rid > maxRecId) maxRecId = rid;
      if (rid !== i) {
        if (!recFallbackMap) recFallbackMap = new Map();
        recFallbackMap.set(rid, off);
      }
    }
    pack.recFallbackMap = recFallbackMap;
    pack.maxRecId = maxRecId;
  }

  _rebuildTileIndexes() {
    this.tileIndex.clear();
    this.tileAllIndex.clear();
    for (let packIdx = 0; packIdx < this.graphicPacks.length; packIdx++) {
      const pack = this.graphicPacks[packIdx];
      if (!pack) continue;
      const b = pack.infoBuf;
      for (let i = 0; i < pack.recCount; i++) {
        const off = i * 40;
        const tid = b.readUInt32LE(off + 36);
        if (tid !== 0) {
          const recId = b.readUInt32LE(off);
          this.tileIndex.set(tid, { packIdx, off, recId });
          let arr = this.tileAllIndex.get(tid);
          if (!arr) {
            arr = [];
            this.tileAllIndex.set(tid, arr);
          }
          arr.push({ packIdx, recId, off });
        }
      }
    }
  }

  _loadGraphicPacks() {
    for (let i = 0; i < GRAPHIC_SETS.length; i++) {
      this._loadGraphicPack(i);
    }
    this._rebuildTileIndexes();
  }

  _loadAnimePack(set) {
    const infoPath = path.join(this.binDir, set.info);
    const dataPath = path.join(this.binDir, set.data);
    if (!fs.existsSync(infoPath) || !fs.existsSync(dataPath)) {
      this.animePacks.delete(set.packIdx);
      return null;
    }

    const prev = this.animePacks.get(set.packIdx);
    if (prev && prev.fd != null) {
      try { fs.closeSync(prev.fd); } catch {}
    }

    const infoBuf = fs.readFileSync(infoPath);
    const fd = fs.openSync(dataPath, 'r');
    const fileSize = fs.fstatSync(fd).size;

    const recs = [];
    for (let off = 0; off + 12 <= infoBuf.length; off += 12) {
      recs.push({
        off,
        animeId: infoBuf.readUInt32LE(off),
        addr: infoBuf.readUInt32LE(off + 4),
        count: infoBuf.readUInt16LE(off + 8),
        unk: infoBuf.readUInt16LE(off + 10),
      });
    }

    const sortedAddrs = [...new Set(recs.map((r) => r.addr))].sort((a, b) => a - b);
    const nextAddrMap = new Map();
    for (let i = 0; i < sortedAddrs.length; i++) {
      nextAddrMap.set(sortedAddrs[i], i + 1 < sortedAddrs.length ? sortedAddrs[i + 1] : fileSize);
    }

    const recordsById = new Map();
    let maxAnimeId = 0;
    for (const r of recs) {
      if (r.animeId > maxAnimeId) maxAnimeId = r.animeId;
      recordsById.set(r.animeId, {
        animeId: r.animeId,
        addr: r.addr,
        end: nextAddrMap.get(r.addr) || fileSize,
        count: r.count,
        unk: r.unk,
        packIdx: set.packIdx,
        infoOff: r.off,
      });
    }

    const recordsList = [...recordsById.values()].sort((a, b) => a.animeId - b.animeId);
    const packObj = {
      packIdx: set.packIdx,
      label: set.label,
      info: set.info,
      data: set.data,
      infoPath,
      dataPath,
      infoSize: infoBuf.length,
      fd,
      fileSize,
      rawRecordCount: recs.length,
      maxAnimeId,
      recordsById,
      recordsList,
    };
    this.animePacks.set(set.packIdx, packObj);
    const prefix = `${set.packIdx}:`;
    for (const key of this.animePreviewCache.keys()) {
      if (key.startsWith(prefix)) this.animePreviewCache.delete(key);
    }
    return packObj;
  }

  _rebuildGlobalAnimeIndex() {
    this.animeIndex.clear();
    for (const set of ANIME_SETS) {
      const p = this.animePacks.get(set.packIdx);
      if (!p) continue;
      for (const [id, meta] of p.recordsById) {
        this.animeIndex.set(id, meta);
      }
    }
  }

  _loadAnimePacks() {
    this.animePacks.clear();
    for (const set of ANIME_SETS) {
      this._loadAnimePack(set);
    }
    this._rebuildGlobalAnimeIndex();
  }

  _loadCoordinates() {
    this.coordIndex.clear();
    for (const c of this.coordFds.values()) {
      if (c && c.fd != null) {
        try { fs.closeSync(c.fd); } catch {}
      }
    }
    this.coordFds.clear();

    for (let cIdx = 0; cIdx < COORDINATE_SETS.length; cIdx++) {
      const set = COORDINATE_SETS[cIdx];
      const infoPath = path.join(this.binDir, set.info);
      const dataPath = path.join(this.binDir, set.data);
      if (!fs.existsSync(infoPath) || !fs.existsSync(dataPath)) continue;
      const infoBuf = fs.readFileSync(infoPath);
      if (infoBuf.length < 11) continue;
      const fd = fs.openSync(dataPath, 'r');
      const fileSize = fs.fstatSync(fd).size;
      this.coordFds.set(cIdx, { fd, fileSize, info: set.info, data: set.data });
      for (let off = 1; off + 10 <= infoBuf.length; off += 10) {
        const animeId = infoBuf.readUInt32LE(off);
        const addr = infoBuf.readUInt32LE(off + 4);
        const count = infoBuf.readUInt16LE(off + 8);
        if (addr + count * 8 <= fileSize) {
          this.coordIndex.set(animeId, { animeId, addr, count, packIdx: cIdx });
        }
      }
    }
  }

  _buildSharedPaletteTable() {
    this.sharedPaletteTileIds.length = 0;
    this.sharedPaletteCache.clear();
    const exePath = path.join(this.parentRoot, 'cg-plain.exe');
    if (fs.existsSync(exePath)) {
      try {
        const fd = fs.openSync(exePath, 'r');
        const sz = fs.fstatSync(fd).size;
        const baseOff = 0x17a910;
        const count = 1752;
        if (baseOff + count * 4 <= sz) {
          const buf = Buffer.allocUnsafe(count * 4);
          fs.readSync(fd, buf, 0, count * 4, baseOff);
          if (buf.readUInt32LE(0) === 0 && buf.readUInt32LE(4) === 110300 && buf.readUInt32LE(1545 * 4) === 104460) {
            for (let i = 0; i < count; i++) this.sharedPaletteTileIds.push(buf.readUInt32LE(i * 4));
          }
        }
        fs.closeSync(fd);
      } catch {}
    }

    const dbfPath = path.join(this.parentRoot, 'data', 'CGLoadSpr.dbf');
    if (fs.existsSync(dbfPath)) {
      try {
        const raw = fs.readFileSync(dbfPath);
        if (raw.length > 32 && raw.readUInt32LE(0) === 0x00464244) {
          const uncompLen = raw.readUInt32LE(4);
          const compLen = raw.readUInt32LE(8);
          if (32 + compLen <= raw.length) {
            const dec = lzo1xDecompress(new Uint8Array(raw.subarray(32, 32 + compLen)), uncompLen);
            if (dec.length >= 8) {
              const dv = new DataView(dec.buffer, dec.byteOffset, dec.byteLength);
              const cnt = dv.getUint32(0, true);
              const stride = dv.getUint32(4, true);
              const rows = [];
              for (let i = 0; i < cnt && 8 + (i + 1) * stride <= dec.length; i++) {
                const o = 8 + i * stride;
                rows.push([dv.getUint32(o, true), dv.getUint32(o + 4, true)]);
              }
              rows.sort((a, b) => a[0] - b[0]);
              for (const [, tid] of rows) this.sharedPaletteTileIds.push(tid);
            }
          }
        }
      } catch {}
    }
  }

  getSharedPaletteBuffer(palIdx) {
    if (!Number.isInteger(palIdx) || palIdx <= 0 || palIdx >= this.sharedPaletteTileIds.length) return null;
    if (this.sharedPaletteCache.has(palIdx)) return this.sharedPaletteCache.get(palIdx);
    const tid = this.sharedPaletteTileIds[palIdx];
    const hit = this.tileIndex.get(tid);
    if (!hit) { this.sharedPaletteCache.set(palIdx, null); return null; }
    const pack = this.graphicPacks[hit.packIdx];
    if (!pack) { this.sharedPaletteCache.set(palIdx, null); return null; }
    const b = pack.infoBuf;
    const addr = b.readUInt32LE(hit.off + 4);
    const len = b.readUInt32LE(hit.off + 8);
    if (len < 20 || addr + len > pack.gfxSize) { this.sharedPaletteCache.set(palIdx, null); return null; }
    const raw = Buffer.allocUnsafe(len);
    const bytesRead = fs.readSync(pack.gfxFd, raw, 0, len, addr);
    const parsed = parseGraphic(new Uint8Array(raw.subarray(0, bytesRead)));
    if (!parsed || !parsed.innerPaletteBgr) {
      this.sharedPaletteCache.set(palIdx, null);
      return null;
    }
    const palBuf = Buffer.alloc(768);
    Buffer.from(parsed.innerPaletteBgr).copy(palBuf, 0, 0, Math.min(768, parsed.innerPaletteBgr.length));
    this.sharedPaletteCache.set(palIdx, palBuf);
    return palBuf;
  }

  getPaletteRaw(name) {
    return this.paletteRaw.get(name) || this.paletteRaw.get('palet_00.cgp') || this.paletteRaw.values().next().value || null;
  }

  getPaletteUint32(name) {
    return this.palettes.get(name) || this.palettes.get('palet_00.cgp') || this.palettes.values().next().value || parsePalette(null);
  }

  getSummary() {
    let totalGraphics = 0;
    const packs = [];
    for (const p of this.graphicPacks) {
      if (!p) continue;
      totalGraphics += p.recCount;
      packs.push({
        packIdx: p.packIdx,
        label: p.label,
        info: p.info,
        data: p.data,
        recCount: p.recCount,
        maxRecId: p.maxRecId,
        infoSize: p.infoBuf.length,
        dataSize: p.gfxSize,
      });
    }
    let totalAnimes = 0;
    const animePacks = [];
    for (const p of this.animePacks.values()) {
      totalAnimes += p.recordsById.size;
      animePacks.push({
        packIdx: p.packIdx,
        label: p.label,
        info: p.info,
        data: p.data,
        count: p.recordsById.size,
        maxAnimeId: p.maxAnimeId,
        infoSize: p.infoSize,
        dataSize: p.fileSize,
      });
    }
    return {
      binDir: this.binDir,
      totalGraphics,
      totalTileIds: this.tileIndex.size,
      totalAnimes,
      totalCoords: this.coordIndex.size,
      sharedPaletteCount: this.sharedPaletteTileIds.length,
      palettes: this.paletteNames,
      packs,
      animePacks,
      journalCount: this.journal.length,
    };
  }

  _getGraphicRecordOffset(pack, recId) {
    if (!pack) return -1;
    const directOff = recId * 40;
    if (directOff >= 0 && directOff + 40 <= pack.infoBuf.length && pack.infoBuf.readUInt32LE(directOff) === recId) {
      return directOff;
    }
    if (pack.recFallbackMap && pack.recFallbackMap.has(recId)) {
      return pack.recFallbackMap.get(recId);
    }
    return -1;
  }

  listGraphics({ packIdx = 0, page = 1, pageSize = 60, query = '', onlyTiles = false, nonEmpty = false } = {}) {
    const pack = this.graphicPacks[Number(packIdx)];
    if (!pack) return { packIdx: Number(packIdx), total: 0, page: 1, pageSize, items: [] };

    const q = String(query || '').trim();
    const safePageSize = Math.max(1, Math.min(500, Number(pageSize) || 60));
    const safePage = Math.max(1, Number(page) || 1);

    // Parse query modes: t:1234, tile:1234, 100-200, or digits
    let mode = 'all';
    let targetNum = 0;
    let rangeStart = 0;
    let rangeEnd = 0;
    if (q) {
      const tileMatch = q.match(/^(?:t|tile)\s*:\s*(\d+)$/i);
      const rangeMatch = q.match(/^(\d+)\s*-\s*(\d+)$/);
      if (tileMatch) {
        mode = 'tile';
        targetNum = Number(tileMatch[1]);
      } else if (rangeMatch) {
        mode = 'range';
        rangeStart = Math.min(Number(rangeMatch[1]), Number(rangeMatch[2]));
        rangeEnd = Math.max(Number(rangeMatch[1]), Number(rangeMatch[2]));
      } else if (/^\d+$/.test(q)) {
        mode = 'num';
        targetNum = Number(q);
      } else {
        mode = 'text';
      }
    }

    const b = pack.infoBuf;
    const matchedOffsets = [];
    for (let i = 0; i < pack.recCount; i++) {
      const off = i * 40;
      const len = b.readUInt32LE(off + 8);
      const w = b.readInt32LE(off + 20);
      const h = b.readInt32LE(off + 24);
      const tileId = b.readUInt32LE(off + 36);

      if (nonEmpty && (len <= 0 || w <= 0 || h <= 0)) continue;
      if (onlyTiles && tileId === 0) continue;

      if (mode !== 'all') {
        const recId = b.readUInt32LE(off);
        if (mode === 'tile') {
          if (tileId !== targetNum) continue;
        } else if (mode === 'range') {
          if (recId < rangeStart || recId > rangeEnd) continue;
        } else if (mode === 'num') {
          if (recId !== targetNum && tileId !== targetNum && !String(recId).includes(q)) continue;
        } else {
          if (!String(recId).includes(q) && !String(tileId).includes(q)) continue;
        }
      }
      matchedOffsets.push(off);
    }

    const total = matchedOffsets.length;
    const totalPages = Math.max(1, Math.ceil(total / safePageSize));
    const clampedPage = Math.min(safePage, totalPages);
    const startIdx = (clampedPage - 1) * safePageSize;
    const endIdx = Math.min(total, startIdx + safePageSize);
    const items = [];
    for (let i = startIdx; i < endIdx; i++) {
      const rec = parseGraphicInfoAt(b, matchedOffsets[i]);
      rec.packIdx = pack.packIdx;
      items.push(rec);
    }

    return {
      packIdx: pack.packIdx,
      total,
      page: clampedPage,
      pageSize: safePageSize,
      totalPages,
      items,
    };
  }

  searchByTileId(tileId) {
    const tid = Number(tileId);
    if (!Number.isInteger(tid) || tid <= 0) return { tileId: tid, active: null, matches: [] };
    const matches = (this.tileAllIndex.get(tid) || []).map(({ packIdx, recId, off }) => {
      const pack = this.graphicPacks[packIdx];
      const rec = parseGraphicInfoAt(pack.infoBuf, off);
      return { ...rec, packIdx, packLabel: pack.label };
    });
    const activeHit = this.tileIndex.get(tid);
    const active = activeHit ? { packIdx: activeHit.packIdx, recId: activeHit.recId } : null;
    return { tileId: tid, active, matches };
  }

  readGraphicRecord(packIdx, recId) {
    const pack = this.graphicPacks[Number(packIdx)];
    if (!pack) return null;
    const off = this._getGraphicRecordOffset(pack, Number(recId));
    if (off < 0) return null;
    const rec = parseGraphicInfoAt(pack.infoBuf, off);
    rec.packIdx = pack.packIdx;
    rec.recordOffset = off;
    return rec;
  }

  readGraphicPacket(packIdx, recId) {
    const pack = this.graphicPacks[Number(packIdx)];
    if (!pack) return null;
    const off = this._getGraphicRecordOffset(pack, Number(recId));
    if (off < 0) return null;
    const rec = parseGraphicInfoAt(pack.infoBuf, off);
    if (rec.len === 0 || rec.addr + rec.len > pack.gfxSize) return null;

    const out = Buffer.allocUnsafe(28 + rec.len);
    out.writeUInt32LE(pack.packIdx >>> 0, 0);
    out.writeUInt32LE(rec.recId >>> 0, 4);
    out.writeInt32LE(rec.xoff | 0, 8);
    out.writeInt32LE(rec.yoff | 0, 12);
    out.writeInt32LE(rec.w | 0, 16);
    out.writeInt32LE(rec.h | 0, 20);
    out.writeUInt8(rec.tileEast & 0xff, 24);
    out.writeUInt8(rec.tileSouth & 0xff, 25);
    out.writeUInt16LE(rec.flags & 0xffff, 26);

    const bytesRead = fs.readSync(pack.gfxFd, out, 28, rec.len, rec.addr);
    if (bytesRead <= 0) return null;
    return {
      rec: { ...rec, packIdx: pack.packIdx },
      packet: bytesRead === rec.len ? out : out.subarray(0, 28 + bytesRead),
      rd: bytesRead === rec.len ? out.subarray(28) : out.subarray(28, 28 + bytesRead),
    };
  }

  renderGraphic(packIdx, recId, { palName = 'palet_00.cgp', palIdxOverride = 0, forceExternalPal = false } = {}) {
    const pkt = this.readGraphicPacket(packIdx, recId);
    if (!pkt) return null;
    const g = parseGraphic(new Uint8Array(pkt.rd));
    if (!g) return null;

    let palette = null;
    if (!forceExternalPal && palIdxOverride > 0) {
      const shared = this.getSharedPaletteBuffer(palIdxOverride);
      if (shared) palette = parseSharedPalette(new Uint8Array(shared));
    }
    if (!palette && !forceExternalPal && g.innerPalette) {
      palette = g.innerPalette;
    }
    if (!palette) {
      palette = this.getPaletteUint32(palName);
    }
    const rgba = renderIndexedToRgba(g.pixels, palette);
    return { rec: pkt.rec, g, pixels: g.pixels, palette, rgba };
  }

  listAnimes({ pack = 'all', page = 1, pageSize = 60, query = '' } = {}) {
    const safePageSize = Math.max(1, Math.min(500, Number(pageSize) || 60));
    const safePage = Math.max(1, Number(page) || 1);
    const q = String(query || '').trim();

    let source = [];
    if (pack === 'all' || pack === '' || pack == null) {
      for (const p of this.animePacks.values()) {
        for (const r of p.recordsList) source.push(r);
      }
      source.sort((a, b) => a.animeId - b.animeId || a.packIdx - b.packIdx);
    } else {
      const p = this.animePacks.get(Number(pack));
      if (p) source = p.recordsList;
    }

    let filtered = source;
    if (q) {
      const rangeMatch = q.match(/^(\d+)\s*-\s*(\d+)$/);
      if (rangeMatch) {
        const s = Math.min(Number(rangeMatch[1]), Number(rangeMatch[2]));
        const e = Math.max(Number(rangeMatch[1]), Number(rangeMatch[2]));
        filtered = source.filter((r) => r.animeId >= s && r.animeId <= e);
      } else {
        filtered = source.filter((r) => String(r.animeId).includes(q));
      }
    }

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / safePageSize));
    const clampedPage = Math.min(safePage, totalPages);
    const startIdx = (clampedPage - 1) * safePageSize;
    const items = filtered.slice(startIdx, startIdx + safePageSize).map((r) => ({
      animeId: r.animeId,
      packIdx: r.packIdx,
      count: r.count,
      unk: r.unk,
      addr: r.addr,
      hasCoord: this.coordIndex.has(r.animeId),
      ...this._getAnimePreviewMeta(r.packIdx, r.animeId),
    }));

    return { total, page: clampedPage, pageSize: safePageSize, totalPages, items };
  }

  _getAnimePreviewMeta(packIdx, animeId) {
    const key = `${packIdx}:${animeId}`;
    if (this.animePreviewCache.has(key)) return this.animePreviewCache.get(key);

    const empty = {
      previewDir: 0,
      previewAction: 0,
      previewGid: null,
      previewPalIdx: 0,
      previewMsPerFrame: 120,
      previewFrames: [],
    };
    const anime = this.readAnime(packIdx, animeId);
    if (!anime || !anime.blocks.length) {
      this.animePreviewCache.set(key, empty);
      return empty;
    }

    const withFrames = anime.blocks.filter((b) => b.frames && b.frames.length > 0);
    if (!withFrames.length) {
      this.animePreviewCache.set(key, empty);
      return empty;
    }

    const chosen =
      withFrames.find((b) => b.dir === 4 && b.action === 0) ||
      withFrames.find((b) => (b.dir === 3 || b.dir === 5) && b.action === 0) ||
      withFrames.find((b) => b.action === 0) ||
      withFrames[0];

    const meta = {
      previewDir: chosen.dir,
      previewAction: chosen.action,
      previewGid: chosen.frames[0].gid,
      previewPalIdx: chosen.palIdx || 0,
      previewMsPerFrame: Math.round(chosen.msPerFrame || 120),
      previewFrames: chosen.frames.slice(0, 8).map((f) => f.gid),
    };
    this.animePreviewCache.set(key, meta);
    return meta;
  }

  readCoord(animeId) {
    const meta = this.coordIndex.get(Number(animeId));
    if (!meta) return null;
    const fdInfo = this.coordFds.get(meta.packIdx);
    if (!fdInfo) return null;
    const byteLen = meta.count * 8;
    if (byteLen <= 0 || meta.addr + byteLen > fdInfo.fileSize) return null;
    const buf = Buffer.allocUnsafe(byteLen);
    const bytesRead = fs.readSync(fdInfo.fd, buf, 0, byteLen, meta.addr);
    const n = Math.floor(bytesRead / 8);
    const entries = new Array(n);
    for (let i = 0; i < n; i++) {
      const o = i * 8;
      entries[i] = {
        gid: buf.readUInt32LE(o),
        xoff: buf.readInt16LE(o + 4),
        yoff: buf.readInt16LE(o + 6),
      };
    }
    return entries;
  }

  readAnime(packIdx, animeId) {
    let meta = null;
    if (packIdx !== undefined && packIdx !== null && packIdx !== 'auto') {
      const p = this.animePacks.get(Number(packIdx));
      if (p) meta = p.recordsById.get(Number(animeId)) || null;
    } else {
      meta = this.animeIndex.get(Number(animeId)) || null;
    }
    if (!meta) return null;

    const p = this.animePacks.get(meta.packIdx);
    if (!p) return null;
    const maxEnd = Math.min(p.fileSize, meta.end > meta.addr ? meta.end : p.fileSize);
    const span = Math.min(maxEnd - meta.addr, 4 * 1024 * 1024);
    if (span <= 0) return null;
    const buf = Buffer.allocUnsafe(span);
    const bytesRead = fs.readSync(p.fd, buf, 0, span, meta.addr);
    const blocks = parseAnimeBlocks(new Uint8Array(buf.subarray(0, bytesRead)), meta.count, meta.unk);
    const coords = this.readCoord(meta.animeId);
    return {
      animeId: meta.animeId,
      packIdx: meta.packIdx,
      unk: meta.unk,
      addr: meta.addr,
      count: meta.count,
      blocks,
      coords,
    };
  }

  renderAnimeBlockFrames(packIdx, animeId, { dir = 0, action = 0, palName = 'palet_00.cgp', useCoord = true } = {}) {
    const anime = this.readAnime(packIdx, animeId);
    if (!anime || !anime.blocks.length) return null;
    let blk = anime.blocks.find((b) => b.dir === Number(dir) && b.action === Number(action))
      || anime.blocks.find((b) => b.dir === Number(dir) && b.action === 0)
      || anime.blocks[0];
    if (!blk || !blk.frames.length) return null;

    const coordMap = new Map();
    if (useCoord && anime.coords) {
      for (const c of anime.coords) coordMap.set(c.gid, c);
    }

    const decoded = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const f of blk.frames) {
      const spr = this.renderGraphic(anime.packIdx, f.gid, {
        palName,
        palIdxOverride: blk.palIdx || 0,
      });
      if (!spr) continue;
      const cOff = coordMap.get(f.gid);
      const xoff = cOff ? cOff.xoff : spr.rec.xoff;
      const yoff = cOff ? cOff.yoff : spr.rec.yoff;
      const drawX = xoff + (f.dx || 0);
      const drawY = yoff + (f.dy || 0);
      minX = Math.min(minX, drawX);
      minY = Math.min(minY, drawY);
      maxX = Math.max(maxX, drawX + spr.g.w);
      maxY = Math.max(maxY, drawY + spr.g.h);
      decoded.push({ spr, drawX, drawY, delayMs: blk.msPerFrame || 120 });
    }
    if (!decoded.length) return null;

    const canvasW = Math.max(1, maxX - minX);
    const canvasH = Math.max(1, maxY - minY);
    const frames = decoded.map(({ spr, drawX, drawY, delayMs }) => {
      const ox = drawX - minX;
      const oy = drawY - minY;
      const idxPixels = new Uint8Array(canvasW * canvasH);
      const rgba = new Uint8ClampedArray(canvasW * canvasH * 4);
      const sw = spr.g.w;
      const sh = spr.g.h;
      for (let y = 0; y < sh; y++) {
        const dstRow = (oy + y) * canvasW + ox;
        const srcRow = y * sw;
        for (let x = 0; x < sw; x++) {
          const px = spr.pixels[srcRow + x];
          if (px === 0) continue;
          idxPixels[dstRow + x] = px;
          const rOff = (dstRow + x) * 4;
          const sOff = (srcRow + x) * 4;
          rgba[rOff] = spr.rgba[sOff];
          rgba[rOff + 1] = spr.rgba[sOff + 1];
          rgba[rOff + 2] = spr.rgba[sOff + 2];
          rgba[rOff + 3] = spr.rgba[sOff + 3];
        }
      }
      return {
        pixels: idxPixels,
        rgba,
        palette: spr.palette,
        delayMs,
        gid: spr.rec.recId,
      };
    });

    return {
      anime,
      block: blk,
      width: canvasW,
      height: canvasH,
      anchorX: -minX,
      anchorY: -minY,
      frames,
    };
  }

  _withWriteLock(fn) {
    const next = this._writeQueue.then(() => fn());
    this._writeQueue = next.catch(() => {});
    return next;
  }

  writeGraphic({ packIdx, mode = 'replace', recId, rdBuffer, meta = {} }) {
    return this._withWriteLock(() => this._writeGraphicSync({ packIdx, mode, recId, rdBuffer, meta }));
  }

  _writeGraphicSync({ packIdx, mode = 'replace', recId, rdBuffer, meta = {} }) {
    const pIdx = Number(packIdx);
    const pack = this.graphicPacks[pIdx];
    if (!pack) throw new Error(`Graphic pack ${packIdx} not found`);

    const rawRd = Buffer.isBuffer(rdBuffer) ? rdBuffer : Buffer.from(rdBuffer);
    const parsed = parseGraphic(new Uint8Array(rawRd));
    if (!parsed) throw new Error('Invalid RD graphic payload');

    const newAddr = pack.gfxSize >>> 0;
    const newLen = rawRd.length >>> 0;
    if (pack.gfxSize + newLen > 0xffffffff) {
      throw new Error(`Graphic pack ${pack.data} exceeds 4GB u32 offset limit`);
    }

    this._ensureOriginalBackup(pack.info, pack.infoPath);

    let targetRecId;
    let recordOffset;
    let oldRecordHex = null;
    let isAppend = false;
    let existingRec = null;

    if (mode === 'append') {
      isAppend = true;
      targetRecId = recId != null && Number.isInteger(Number(recId)) && Number(recId) > pack.maxRecId
        ? Number(recId)
        : pack.maxRecId + 1;
      recordOffset = pack.infoBuf.length;
    } else {
      targetRecId = Number(recId);
      recordOffset = this._getGraphicRecordOffset(pack, targetRecId);
      if (recordOffset < 0) {
        throw new Error(`Rec ID ${targetRecId} not found in pack ${pIdx}`);
      }
      existingRec = parseGraphicInfoAt(pack.infoBuf, recordOffset);
      oldRecordHex = pack.infoBuf.subarray(recordOffset, recordOffset + 40).toString('hex');
    }

    const newRec = {
      recId: targetRecId >>> 0,
      addr: newAddr,
      len: newLen,
      xoff: meta.xoff != null ? Number(meta.xoff) | 0 : (existingRec ? existingRec.xoff : -Math.floor(parsed.w / 2)),
      yoff: meta.yoff != null ? Number(meta.yoff) | 0 : (existingRec ? existingRec.yoff : -parsed.h),
      w: parsed.w | 0,
      h: parsed.h | 0,
      tileEast: meta.tileEast != null ? Number(meta.tileEast) & 0xff : (existingRec ? existingRec.tileEast : 1),
      tileSouth: meta.tileSouth != null ? Number(meta.tileSouth) & 0xff : (existingRec ? existingRec.tileSouth : 1),
      flags: meta.flags != null ? Number(meta.flags) & 0xffff : (existingRec ? existingRec.flags : 0),
      reserved: existingRec ? existingRec.reserved : 0,
      tileId: meta.tileId != null ? Number(meta.tileId) >>> 0 : (existingRec ? existingRec.tileId : 0),
    };
    const recBytes = Buffer.from(encodeGraphicInfoRecord(newRec));

    const oldInfoSize = pack.infoBuf.length;
    const oldDataSize = pack.gfxSize;

    // 1. Append RD bytes to Graphic_*.bin
    const dataWfd = fs.openSync(pack.dataPath, 'r+');
    try {
      fs.writeSync(dataWfd, rawRd, 0, rawRd.length, oldDataSize);
      fs.fsyncSync(dataWfd);
    } finally {
      fs.closeSync(dataWfd);
    }

    // 2. Update GraphicInfo_*.bin
    const infoWfd = fs.openSync(pack.infoPath, 'r+');
    try {
      fs.writeSync(infoWfd, recBytes, 0, 40, recordOffset);
      fs.fsyncSync(infoWfd);
    } finally {
      fs.closeSync(infoWfd);
    }

    // 3. Update in-memory pack & tile index
    pack.gfxSize = oldDataSize + rawRd.length;
    if (isAppend) {
      pack.infoBuf = Buffer.concat([pack.infoBuf, recBytes]);
      pack.recCount = Math.floor(pack.infoBuf.length / 40);
      if (targetRecId > pack.maxRecId) pack.maxRecId = targetRecId;
      if (targetRecId !== pack.recCount - 1) {
        if (!pack.recFallbackMap) pack.recFallbackMap = new Map();
        pack.recFallbackMap.set(targetRecId, recordOffset);
      }
    } else {
      recBytes.copy(pack.infoBuf, recordOffset);
    }
    this._rebuildTileIndexes();

    const tx = {
      id: `tx_${Date.now()}_${++this._txSeq}`,
      timestamp: new Date().toISOString(),
      type: isAppend ? 'graphic-append' : 'graphic-replace',
      description: `${isAppend ? '新增' : '替換'}圖片 Pack #${pIdx} Rec ${targetRecId} (${parsed.w}x${parsed.h}, ${newLen} bytes)`,
      packIdx: pIdx,
      infoRelPath: pack.info,
      dataRelPath: pack.data,
      oldInfoSize,
      oldDataSize,
      recordOffset,
      oldRecordHex,
      isAppend,
    };
    this.journal.push(tx);
    this._saveJournal();

    return { rec: { ...newRec, packIdx: pIdx }, transactionId: tx.id };
  }

  updateGraphicMeta({ packIdx, recId, meta = {} }) {
    return this._withWriteLock(() => {
      const pIdx = Number(packIdx);
      const pack = this.graphicPacks[pIdx];
      if (!pack) throw new Error(`Graphic pack ${packIdx} not found`);
      const targetRecId = Number(recId);
      const recordOffset = this._getGraphicRecordOffset(pack, targetRecId);
      if (recordOffset < 0) throw new Error(`Rec ID ${targetRecId} not found in pack ${pIdx}`);

      this._ensureOriginalBackup(pack.info, pack.infoPath);
      const existingRec = parseGraphicInfoAt(pack.infoBuf, recordOffset);
      const oldRecordHex = pack.infoBuf.subarray(recordOffset, recordOffset + 40).toString('hex');

      const newRec = {
        ...existingRec,
        xoff: meta.xoff != null ? Number(meta.xoff) | 0 : existingRec.xoff,
        yoff: meta.yoff != null ? Number(meta.yoff) | 0 : existingRec.yoff,
        tileEast: meta.tileEast != null ? Number(meta.tileEast) & 0xff : existingRec.tileEast,
        tileSouth: meta.tileSouth != null ? Number(meta.tileSouth) & 0xff : existingRec.tileSouth,
        flags: meta.flags != null ? Number(meta.flags) & 0xffff : existingRec.flags,
        tileId: meta.tileId != null ? Number(meta.tileId) >>> 0 : existingRec.tileId,
      };
      const recBytes = Buffer.from(encodeGraphicInfoRecord(newRec));

      const infoWfd = fs.openSync(pack.infoPath, 'r+');
      try {
        fs.writeSync(infoWfd, recBytes, 0, 40, recordOffset);
        fs.fsyncSync(infoWfd);
      } finally {
        fs.closeSync(infoWfd);
      }

      recBytes.copy(pack.infoBuf, recordOffset);
      this._rebuildTileIndexes();

      const tx = {
        id: `tx_${Date.now()}_${++this._txSeq}`,
        timestamp: new Date().toISOString(),
        type: 'graphic-meta',
        description: `修改圖片屬性 Pack #${pIdx} Rec ${targetRecId}`,
        packIdx: pIdx,
        infoRelPath: pack.info,
        dataRelPath: null,
        oldInfoSize: pack.infoBuf.length,
        oldDataSize: null,
        recordOffset,
        oldRecordHex,
        isAppend: false,
      };
      this.journal.push(tx);
      this._saveJournal();
      return { rec: { ...newRec, packIdx: pIdx }, transactionId: tx.id };
    });
  }

  renameGraphic({ packIdx, recId, newRecId, newTileId, swapIfExists = false }) {
    return this._withWriteLock(() => {
      const pIdx = Number(packIdx);
      const pack = this.graphicPacks[pIdx];
      if (!pack) throw new Error(`Graphic pack ${packIdx} not found`);

      const oldRecId = Number(recId);
      const targetRecId = newRecId != null && newRecId !== '' ? Number(newRecId) : oldRecId;
      if (!Number.isInteger(targetRecId) || targetRecId < 0 || targetRecId > 0xffffffff) {
        throw new Error('無效的目標圖檔序號 (Rec ID)，必須為 0 ～ 4294967295 的整數');
      }

      const targetTileId = newTileId != null && newTileId !== '' ? Number(newTileId) : null;
      if (targetTileId !== null && (!Number.isInteger(targetTileId) || targetTileId < 0 || targetTileId > 0xffffffff)) {
        throw new Error('無效的遊戲圖號 (Tile ID)，必須為 0 ～ 4294967295 的整數');
      }

      const recordOffset = this._getGraphicRecordOffset(pack, oldRecId);
      if (recordOffset < 0) throw new Error(`找不到 Pack #${pIdx} Rec ID ${oldRecId}`);

      const existingRec = parseGraphicInfoAt(pack.infoBuf, recordOffset);
      const finalTileId = targetTileId !== null ? (targetTileId >>> 0) : existingRec.tileId;
      if (targetRecId === oldRecId && finalTileId === existingRec.tileId) {
        return { rec: { ...existingRec, packIdx: pIdx }, swapped: false, unchanged: true };
      }

      let conflictOff = -1;
      let conflictRec = null;
      if (targetRecId !== oldRecId) {
        conflictOff = this._getGraphicRecordOffset(pack, targetRecId);
        if (conflictOff >= 0 && conflictOff !== recordOffset) {
          if (!swapIfExists) {
            throw new Error(`目標圖檔序號 (Rec ID) ${targetRecId} 在 Pack #${pIdx} 中已存在，請改用其他編號或勾選「若已存在則互換」`);
          }
          conflictRec = parseGraphicInfoAt(pack.infoBuf, conflictOff);
        } else {
          conflictOff = -1;
        }
      }

      this._ensureOriginalBackup(pack.info, pack.infoPath);
      const oldRecordHex = pack.infoBuf.subarray(recordOffset, recordOffset + 40).toString('hex');
      const updatedRec = { ...existingRec, recId: targetRecId >>> 0, tileId: finalTileId >>> 0 };
      const updatedBytes = Buffer.from(encodeGraphicInfoRecord(updatedRec));

      let extraRestores;
      let swappedBytes = null;
      let swappedRec = null;
      if (conflictOff >= 0 && conflictRec) {
        const oldConflictHex = pack.infoBuf.subarray(conflictOff, conflictOff + 40).toString('hex');
        extraRestores = [{ recordOffset: conflictOff, oldRecordHex: oldConflictHex }];
        swappedRec = { ...conflictRec, recId: oldRecId >>> 0 };
        swappedBytes = Buffer.from(encodeGraphicInfoRecord(swappedRec));
      }

      const infoWfd = fs.openSync(pack.infoPath, 'r+');
      try {
        fs.writeSync(infoWfd, updatedBytes, 0, 40, recordOffset);
        if (swappedBytes && conflictOff >= 0) {
          fs.writeSync(infoWfd, swappedBytes, 0, 40, conflictOff);
        }
        fs.fsyncSync(infoWfd);
      } finally {
        fs.closeSync(infoWfd);
      }

      updatedBytes.copy(pack.infoBuf, recordOffset);
      if (swappedBytes && conflictOff >= 0) {
        swappedBytes.copy(pack.infoBuf, conflictOff);
      }
      this._rebuildGraphicPackRecMap(pack);
      this._rebuildTileIndexes();

      const descParts = [];
      if (targetRecId !== oldRecId) {
        descParts.push(swappedRec ? `Rec ${oldRecId} ⇄ ${targetRecId}` : `Rec ${oldRecId} → ${targetRecId}`);
      }
      if (finalTileId !== existingRec.tileId) {
        descParts.push(`Tile ${existingRec.tileId} → ${finalTileId}`);
      }

      const tx = {
        id: `tx_${Date.now()}_${++this._txSeq}`,
        timestamp: new Date().toISOString(),
        type: 'graphic-rename',
        description: `修改圖片編號 Pack #${pIdx} (${descParts.join(', ')})`,
        packIdx: pIdx,
        infoRelPath: pack.info,
        dataRelPath: null,
        oldInfoSize: pack.infoBuf.length,
        oldDataSize: null,
        recordOffset,
        oldRecordHex,
        extraRestores,
        isAppend: false,
      };
      this.journal.push(tx);
      this._saveJournal();

      return {
        rec: { ...updatedRec, packIdx: pIdx },
        swapped: Boolean(swappedRec),
        swappedRec: swappedRec ? { ...swappedRec, packIdx: pIdx } : null,
        transactionId: tx.id,
      };
    });
  }

  batchRenumberGraphics({ packIdx, recIds, field = 'tileId', startId, step = 1 }) {
    return this._withWriteLock(() => {
      const pIdx = Number(packIdx);
      const pack = this.graphicPacks[pIdx];
      if (!pack) throw new Error(`Graphic pack ${packIdx} not found`);
      if (field !== 'tileId' && field !== 'recId') {
        throw new Error('field 必須為 tileId 或 recId');
      }

      const list = Array.isArray(recIds) ? recIds.map(Number).filter(Number.isInteger) : [];
      if (list.length === 0) throw new Error('請至少選取 1 張圖片');
      if (list.length > 2000) throw new Error('單次批次修改上限為 2000 筆');

      const start = Number(startId);
      const inc = Number(step || 1);
      if (!Number.isInteger(start) || start < 0 || start > 0xffffffff) {
        throw new Error('起始編號必須為 0 ～ 4294967295 的整數');
      }
      if (!Number.isInteger(inc) || inc <= 0) {
        throw new Error('遞增量必須為正整數');
      }
      if (start + (list.length - 1) * inc > 0xffffffff) {
        throw new Error('目標編號超出 32 位元無號整數上限');
      }

      const targets = [];
      const selectedOffsets = new Set();
      for (let i = 0; i < list.length; i++) {
        const rid = list[i];
        const off = this._getGraphicRecordOffset(pack, rid);
        if (off < 0) throw new Error(`找不到 Pack #${pIdx} Rec ID ${rid}`);
        if (selectedOffsets.has(off)) continue;
        selectedOffsets.add(off);
        const existingRec = parseGraphicInfoAt(pack.infoBuf, off);
        const newVal = (start + targets.length * inc) >>> 0;
        targets.push({ off, existingRec, newVal });
      }

      if (field === 'recId') {
        for (const t of targets) {
          const hitOff = this._getGraphicRecordOffset(pack, t.newVal);
          if (hitOff >= 0 && !selectedOffsets.has(hitOff)) {
            throw new Error(`目標 Rec ID ${t.newVal} 與未選取的現有圖片衝突，請更換起始編號`);
          }
        }
      }

      this._ensureOriginalBackup(pack.info, pack.infoPath);
      const restores = [];
      const writes = [];
      const mappings = [];

      for (const t of targets) {
        const oldRecordHex = pack.infoBuf.subarray(t.off, t.off + 40).toString('hex');
        restores.push({ recordOffset: t.off, oldRecordHex });
        const newRec = field === 'recId'
          ? { ...t.existingRec, recId: t.newVal }
          : { ...t.existingRec, tileId: t.newVal };
        const bytes = Buffer.from(encodeGraphicInfoRecord(newRec));
        writes.push({ off: t.off, bytes });
        mappings.push({
          oldRecId: t.existingRec.recId,
          oldTileId: t.existingRec.tileId,
          newRecId: newRec.recId,
          newTileId: newRec.tileId,
        });
      }

      const infoWfd = fs.openSync(pack.infoPath, 'r+');
      try {
        for (const w of writes) {
          fs.writeSync(infoWfd, w.bytes, 0, 40, w.off);
        }
        fs.fsyncSync(infoWfd);
      } finally {
        fs.closeSync(infoWfd);
      }

      for (const w of writes) {
        w.bytes.copy(pack.infoBuf, w.off);
      }
      if (field === 'recId') this._rebuildGraphicPackRecMap(pack);
      this._rebuildTileIndexes();

      const first = restores[0];
      const extraRestores = restores.length > 1 ? restores.slice(1) : undefined;
      const tx = {
        id: `tx_${Date.now()}_${++this._txSeq}`,
        timestamp: new Date().toISOString(),
        type: 'graphic-renumber',
        description: `批次修改圖片 ${field === 'recId' ? 'Rec ID' : 'Tile ID'} Pack #${pIdx} (${targets.length} 筆，起始 ${start})`,
        packIdx: pIdx,
        infoRelPath: pack.info,
        dataRelPath: null,
        oldInfoSize: pack.infoBuf.length,
        oldDataSize: null,
        recordOffset: first.recordOffset,
        oldRecordHex: first.oldRecordHex,
        extraRestores,
        isAppend: false,
      };
      this.journal.push(tx);
      this._saveJournal();

      return { updated: targets.length, field, mappings, transactionId: tx.id };
    });
  }

  renameAnime({ packIdx, animeId, newAnimeId, swapIfExists = false }) {
    return this._withWriteLock(() => {
      const pIdx = Number(packIdx);
      const set = ANIME_SETS.find((s) => s.packIdx === pIdx);
      const pack = this.animePacks.get(pIdx);
      if (!set || !pack) throw new Error(`Anime pack ${packIdx} not found`);

      const oldId = Number(animeId);
      const targetId = Number(newAnimeId);
      if (!Number.isInteger(targetId) || targetId <= 0 || targetId > 0xffffffff) {
        throw new Error('無效的目標動畫編號 (Anime ID)，必須為 1 ～ 4294967295 的整數');
      }

      const existing = pack.recordsById.get(oldId);
      if (!existing) throw new Error(`找不到 Pack #${pIdx} Anime ID ${oldId}`);
      if (targetId === oldId) {
        return { animeId: oldId, packIdx: pIdx, swapped: false, unchanged: true };
      }

      const conflict = pack.recordsById.get(targetId);
      if (conflict && !swapIfExists) {
        throw new Error(`目標動畫編號 ${targetId} 在 Pack #${pIdx} 中已存在，請改用其他編號或勾選「若編號已存在則互換」`);
      }

      this._ensureOriginalBackup(pack.info, pack.infoPath);
      const infoBuf = fs.readFileSync(pack.infoPath);
      const oldRecordHex = infoBuf.subarray(existing.infoOff, existing.infoOff + 12).toString('hex');

      const newRecBytes = Buffer.from(infoBuf.subarray(existing.infoOff, existing.infoOff + 12));
      newRecBytes.writeUInt32LE(targetId >>> 0, 0);

      let extraRestores;
      let swappedBytes = null;
      if (conflict) {
        const oldConflictHex = infoBuf.subarray(conflict.infoOff, conflict.infoOff + 12).toString('hex');
        extraRestores = [{ recordOffset: conflict.infoOff, oldRecordHex: oldConflictHex }];
        swappedBytes = Buffer.from(infoBuf.subarray(conflict.infoOff, conflict.infoOff + 12));
        swappedBytes.writeUInt32LE(oldId >>> 0, 0);
      }

      const infoWfd = fs.openSync(pack.infoPath, 'r+');
      try {
        fs.writeSync(infoWfd, newRecBytes, 0, 12, existing.infoOff);
        if (swappedBytes && conflict) {
          fs.writeSync(infoWfd, swappedBytes, 0, 12, conflict.infoOff);
        }
        fs.fsyncSync(infoWfd);
      } finally {
        fs.closeSync(infoWfd);
      }

      this._loadAnimePack(set);
      this._rebuildGlobalAnimeIndex();

      const tx = {
        id: `tx_${Date.now()}_${++this._txSeq}`,
        timestamp: new Date().toISOString(),
        type: 'anime-rename',
        description: `修改動畫編號 Pack #${pIdx} (${conflict ? `${oldId} ⇄ ${targetId}` : `${oldId} → ${targetId}`})`,
        packIdx: pIdx,
        infoRelPath: pack.info,
        dataRelPath: null,
        oldInfoSize: pack.infoSize,
        oldDataSize: null,
        recordOffset: existing.infoOff,
        oldRecordHex,
        extraRestores,
        isAppend: false,
      };
      this.journal.push(tx);
      this._saveJournal();

      return { animeId: targetId, packIdx: pIdx, swapped: Boolean(conflict), transactionId: tx.id };
    });
  }

  writeAnime({ packIdx, mode = 'replace', animeId, unk, blocks, newSprites = null }) {
    return this._withWriteLock(() => {
      const pIdx = Number(packIdx);
      const set = ANIME_SETS.find((s) => s.packIdx === pIdx);
      const pack = this.animePacks.get(pIdx);
      if (!set || !pack) throw new Error(`Anime pack ${packIdx} not found`);
      if (!Array.isArray(blocks) || blocks.length === 0) throw new Error('Animation blocks cannot be empty');

      // If PNG-sequence sprites are bundled, append them into matching Graphic pack first
      let resolvedBlocks = blocks;
      const spriteTxIds = [];
      if (Array.isArray(newSprites) && newSprites.length > 0) {
        const assignedRecIds = [];
        for (const spr of newSprites) {
          const rdBuf = Buffer.from(spr.rdBase64, 'base64');
          const res = this._writeGraphicSync({
            packIdx: pIdx,
            mode: 'append',
            rdBuffer: rdBuf,
            meta: spr.meta || {},
          });
          assignedRecIds.push(res.rec.recId);
          spriteTxIds.push(res.transactionId);
        }
        resolvedBlocks = blocks.map((blk) => ({
          ...blk,
          frames: blk.frames.map((f) => ({
            ...f,
            gid: f.newSpriteIdx != null ? assignedRecIds[f.newSpriteIdx] : f.gid,
          })),
        }));
      }

      const existing = pack.recordsById.get(Number(animeId));
      const isAppend = mode === 'append' || !existing;
      const targetAnimeId = Number(animeId) > 0
        ? Number(animeId) >>> 0
        : (pack.maxAnimeId + 1) >>> 0;
      const targetUnk = unk != null ? (Number(unk) & 0xffff) : (existing ? existing.unk : 1);

      const encodedData = Buffer.from(encodeAnimeBlocks(resolvedBlocks, targetUnk));
      const oldInfoSize = pack.infoSize;
      const oldDataSize = pack.fileSize;
      if (oldDataSize + encodedData.length > 0xffffffff) {
        throw new Error(`Anime pack ${pack.data} exceeds 4GB limit`);
      }

      this._ensureOriginalBackup(pack.info, pack.infoPath);

      const recBytes = Buffer.allocUnsafe(12);
      recBytes.writeUInt32LE(targetAnimeId >>> 0, 0);
      recBytes.writeUInt32LE(oldDataSize >>> 0, 4);
      recBytes.writeUInt16LE(resolvedBlocks.length & 0xffff, 8);
      recBytes.writeUInt16LE(targetUnk & 0xffff, 10);

      let recordOffset;
      let oldRecordHex = null;
      if (isAppend) {
        recordOffset = oldInfoSize;
      } else {
        recordOffset = existing.infoOff;
        const infoBuf = fs.readFileSync(pack.infoPath);
        oldRecordHex = infoBuf.subarray(recordOffset, recordOffset + 12).toString('hex');
      }

      // 1. Append to Anime_*.bin
      const dataWfd = fs.openSync(pack.dataPath, 'r+');
      try {
        fs.writeSync(dataWfd, encodedData, 0, encodedData.length, oldDataSize);
        fs.fsyncSync(dataWfd);
      } finally {
        fs.closeSync(dataWfd);
      }

      // 2. Write AnimeInfo_*.bin
      const infoWfd = fs.openSync(pack.infoPath, 'r+');
      try {
        fs.writeSync(infoWfd, recBytes, 0, 12, recordOffset);
        fs.fsyncSync(infoWfd);
      } finally {
        fs.closeSync(infoWfd);
      }

      this._loadAnimePack(set);
      this._rebuildGlobalAnimeIndex();

      const tx = {
        id: `tx_${Date.now()}_${++this._txSeq}`,
        timestamp: new Date().toISOString(),
        type: isAppend ? 'anime-append' : 'anime-replace',
        description: `${isAppend ? '新增' : '更新'}動畫 Pack #${pIdx} Anime ${targetAnimeId} (${resolvedBlocks.length} blocks, ${encodedData.length} bytes)`,
        packIdx: pIdx,
        infoRelPath: pack.info,
        dataRelPath: pack.data,
        oldInfoSize,
        oldDataSize,
        recordOffset,
        oldRecordHex,
        isAppend,
        linkedSpriteCount: spriteTxIds.length,
      };
      this.journal.push(tx);
      this._saveJournal();

      return { animeId: targetAnimeId, packIdx: pIdx, blocks: resolvedBlocks, transactionId: tx.id, spriteTxIds };
    });
  }

  getJournal() {
    return [...this.journal].reverse();
  }

  undoLast() {
    return this._withWriteLock(() => this._undoSingle());
  }

  _undoSingle() {
    if (this.journal.length === 0) {
      throw new Error('沒有可復原的異動紀錄');
    }
    const entry = this.journal.pop();
    const isAnime = entry.type.startsWith('anime-');
    const linkedSprites = entry.linkedSpriteCount || 0;

    // 1. Close read fd on data file before truncating on Windows
    if (entry.dataRelPath && entry.oldDataSize != null) {
      if (isAnime) {
        const p = this.animePacks.get(entry.packIdx);
        if (p && p.fd != null) {
          try { fs.closeSync(p.fd); } catch {}
          p.fd = null;
        }
      } else {
        const p = this.graphicPacks[entry.packIdx];
        if (p && p.gfxFd != null) {
          try { fs.closeSync(p.gfxFd); } catch {}
          p.gfxFd = null;
        }
      }
      const dataPath = path.join(this.binDir, entry.dataRelPath);
      fs.truncateSync(dataPath, entry.oldDataSize);
    }

    // 2. Restore *Info*.bin
    const infoPath = path.join(this.binDir, entry.infoRelPath);
    if (entry.isAppend) {
      fs.truncateSync(infoPath, entry.oldInfoSize);
    } else if (entry.oldRecordHex || (Array.isArray(entry.extraRestores) && entry.extraRestores.length > 0)) {
      const wfd = fs.openSync(infoPath, 'r+');
      try {
        if (entry.oldRecordHex) {
          const oldRec = Buffer.from(entry.oldRecordHex, 'hex');
          fs.writeSync(wfd, oldRec, 0, oldRec.length, entry.recordOffset);
        }
        if (Array.isArray(entry.extraRestores)) {
          for (const ex of entry.extraRestores) {
            const buf = Buffer.from(ex.oldRecordHex, 'hex');
            fs.writeSync(wfd, buf, 0, buf.length, ex.recordOffset);
          }
        }
        fs.fsyncSync(wfd);
      } finally {
        fs.closeSync(wfd);
      }
    }

    // 3. Reload affected pack index
    if (isAnime) {
      const set = ANIME_SETS.find((s) => s.packIdx === entry.packIdx);
      if (set) this._loadAnimePack(set);
      this._rebuildGlobalAnimeIndex();
    } else {
      this._loadGraphicPack(entry.packIdx);
      this._rebuildTileIndexes();
    }

    this._saveJournal();

    // If this anime import had linked appended sprites just before it, roll them back too
    if (isAnime && linkedSprites > 0) {
      for (let i = 0; i < linkedSprites && this.journal.length > 0; i++) {
        this._undoSingle();
      }
    }

    return entry;
  }
}
