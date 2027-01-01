import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  parseLs2MapHeader,
  parseLs2Map,
  encodeLs2Map,
  parseCutDat,
  parseClientMapDat,
  jsonToMap,
  mapCellToTileId,
  u16ArrayToBase64,
  base64ToU16Array,
  WARP_TILE_FLAGS,
} from './ls2map-codec.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BIN_DIR = path.resolve(__dirname, '..', '..');
const DEFAULT_MAP_DIR = 'D:\\cgweb backup\\Server\\gmsv\\data\\map';
const DEFAULT_MAP_BACKUP_DIR = path.resolve(__dirname, '..', 'backups', 'maps');

const RESERVED_WIN_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

function normalizeLayerInput(b64, arr, expectedLen, label) {
  if (typeof b64 === 'string' && b64.length > 0) {
    const u16 = base64ToU16Array(b64);
    if (!u16 || u16.length !== expectedLen) {
      throw new Error(`${label} base64 長度不符 (${u16 ? u16.length : 0} !== ${expectedLen})`);
    }
    return u16;
  }
  if (Array.isArray(arr) || ArrayBuffer.isView(arr)) {
    if (arr.length !== expectedLen) {
      throw new Error(`${label} 陣列長度不符 (${arr.length} !== ${expectedLen})`);
    }
    const u16 = new Uint16Array(expectedLen);
    for (let i = 0; i < expectedLen; i++) u16[i] = Number(arr[i] || 0) & 0xffff;
    return u16;
  }
  throw new Error(`缺少 ${label} 圖層資料`);
}

export class MapStore {
  constructor({
    mapDir = process.env.CG_MAP_DIR || DEFAULT_MAP_DIR,
    binDir = process.env.CG_BIN_DIR || DEFAULT_BIN_DIR,
    backupDir = DEFAULT_MAP_BACKUP_DIR,
  } = {}) {
    this.mapDir = path.resolve(mapDir);
    this.binDir = path.resolve(binDir);
    this.cutdatDir = path.join(this.binDir, 'Puk2', 'cutdat');
    this.backupDir = path.resolve(backupDir);
    this.originalsDir = path.join(this.backupDir, 'originals');
    this.journalFilesDir = path.join(this.backupDir, 'journal');
    this.journalPath = path.join(this.backupDir, 'journal.json');

    this.entries = new Map(); // filename -> summary
    this.cutdatFiles = new Map(); // lowerFilename -> absPath
    this.journal = [];
    this._writeQueue = Promise.resolve();
    this._txSeq = 0;
  }

  init() {
    this.entries.clear();
    this.cutdatFiles.clear();

    if (fs.existsSync(this.cutdatDir)) {
      for (const e of fs.readdirSync(this.cutdatDir, { withFileTypes: true })) {
        if (e.isFile()) {
          this.cutdatFiles.set(e.name.toLowerCase(), path.join(this.cutdatDir, e.name));
        }
      }
    }

    this._loadJournal();

    if (fs.existsSync(this.mapDir)) {
      const hdrBuf = Buffer.allocUnsafe(60);
      for (const e of fs.readdirSync(this.mapDir, { withFileTypes: true })) {
        if (!e.isFile()) continue;
        const absPath = path.join(this.mapDir, e.name);
        const summary = this._scanFileSummary(e.name, absPath, hdrBuf);
        this.entries.set(e.name, summary);
      }
    }

    return this.getSummary();
  }

  _scanFileSummary(filename, absPath, reusableBuf = null) {
    const st = fs.statSync(absPath);
    const readLen = Math.min(60, st.size);
    const buf = reusableBuf && reusableBuf.length >= readLen ? reusableBuf.subarray(0, readLen) : Buffer.allocUnsafe(readLen);
    if (readLen > 0) {
      const fd = fs.openSync(absPath, 'r');
      try {
        fs.readSync(fd, buf, 0, readLen, 0);
      } finally {
        fs.closeSync(fd);
      }
    }
    const hdr = parseLs2MapHeader(new Uint8Array(buf.buffer, buf.byteOffset, readLen), st.size, { encoding: 'auto' });
    const idStr = hdr.mapId != null ? String(hdr.mapId) : '';
    const hasCut = hdr.kind === 'extended60' && idStr ? this.cutdatFiles.has(`${idStr}.cut`) : false;
    const hasAut = hdr.kind === 'extended60' && idStr ? this.cutdatFiles.has(`${idStr}.aut`) : false;

    return {
      filename,
      size: st.size,
      mtimeMs: st.mtimeMs,
      ok: hdr.ok,
      kind: hdr.kind,
      mapId: hdr.mapId ?? null,
      name: hdr.name ?? '',
      displayName: hdr.displayName ?? '',
      paletteHint: hdr.paletteHint ?? null,
      encoding: hdr.encodingUsed ?? 'big5',
      w: hdr.w ?? 0,
      h: hdr.h ?? 0,
      bgGid: hdr.bgGid ?? 0,
      param56: hdr.param56 ?? 0,
      hasCut,
      hasAut,
      error: hdr.error ?? null,
    };
  }

  getSummary() {
    const counts = {
      total: this.entries.size,
      classic44: 0,
      extended60: 0,
      hasCut: 0,
      corrupted: 0,
      aux: 0,
    };
    for (const item of this.entries.values()) {
      if (item.kind === 'classic44') counts.classic44++;
      else if (item.kind === 'extended60') counts.extended60++;
      else if (item.kind === 'corrupted') counts.corrupted++;
      else counts.aux++;
      if (item.hasCut) counts.hasCut++;
    }
    return {
      mapDir: this.mapDir,
      exists: fs.existsSync(this.mapDir),
      cutdatDir: this.cutdatDir,
      cutdatCount: this.cutdatFiles.size,
      journalCount: this.journal.length,
      counts,
    };
  }

  _validateFilename(filename) {
    if (typeof filename !== 'string' || filename.length === 0 || filename.length > 128) {
      throw new Error('無效的檔案名稱');
    }
    if (
      filename.includes('/') ||
      filename.includes('\\') ||
      filename.includes('..') ||
      filename.includes(':') ||
      /[\x00-\x1f<>:"|?*]/.test(filename) ||
      filename.endsWith('.') ||
      filename.endsWith(' ')
    ) {
      throw new Error(`檔案名稱包含不允許的字元: ${filename}`);
    }
    if (RESERVED_WIN_NAMES.test(filename)) {
      throw new Error(`檔案名稱為系統保留字: ${filename}`);
    }
    return filename;
  }

  _resolveMapPath(filename) {
    const safe = this._validateFilename(filename);
    const abs = path.resolve(this.mapDir, safe);
    if (!abs.startsWith(this.mapDir + path.sep) && abs !== this.mapDir) {
      throw new Error('無效的路徑');
    }
    return abs;
  }

  listMaps({ page = 1, pageSize = 80, query = '', kind = 'ls2map', sort = 'id' } = {}) {
    const q = String(query || '').trim();
    const rangeMatch = q.match(/^(\d+)\s*-\s*(\d+)$/);
    const qLow = q.toLowerCase();

    const filtered = [];
    for (const item of this.entries.values()) {
      if (kind === 'ls2map') {
        if (item.kind !== 'classic44' && item.kind !== 'extended60') continue;
      } else if (kind === 'classic44') {
        if (item.kind !== 'classic44') continue;
      } else if (kind === 'extended60') {
        if (item.kind !== 'extended60') continue;
      } else if (kind === 'hasCut') {
        if (!item.hasCut) continue;
      } else if (kind === 'corrupted') {
        if (item.kind !== 'corrupted') continue;
      } else if (kind === 'aux') {
        if (item.kind !== 'aux') continue;
      }

      if (q) {
        if (rangeMatch) {
          const lo = Number(rangeMatch[1]);
          const hi = Number(rangeMatch[2]);
          if (item.mapId == null || item.mapId < lo || item.mapId > hi) continue;
        } else {
          const hit =
            item.filename.toLowerCase().includes(qLow) ||
            (item.name && item.name.toLowerCase().includes(qLow)) ||
            (item.displayName && item.displayName.toLowerCase().includes(qLow)) ||
            (item.mapId != null && String(item.mapId).includes(qLow));
          if (!hit) continue;
        }
      }
      filtered.push(item);
    }

    if (sort === 'name') {
      filtered.sort((a, b) => a.filename.localeCompare(b.filename));
    } else if (sort === 'size') {
      filtered.sort((a, b) => b.size - a.size || a.filename.localeCompare(b.filename));
    } else if (sort === 'area') {
      filtered.sort((a, b) => (b.w * b.h) - (a.w * a.h) || a.filename.localeCompare(b.filename));
    } else {
      filtered.sort((a, b) => {
        const ai = a.mapId != null ? a.mapId : Number.MAX_SAFE_INTEGER;
        const bi = b.mapId != null ? b.mapId : Number.MAX_SAFE_INTEGER;
        return ai - bi || a.filename.localeCompare(b.filename);
      });
    }

    const pSize = Math.max(1, Math.min(500, Number(pageSize) || 80));
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pSize));
    const curPage = Math.max(1, Math.min(totalPages, Number(page) || 1));
    const start = (curPage - 1) * pSize;
    return {
      total,
      page: curPage,
      pageSize: pSize,
      totalPages,
      items: filtered.slice(start, start + pSize),
    };
  }

  readMapRaw(filename) {
    const absPath = this._resolveMapPath(filename);
    if (!fs.existsSync(absPath)) return null;
    return fs.readFileSync(absPath);
  }

  getCutdatRaw(name) {
    const key = path.basename(String(name || '')).toLowerCase();
    const abs = this.cutdatFiles.get(key);
    if (!abs || !fs.existsSync(abs)) return null;
    return fs.readFileSync(abs);
  }

  readMap(filename, { encoding = 'auto' } = {}) {
    const absPath = this._resolveMapPath(filename);
    if (!fs.existsSync(absPath)) return null;
    const buf = fs.readFileSync(absPath);
    const parsed = parseLs2Map(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), { encoding });

    const cells = parsed.w * parsed.h;
    const gCounts = new Map();
    const oCounts = new Map();
    let nonZeroGround = 0;
    let nonZeroObject = 0;
    let blockedCount = 0;
    let warpCount = 0;

    for (let i = 0; i < cells; i++) {
      const gv = parsed.ground[i];
      if (gv !== 0) {
        nonZeroGround++;
        gCounts.set(gv, (gCounts.get(gv) || 0) + 1);
      }
      const ov = parsed.object[i];
      if (ov !== 0) {
        nonZeroObject++;
        oCounts.set(ov, (oCounts.get(ov) || 0) + 1);
        if (ov === 2) blockedCount++;
      }
      if (parsed.flags) {
        const fv = parsed.flags[i];
        if (fv & 0x0100) blockedCount++;
        if (WARP_TILE_FLAGS.has(fv & 0xff)) warpCount++;
      }
    }

    const isCutMode = parsed.kind === 'extended60';
    let cutInfo = null;
    let cutEntries = null;
    if (isCutMode) {
      const cutBuf = this.getCutdatRaw(`${parsed.mapId}.cut`);
      if (cutBuf) {
        const cutDat = parseCutDat(new Uint8Array(cutBuf.buffer, cutBuf.byteOffset, cutBuf.byteLength));
        if (cutDat) {
          cutEntries = cutDat.entries;
          const usedCutIndices = new Set();
          const usedAnimIds = new Set();
          for (const raw of gCounts.keys()) {
            if (raw >= 1000 && cutEntries[raw - 1000]) {
              usedCutIndices.add(raw - 1000);
            }
          }
          for (const raw of oCounts.keys()) {
            if (raw >= 1000 && cutEntries[raw - 1000]) {
              const e = cutEntries[raw - 1000];
              usedCutIndices.add(raw - 1000);
              if (e.type === 1 && e.gid > 0) usedAnimIds.add(e.gid);
            }
          }
          cutInfo = {
            cutFile: `${parsed.mapId}.cut`,
            hasAut: this.cutdatFiles.has(`${parsed.mapId}.aut`),
            groundCount: cutDat.groundCount,
            objCount: cutDat.objCount,
            animCount: cutDat.animCount,
            totalEntries: cutEntries.length,
            usedCutIndices: [...usedCutIndices].sort((a, b) => a - b),
            usedAnimIds: [...usedAnimIds].sort((a, b) => a - b),
          };
        }
      }
    }

    const mapUsageList = (countsMap) =>
      [...countsMap.entries()]
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .map(([raw, count]) => {
          if (isCutMode && cutEntries && raw >= 1000 && cutEntries[raw - 1000]) {
            const ce = cutEntries[raw - 1000];
            return {
              raw,
              count,
              cutIndex: raw - 1000,
              cutType: ce.type,
              tileId: ce.type === 0 ? ce.gid : 0,
              animeId: ce.type === 1 ? ce.gid : 0,
            };
          }
          return {
            raw,
            count,
            tileId: isCutMode ? 0 : mapCellToTileId(raw),
          };
        });

    return {
      filename,
      size: buf.length,
      kind: parsed.kind,
      headerSize: parsed.headerSize,
      layers: parsed.layers,
      mapId: parsed.mapId,
      name: parsed.name,
      displayName: parsed.displayName,
      paletteHint: parsed.paletteHint,
      encoding: parsed.encodingUsed,
      w: parsed.w,
      h: parsed.h,
      bgGid: parsed.bgGid,
      param56: parsed.param56,
      reserved58: parsed.reserved58,
      extraLen: parsed.extraLen,
      rawHeaderHex: Buffer.from(parsed.rawHeaderBytes).toString('hex'),
      hasCut: Boolean(cutInfo),
      hasAut: this.cutdatFiles.has(`${parsed.mapId}.aut`),
      cutInfo,
      stats: {
        cells,
        nonZeroGround,
        nonZeroObject,
        blockedCount,
        warpCount,
        uniqueGround: gCounts.size,
        uniqueObject: oCounts.size,
        usedGround: mapUsageList(gCounts),
        usedObject: mapUsageList(oCounts),
      },
      groundB64: u16ArrayToBase64(parsed.ground),
      objectB64: u16ArrayToBase64(parsed.object),
      flagsB64: parsed.flags ? u16ArrayToBase64(parsed.flags) : null,
    };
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
    const tmp = `${this.journalPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.journal, null, 2), 'utf8');
    this._safeReplaceFile(tmp, this.journalPath);
  }

  _safeReplaceFile(tmpPath, targetPath) {
    try {
      fs.renameSync(tmpPath, targetPath);
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EEXIST')) {
        fs.copyFileSync(tmpPath, targetPath);
        try { fs.unlinkSync(tmpPath); } catch {}
      } else {
        throw err;
      }
    }
  }

  _atomicWrite(absPath, buf) {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const tmp = `${absPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, buf);
    this._safeReplaceFile(tmp, absPath);
  }

  _ensureOriginalBackup(filename, absPath) {
    fs.mkdirSync(this.originalsDir, { recursive: true });
    const bakPath = path.join(this.originalsDir, `${filename}.orig.bak`);
    if (!fs.existsSync(bakPath) && fs.existsSync(absPath)) {
      fs.copyFileSync(absPath, bakPath);
    }
    return bakPath;
  }

  _withWriteLock(fn) {
    const next = this._writeQueue.then(() => fn());
    this._writeQueue = next.catch(() => {});
    return next;
  }

  saveMap(filename, payload, { mode = 'update' } = {}) {
    return this._withWriteLock(() => this._saveMapSync(filename, payload, { mode }));
  }

  _saveMapSync(filename, payload, { mode = 'update' } = {}) {
    const absPath = this._resolveMapPath(filename);
    const existed = fs.existsSync(absPath);

    if (mode === 'create' && existed && !payload?.overwrite) {
      throw new Error(`檔案 ${filename} 已存在，請勾選覆寫或更換檔名`);
    }

    let outBytes;
    if (payload?.rawBuffer) {
      const rawU8 = payload.rawBuffer instanceof Uint8Array
        ? payload.rawBuffer
        : new Uint8Array(payload.rawBuffer);
      // Validate by parsing
      const parsed = parseLs2Map(rawU8, { encoding: payload.encoding || 'auto' });
      outBytes = Buffer.from(rawU8);
      if (payload.overrideMeta) {
        if (payload.mapId != null) parsed.mapId = Number(payload.mapId) >>> 0;
        if (payload.name != null && payload.name !== parsed.name) {
          parsed.name = String(payload.name);
          parsed.nameChanged = true;
        }
        if (payload.encoding) parsed.encoding = payload.encoding;
        outBytes = Buffer.from(encodeLs2Map(parsed));
      }
    } else if (payload?.json) {
      const m = jsonToMap(payload.json);
      outBytes = Buffer.from(encodeLs2Map(m));
    } else if (payload?.clientDatBuffer) {
      const datU8 = payload.clientDatBuffer instanceof Uint8Array
        ? payload.clientDatBuffer
        : new Uint8Array(payload.clientDatBuffer);
      const dat = parseClientMapDat(datU8);
      outBytes = Buffer.from(encodeLs2Map({
        kind: 'classic44',
        mapId: Number(payload.mapId ?? 0) >>> 0,
        name: String(payload.name ?? filename),
        encoding: payload.encoding || 'big5',
        w: dat.w,
        h: dat.h,
        ground: dat.ground,
        object: dat.object,
      }));
    } else {
      const w = Number(payload?.w);
      const h = Number(payload?.h);
      if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) {
        throw new Error(`無效的地圖尺寸: ${w}x${h}`);
      }
      const cells = w * h;
      const kind = payload.kind === 'extended60' ? 'extended60' : 'classic44';
      const ground = normalizeLayerInput(payload.groundB64, payload.ground, cells, 'ground');
      const object = normalizeLayerInput(payload.objectB64, payload.object, cells, 'object');
      const flags = kind === 'extended60'
        ? (payload.flagsB64 || payload.flags
          ? normalizeLayerInput(payload.flagsB64, payload.flags, cells, 'flags')
          : new Uint16Array(cells))
        : null;

      // Preserve original rawNameBytes if the map existed and name wasn't changed
      let rawNameBytes = null;
      let nameChanged = true;
      if (existed && !payload.forceEncodeName) {
        try {
          const prevBuf = fs.readFileSync(absPath);
          const prevHdr = parseLs2MapHeader(
            new Uint8Array(prevBuf.buffer, prevBuf.byteOffset, Math.min(60, prevBuf.length)),
            prevBuf.length,
            { encoding: payload.encoding || 'auto' },
          );
          if (prevHdr.ok && prevHdr.name === (payload.name ?? '')) {
            rawNameBytes = prevHdr.rawNameBytes;
            nameChanged = false;
          }
        } catch {}
      }

      const encoded = encodeLs2Map({
        kind,
        mapId: Number(payload.mapId ?? 0) >>> 0,
        name: String(payload.name ?? ''),
        encoding: payload.encoding || 'big5',
        rawNameBytes,
        nameChanged,
        w,
        h,
        bgGid: Number(payload.bgGid ?? 0) >>> 0,
        param56: Number(payload.param56 ?? 0) & 0xffff,
        reserved58: Number(payload.reserved58 ?? 0) & 0xffff,
        extraLen: 16,
        ground,
        object,
        flags,
      });
      outBytes = Buffer.from(encoded);
    }

    const txId = `map_${Date.now()}_${++this._txSeq}`;
    let backupSnapFile = null;
    if (existed) {
      this._ensureOriginalBackup(filename, absPath);
      fs.mkdirSync(this.journalFilesDir, { recursive: true });
      backupSnapFile = `${txId}.bak`;
      fs.copyFileSync(absPath, path.join(this.journalFilesDir, backupSnapFile));
    }

    this._atomicWrite(absPath, outBytes);

    const summary = this._scanFileSummary(filename, absPath);
    this.entries.set(filename, summary);

    const journalEntry = {
      id: txId,
      ts: new Date().toISOString(),
      type: existed ? (mode === 'import' ? 'map-import-overwrite' : 'map-save') : (mode === 'import' ? 'map-import-create' : 'map-create'),
      filename,
      existed,
      backupSnapFile,
      newSize: outBytes.length,
      description: existed
        ? `修改地圖 ${filename} (#${summary.mapId} ${summary.displayName || summary.name})`
        : `新增地圖 ${filename} (#${summary.mapId} ${summary.displayName || summary.name})`,
    };
    this.journal.push(journalEntry);
    this._saveJournal();

    return { transactionId: txId, summary };
  }

  deleteMap(filename) {
    return this._withWriteLock(() => {
      const absPath = this._resolveMapPath(filename);
      if (!fs.existsSync(absPath)) {
        throw new Error(`找不到地圖檔案: ${filename}`);
      }
      this._ensureOriginalBackup(filename, absPath);
      fs.mkdirSync(this.journalFilesDir, { recursive: true });
      const txId = `map_${Date.now()}_${++this._txSeq}`;
      const backupSnapFile = `${txId}.bak`;
      fs.copyFileSync(absPath, path.join(this.journalFilesDir, backupSnapFile));

      const prevSummary = this.entries.get(filename);
      fs.unlinkSync(absPath);
      this.entries.delete(filename);

      const journalEntry = {
        id: txId,
        ts: new Date().toISOString(),
        type: 'map-delete',
        filename,
        existed: true,
        backupSnapFile,
        newSize: 0,
        description: `刪除地圖 ${filename}${prevSummary?.mapId != null ? ` (#${prevSummary.mapId})` : ''}`,
      };
      this.journal.push(journalEntry);
      this._saveJournal();
      return { transactionId: txId, filename };
    });
  }

  getJournal() {
    return [...this.journal].reverse();
  }

  undoLast() {
    return this._withWriteLock(() => {
      if (this.journal.length === 0) {
        throw new Error('沒有可復原的地圖異動紀錄');
      }
      const entry = this.journal.pop();
      const absPath = this._resolveMapPath(entry.filename);

      if (entry.existed) {
        if (!entry.backupSnapFile) {
          throw new Error(`遺失復原快照: ${entry.id}`);
        }
        const snapPath = path.join(this.journalFilesDir, entry.backupSnapFile);
        if (!fs.existsSync(snapPath)) {
          throw new Error(`找不到快照檔: ${entry.backupSnapFile}`);
        }
        const buf = fs.readFileSync(snapPath);
        this._atomicWrite(absPath, buf);
        try { fs.unlinkSync(snapPath); } catch {}
        this.entries.set(entry.filename, this._scanFileSummary(entry.filename, absPath));
      } else {
        if (fs.existsSync(absPath)) {
          fs.unlinkSync(absPath);
        }
        this.entries.delete(entry.filename);
      }

      this._saveJournal();
      return entry;
    });
  }
}
