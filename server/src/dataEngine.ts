import fs from 'node:fs';
import path from 'node:path';
import iconv from 'iconv-lite';
import { loadConfig, type EncodingMode, type LineEndingMode } from './config.js';
import { DEPENDENCY_RULES, TABLE_LIST, TABLE_MAP, type TableMeta } from './schema.js';

export interface ParsedLine {
  lineIndex: number;
  kind: 'data' | 'comment' | 'blank';
  raw: string;
  cols: string[];
  id: string;
  name: string;
}

export interface TableCache {
  key: string;
  filePath: string;
  exists: boolean;
  detectedEncoding: 'big5' | 'gb18030' | 'utf8';
  mtimeMs: number;
  dirty: boolean;
  lines: ParsedLine[];
  dataRowIndices: number[]; // indices into `lines` where kind === 'data'
  idToName: Map<string, string>;
  idToLineIndices: Map<string, number[]>;
}

const cache = new Map<string, TableCache>();

/**
 * Heuristic encoding detection optimized for CGMSV Big5 / GBK / UTF-8 files
 */
export function detectBufferEncoding(buf: Buffer): 'utf8' | 'big5' | 'gb18030' {
  // UTF-8 BOM
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return 'utf8';
  }
  // Check strict UTF-8 validity (if contains multi-byte valid UTF-8 sequences, it's UTF-8)
  let hasNonAscii = false;
  let validUtf8 = true;
  let i = 0;
  const sampleLen = Math.min(buf.length, 65536);
  while (i < sampleLen) {
    const b = buf[i];
    if (b < 0x80) {
      i++;
      continue;
    }
    hasNonAscii = true;
    if ((b & 0xe0) === 0xc0 && i + 1 < sampleLen && (buf[i + 1] & 0xc0) === 0x80 && b >= 0xc2) {
      i += 2;
    } else if ((b & 0xf0) === 0xe0 && i + 2 < sampleLen && (buf[i + 1] & 0xc0) === 0x80 && (buf[i + 2] & 0xc0) === 0x80) {
      i += 3;
    } else if ((b & 0xf8) === 0xf0 && i + 3 < sampleLen && (buf[i + 1] & 0xc0) === 0x80 && (buf[i + 2] & 0xc0) === 0x80 && (buf[i + 3] & 0xc0) === 0x80) {
      i += 4;
    } else {
      validUtf8 = false;
      break;
    }
  }
  if (!hasNonAscii || validUtf8) {
    return 'utf8';
  }
  // Distinguish Big5 vs GB18030 using high-frequency Traditional vs Simplified character scoring
  const slice = buf.subarray(0, Math.min(buf.length, 65536));
  const big5Text = iconv.decode(slice, 'big5');
  const gbkText = iconv.decode(slice, 'gb18030');
  const commonTrad = /[的是一在了不人有我他這為之大來以個中上們到說國和地也子時道出而要於就下得可你年生自會那後能對著事其裡所去行過家十用發天如然作方成者多日都三小軍二無同麼經法當起與好看學進種將還分此心前面又定見只主沒公從劍斧槍弓杖魔物技能裝備道具等級名稱編號地圖傳送稱號開放採掘武器防具飾品寶石藥水料理封印圖鑑任務迷宮遇敵]/g;
  const commonSimp = /[这为来个们说国时于会后对里发无么经当与学进种将还没从剑枪装备等级名称编号地图传送称号开放采掘饰品宝石药水图鉴任务迷宫遇敌]/g;
  const countMatches = (text: string, re: RegExp) => (text.match(re) || []).length;
  const big5Score = countMatches(big5Text, commonTrad) * 6 - (big5Text.match(/\uFFFD/g) || []).length * 2;
  const gbkScore = countMatches(gbkText, commonSimp) * 8 - (gbkText.match(/\uFFFD/g) || []).length * 2;
  // Default tie-breaker favors Big5 for classic CGMSV datasets when Big5 score >= GBK score
  return big5Score >= gbkScore ? 'big5' : 'gb18030';
}

export function decodeFileBuffer(buf: Buffer, mode: EncodingMode): { text: string; encoding: 'utf8' | 'big5' | 'gb18030' } {
  const enc = mode === 'auto' ? detectBufferEncoding(buf) : mode;
  let text = enc === 'utf8' ? buf.toString('utf-8') : iconv.decode(buf, enc);
  if (text.startsWith('\uFEFF')) text = text.slice(1);
  return { text, encoding: enc };
}

export function encodeFileText(text: string, enc: 'utf8' | 'big5' | 'gb18030'): Buffer {
  return enc === 'utf8' ? Buffer.from(text, 'utf-8') : iconv.encode(text, enc);
}

export function getLineEndingStr(mode: LineEndingMode): string {
  if (mode === 'lf') return '\n';
  if (mode === 'cr') return '\r';
  return '\r\n';
}

function parseLine(raw: string, lineIndex: number, meta: TableMeta): ParsedLine {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { lineIndex, kind: 'blank', raw, cols: [], id: '', name: '' };
  }
  if (trimmed.startsWith('#') || trimmed.startsWith('//')) {
    return { lineIndex, kind: 'comment', raw, cols: [], id: '', name: '' };
  }
  const cols = meta.key === 'TitleConfig' ? [raw] : raw.split('\t');
  const id = meta.idCol >= 0 ? (cols[meta.idCol] ?? '').trim() : String(lineIndex + 1);
  let name = (cols[meta.nameCol] ?? '').trim();
  if (!name && meta.fallbackNameCol !== undefined) {
    name = (cols[meta.fallbackNameCol] ?? '').trim();
  }
  return { lineIndex, kind: 'data', raw, cols, id, name };
}

function rebuildIndices(tc: TableCache) {
  tc.dataRowIndices = [];
  tc.idToName.clear();
  tc.idToLineIndices.clear();
  for (let i = 0; i < tc.lines.length; i++) {
    const ln = tc.lines[i];
    ln.lineIndex = i;
    if (ln.kind === 'data') {
      tc.dataRowIndices.push(i);
      if (ln.id) {
        if (!tc.idToName.has(ln.id)) {
          tc.idToName.set(ln.id, ln.name || ln.id);
        }
        const arr = tc.idToLineIndices.get(ln.id) || [];
        arr.push(i);
        tc.idToLineIndices.set(ln.id, arr);
      }
    }
  }
}

export function resolveTablePath(meta: TableMeta): string {
  const cfg = loadConfig();
  return path.join(cfg.dataDir, meta.filename);
}

export function loadTable(tableKey: string, forceReload = false): TableCache {
  const meta = TABLE_MAP[tableKey];
  if (!meta) throw new Error(`Unknown table: ${tableKey}`);

  const filePath = resolveTablePath(meta);
  const existing = cache.get(tableKey);
  if (existing && !forceReload && existing.filePath === filePath) {
    return existing;
  }

  const cfg = loadConfig();
  if (!fs.existsSync(filePath)) {
    const empty: TableCache = {
      key: tableKey,
      filePath,
      exists: false,
      detectedEncoding: cfg.encoding === 'auto' ? 'utf8' : cfg.encoding,
      mtimeMs: 0,
      dirty: false,
      lines: [],
      dataRowIndices: [],
      idToName: new Map(),
      idToLineIndices: new Map(),
    };
    cache.set(tableKey, empty);
    return empty;
  }

  const stat = fs.statSync(filePath);
  const buf = fs.readFileSync(filePath);
  const { text, encoding } = decodeFileBuffer(buf, cfg.encoding);
  const rawLines = text.split(/\r\n|\n|\r/);
  // Remove trailing single empty element from final newline
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }
  const lines = rawLines.map((raw, idx) => parseLine(raw, idx, meta));

  const tc: TableCache = {
    key: tableKey,
    filePath,
    exists: true,
    detectedEncoding: encoding,
    mtimeMs: stat.mtimeMs,
    dirty: false,
    lines,
    dataRowIndices: [],
    idToName: new Map(),
    idToLineIndices: new Map(),
  };
  rebuildIndices(tc);
  cache.set(tableKey, tc);
  return tc;
}

export function clearAllCache() {
  cache.clear();
}

export function loadAllTables(forceReload = false) {
  return TABLE_LIST.map((meta) => {
    const tc = loadTable(meta.key, forceReload);
    return {
      key: meta.key,
      filename: meta.filename,
      exists: tc.exists,
      rowCount: tc.dataRowIndices.length,
      totalLines: tc.lines.length,
      encoding: tc.detectedEncoding,
      dirty: tc.dirty,
    };
  });
}

export function getTableStatusList() {
  return TABLE_LIST.map((meta) => {
    const tc = cache.get(meta.key);
    return {
      key: meta.key,
      filename: meta.filename,
      title: meta.title,
      group: meta.group,
      loaded: Boolean(tc),
      exists: tc ? tc.exists : fs.existsSync(resolveTablePath(meta)),
      rowCount: tc ? tc.dataRowIndices.length : 0,
      encoding: tc ? tc.detectedEncoding : 'auto',
      dirty: tc ? tc.dirty : false,
    };
  });
}

export function checkExternalConflict(tableKey: string): boolean {
  const tc = cache.get(tableKey);
  if (!tc || !tc.exists) return false;
  if (!fs.existsSync(tc.filePath)) return false;
  const stat = fs.statSync(tc.filePath);
  return Math.abs(stat.mtimeMs - tc.mtimeMs) > 500;
}

export function saveTable(tableKey: string, overrideEncoding?: EncodingMode): { savedPath: string; backupPath?: string; encoding: string } {
  const tc = loadTable(tableKey);
  const cfg = loadConfig();
  const enc: 'utf8' | 'big5' | 'gb18030' =
    overrideEncoding && overrideEncoding !== 'auto'
      ? overrideEncoding
      : cfg.encoding !== 'auto'
      ? cfg.encoding
      : tc.detectedEncoding;

  let backupPath: string | undefined;
  if (cfg.autoBackup && fs.existsSync(tc.filePath)) {
    const bakDir = path.join(cfg.dataDir, '_datatools_bak');
    fs.mkdirSync(bakDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    backupPath = path.join(bakDir, `${path.basename(tc.filePath)}.${stamp}.bak`);
    fs.copyFileSync(tc.filePath, backupPath);
  }

  const eol = getLineEndingStr(cfg.lineEnding);
  const content = tc.lines.map((l) => l.raw).join(eol) + eol;
  const outBuf = encodeFileText(content, enc);
  fs.mkdirSync(path.dirname(tc.filePath), { recursive: true });
  fs.writeFileSync(tc.filePath, outBuf);

  tc.exists = true;
  tc.detectedEncoding = enc;
  tc.mtimeMs = fs.statSync(tc.filePath).mtimeMs;
  tc.dirty = false;
  return { savedPath: tc.filePath, backupPath, encoding: enc };
}

export function lookupName(tableKey: string, id: string): string | null {
  if (!id || id === '0' || id === '-1') return null;
  const tc = loadTable(tableKey);
  return tc.idToName.get(id.trim()) ?? null;
}

export function getTableLookupMap(tableKey: string): Record<string, string> {
  const tc = loadTable(tableKey);
  const obj: Record<string, string> = {};
  for (const [k, v] of tc.idToName.entries()) {
    obj[k] = v;
  }
  return obj;
}

export function queryTableRows(
  tableKey: string,
  opts: {
    search?: string;
    ids?: string[];
    offset?: number;
    limit?: number;
    includeComments?: boolean;
  }
) {
  const tc = loadTable(tableKey);
  const meta = TABLE_MAP[tableKey];
  const cfg = loadConfig();
  const q = (opts.search || '').trim().toLowerCase();
  const idFilter = opts.ids && opts.ids.length > 0 ? new Set(opts.ids.map((s) => s.trim())) : null;

  // Optional Enemy Base name replacement
  const enemyBaseTc = tableKey === 'Enemy' && cfg.useBaseNameForEnemy ? loadTable('EnemyBase') : null;

  const matched: Array<{
    lineIndex: number;
    kind: string;
    id: string;
    name: string;
    cols: string[];
  }> = [];

  const sourceIndices = opts.includeComments
    ? tc.lines.map((_, idx) => idx)
    : tc.dataRowIndices;

  for (const lineIdx of sourceIndices) {
    const ln = tc.lines[lineIdx];
    if (idFilter && !idFilter.has(ln.id)) continue;
    let displayName = ln.name;
    if (enemyBaseTc && ln.kind === 'data') {
      const bId = (ln.cols[3] || '').trim();
      const bName = enemyBaseTc.idToName.get(bId);
      if (bName) displayName = bName;
    }
    if (q) {
      const hay = `${ln.id}\t${displayName}\t${ln.raw}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    matched.push({
      lineIndex: ln.lineIndex,
      kind: ln.kind,
      id: ln.id,
      name: displayName,
      cols: ln.cols,
    });
  }

  const total = matched.length;
  const offset = Math.max(0, opts.offset ?? 0);
  const limit = Math.min(2000, Math.max(1, opts.limit ?? 200));
  return {
    table: tableKey,
    total,
    totalRows: tc.dataRowIndices.length,
    encoding: tc.detectedEncoding,
    dirty: tc.dirty,
    conflict: checkExternalConflict(tableKey),
    rows: matched.slice(offset, offset + limit),
    meta,
  };
}

export function getRowWithExplanations(tableKey: string, lineIndex: number) {
  const tc = loadTable(tableKey);
  const meta = TABLE_MAP[tableKey];
  const ln = tc.lines[lineIndex];
  if (!ln) throw new Error(`Row not found at line ${lineIndex}`);

  const explanations: Record<number, { targetTable: string; name: string | null }> = {};
  for (const col of meta.columns) {
    if (col.refTable) {
      const val = (ln.cols[col.index] ?? '').trim();
      if (val && val !== '0' && val !== '-1') {
        explanations[col.index] = {
          targetTable: col.refTable,
          name: lookupName(col.refTable, val),
        };
      }
    }
  }
  return {
    lineIndex: ln.lineIndex,
    kind: ln.kind,
    id: ln.id,
    name: ln.name,
    cols: ln.cols,
    raw: ln.raw,
    explanations,
  };
}

export function updateRow(tableKey: string, lineIndex: number, cols: string[]) {
  const tc = loadTable(tableKey);
  const meta = TABLE_MAP[tableKey];
  if (lineIndex < 0 || lineIndex >= tc.lines.length) {
    throw new Error(`Invalid lineIndex ${lineIndex}`);
  }
  const raw = meta.key === 'TitleConfig' ? (cols[0] ?? '') : cols.join('\t');
  tc.lines[lineIndex] = parseLine(raw, lineIndex, meta);
  tc.dirty = true;
  rebuildIndices(tc);
  if (loadConfig().autoSave) saveTable(tableKey);
  return tc.lines[lineIndex];
}

export function getNextAvailableId(tableKey: string): string {
  const tc = loadTable(tableKey);
  let maxId = 0;
  for (const idStr of tc.idToName.keys()) {
    const n = parseInt(idStr, 10);
    if (!Number.isNaN(n) && n > maxId) maxId = n;
  }
  return String(maxId + 1);
}

export function insertRow(
  tableKey: string,
  cols: string[],
  opts?: { position?: 'start' | 'current' | 'end'; currentLineIndex?: number; autoId?: boolean }
) {
  const tc = loadTable(tableKey);
  const meta = TABLE_MAP[tableKey];
  const cfg = loadConfig();

  const colCount = Math.max(meta.columns.length, cols.length);
  const padded = Array.from({ length: colCount }, (_, i) => cols[i] ?? '');
  const useAutoId = opts?.autoId ?? cfg.autoIdOnInsert;
  if (useAutoId && meta.idCol >= 0) {
    padded[meta.idCol] = getNextAvailableId(tableKey);
  }

  const raw = meta.key === 'TitleConfig' ? (padded[0] ?? '') : padded.join('\t');
  const parsed = parseLine(raw, 0, meta);

  const pos = opts?.position ?? cfg.insertPosition;
  let insertAt = tc.lines.length;
  if (pos === 'start') {
    insertAt = 0;
  } else if (pos === 'current' && opts?.currentLineIndex !== undefined && opts.currentLineIndex >= 0) {
    insertAt = Math.min(tc.lines.length, opts.currentLineIndex + 1);
  }
  tc.lines.splice(insertAt, 0, parsed);
  tc.dirty = true;
  rebuildIndices(tc);
  if (cfg.autoSave) saveTable(tableKey);
  return tc.lines[insertAt];
}

export function deleteRows(tableKey: string, lineIndices: number[], forcePhysical = false) {
  const tc = loadTable(tableKey);
  const cfg = loadConfig();
  const useComment = !forcePhysical && cfg.commentDelete;
  const sorted = [...new Set(lineIndices)].sort((a, b) => b - a);
  for (const idx of sorted) {
    if (idx < 0 || idx >= tc.lines.length) continue;
    if (useComment) {
      const raw = `#${tc.lines[idx].raw}`;
      tc.lines[idx] = { lineIndex: idx, kind: 'comment', raw, cols: [], id: '', name: '' };
    } else {
      tc.lines.splice(idx, 1);
    }
  }
  tc.dirty = true;
  rebuildIndices(tc);
  if (cfg.autoSave) saveTable(tableKey);
  return { deleted: sorted.length, commentMode: useComment };
}

export function moveRow(tableKey: string, lineIndex: number, direction: 'up' | 'down') {
  const tc = loadTable(tableKey);
  const posInData = tc.dataRowIndices.indexOf(lineIndex);
  if (posInData === -1) return { newLineIndex: lineIndex };
  const swapPos = direction === 'up' ? posInData - 1 : posInData + 1;
  if (swapPos < 0 || swapPos >= tc.dataRowIndices.length) return { newLineIndex: lineIndex };
  const targetLineIdx = tc.dataRowIndices[swapPos];
  const tmp = tc.lines[lineIndex];
  tc.lines[lineIndex] = tc.lines[targetLineIdx];
  tc.lines[targetLineIdx] = tmp;
  tc.dirty = true;
  rebuildIndices(tc);
  if (loadConfig().autoSave) saveTable(tableKey);
  return { newLineIndex: targetLineIdx };
}

/**
 * Advanced Cross-Field Query Engine (Form[4])
 */
export interface QueryCondition {
  enabled: boolean;
  colIndex: number;
  operator: 'eq' | 'neq' | 'contains' | 'not_contains' | 'starts_with' | 'gt' | 'lt' | 'gte' | 'lte' | 'empty' | 'not_empty';
  value: string;
}

export function runAdvancedQuery(
  tableKey: string,
  logic: 'and' | 'or',
  conditions: QueryCondition[]
) {
  const tc = loadTable(tableKey);
  const active = conditions.filter((c) => c.enabled);
  if (active.length === 0) throw new Error('查詢條件不足');

  const matchCond = (cols: string[], c: QueryCondition): boolean => {
    const cell = (cols[c.colIndex] ?? '').trim();
    const val = (c.value ?? '').trim();
    switch (c.operator) {
      case 'eq': return cell === val;
      case 'neq': return cell !== val;
      case 'contains': return cell.toLowerCase().includes(val.toLowerCase());
      case 'not_contains': return !cell.toLowerCase().includes(val.toLowerCase());
      case 'starts_with': return cell.toLowerCase().startsWith(val.toLowerCase());
      case 'empty': return cell === '';
      case 'not_empty': return cell !== '';
      case 'gt': return parseFloat(cell) > parseFloat(val);
      case 'lt': return parseFloat(cell) < parseFloat(val);
      case 'gte': return parseFloat(cell) >= parseFloat(val);
      case 'lte': return parseFloat(cell) <= parseFloat(val);
      default: return false;
    }
  };

  const results: Array<{ lineIndex: number; id: string; name: string; cols: string[] }> = [];
  for (const idx of tc.dataRowIndices) {
    const ln = tc.lines[idx];
    const ok =
      logic === 'and'
        ? active.every((c) => matchCond(ln.cols, c))
        : active.some((c) => matchCond(ln.cols, c));
    if (ok) {
      results.push({ lineIndex: ln.lineIndex, id: ln.id, name: ln.name, cols: ln.cols });
    }
  }
  return { table: tableKey, total: results.length, results };
}

export function batchModifyRows(
  tableKey: string,
  lineIndices: number[],
  colIndex: number,
  mode: 'set' | 'inc' | 'dec' | 'replace',
  value: string,
  stepOrReplaceWith = ''
) {
  const tc = loadTable(tableKey);
  const meta = TABLE_MAP[tableKey];
  let modified = 0;
  let counter = parseFloat(value);
  const step = parseFloat(stepOrReplaceWith || '1');

  for (const lineIndex of lineIndices) {
    const ln = tc.lines[lineIndex];
    if (!ln || ln.kind !== 'data') continue;
    const cols = [...ln.cols];
    while (cols.length <= colIndex) cols.push('');

    if (mode === 'set') {
      cols[colIndex] = value;
    } else if (mode === 'inc') {
      cols[colIndex] = String(Math.round(counter));
      counter += Number.isNaN(step) ? 1 : step;
    } else if (mode === 'dec') {
      cols[colIndex] = String(Math.round(counter));
      counter -= Number.isNaN(step) ? 1 : step;
    } else if (mode === 'replace') {
      cols[colIndex] = cols[colIndex].split(value).join(stepOrReplaceWith);
    }

    const raw = meta.key === 'TitleConfig' ? (cols[0] ?? '') : cols.join('\t');
    tc.lines[lineIndex] = parseLine(raw, lineIndex, meta);
    modified++;
  }

  tc.dirty = true;
  rebuildIndices(tc);
  if (loadConfig().autoSave) saveTable(tableKey);
  return { modified };
}

/**
 * Duplicate ID Check & Cascade Renumbering (Form[38])
 */
export function checkDuplicateIds(tableKey: string, candidateIds?: string[]) {
  const tc = loadTable(tableKey);
  if (candidateIds && candidateIds.length > 0) {
    const existing = candidateIds.filter((id) => tc.idToLineIndices.has(id.trim()));
    return { duplicates: existing };
  }
  const duplicates: Array<{ id: string; count: number; lineIndices: number[] }> = [];
  for (const [id, idxs] of tc.idToLineIndices.entries()) {
    if (idxs.length > 1) {
      duplicates.push({ id, count: idxs.length, lineIndices: idxs });
    }
  }
  return { duplicates };
}

export function renumberRows(
  tableKey: string,
  lineIndices: number[],
  startId: number,
  decrement: boolean,
  cascadeReferences: boolean
) {
  const tc = loadTable(tableKey);
  const meta = TABLE_MAP[tableKey];
  if (meta.idCol < 0) throw new Error(`${tableKey} 不支援編號重編`);
  if (startId < 1) throw new Error('起始編號不能小於 1');

  const idMapping = new Map<string, string>();
  let cur = startId;

  for (const lineIdx of lineIndices) {
    const ln = tc.lines[lineIdx];
    if (!ln || ln.kind !== 'data') continue;
    if (cur < 1) throw new Error('遞減編號不能小於 1');
    const oldId = ln.id;
    const newId = String(cur);
    const cols = [...ln.cols];
    while (cols.length <= meta.idCol) cols.push('');
    cols[meta.idCol] = newId;
    tc.lines[lineIdx] = parseLine(cols.join('\t'), lineIdx, meta);
    if (oldId && oldId !== newId) {
      idMapping.set(oldId, newId);
    }
    cur += decrement ? -1 : 1;
  }

  tc.dirty = true;
  rebuildIndices(tc);

  const cascadedTables: Array<{ table: string; updatedCells: number }> = [];
  if (cascadeReferences && idMapping.size > 0) {
    const incomingRules = DEPENDENCY_RULES.filter((r) => r.targetTable === tableKey);
    const bySource = new Map<string, number[]>();
    for (const r of incomingRules) {
      const arr = bySource.get(r.sourceTable) || [];
      arr.push(...r.sourceCols);
      bySource.set(r.sourceTable, arr);
    }
    for (const [srcTable, colsToCheck] of bySource.entries()) {
      const stc = loadTable(srcTable);
      const smeta = TABLE_MAP[srcTable];
      let updatedCells = 0;
      for (const idx of stc.dataRowIndices) {
        const sln = stc.lines[idx];
        let rowChanged = false;
        const scols = [...sln.cols];
        for (const cIdx of colsToCheck) {
          const val = (scols[cIdx] ?? '').trim();
          const mapped = idMapping.get(val);
          if (mapped !== undefined) {
            scols[cIdx] = mapped;
            updatedCells++;
            rowChanged = true;
          }
        }
        if (rowChanged) {
          stc.lines[idx] = parseLine(scols.join('\t'), idx, smeta);
        }
      }
      if (updatedCells > 0) {
        stc.dirty = true;
        rebuildIndices(stc);
        cascadedTables.push({ table: srcTable, updatedCells });
      }
    }
  }

  return {
    renamedCount: idMapping.size,
    cascadedTables,
  };
}

/**
 * Dependency Graph Traversal & Data Export (Form[35])
 */
export interface DependencyNode {
  table: string;
  id: string;
  name: string;
  lineIndex: number;
  relation: string;
}

export function getRowDependencies(tableKey: string, ids: string[]) {
  const idSet = new Set(ids.map((s) => s.trim()).filter(Boolean));
  const tc = loadTable(tableKey);

  // Forward dependencies (what these rows reference)
  const forward: DependencyNode[] = [];
  const forwardSeen = new Set<string>();
  const outRules = DEPENDENCY_RULES.filter((r) => r.sourceTable === tableKey);

  for (const id of idSet) {
    const lineIdxs = tc.idToLineIndices.get(id) || [];
    for (const lIdx of lineIdxs) {
      const ln = tc.lines[lIdx];
      for (const rule of outRules) {
        const targetTc = loadTable(rule.targetTable);
        for (const cIdx of rule.sourceCols) {
          const refId = (ln.cols[cIdx] ?? '').trim();
          if (!refId || refId === '0' || refId === '-1') continue;
          const k = `${rule.targetTable}:${refId}`;
          if (forwardSeen.has(k)) continue;
          forwardSeen.add(k);
          const targetLines = targetTc.idToLineIndices.get(refId) || [];
          forward.push({
            table: rule.targetTable,
            id: refId,
            name: targetTc.idToName.get(refId) || '(未找到)',
            lineIndex: targetLines[0] ?? -1,
            relation: rule.note,
          });
        }
      }
    }
  }

  // Reverse dependencies (what references these rows)
  const reverse: DependencyNode[] = [];
  const reverseSeen = new Set<string>();
  const inRules = DEPENDENCY_RULES.filter((r) => r.targetTable === tableKey);

  for (const rule of inRules) {
    const srcTc = loadTable(rule.sourceTable);
    for (const lIdx of srcTc.dataRowIndices) {
      const ln = srcTc.lines[lIdx];
      for (const cIdx of rule.sourceCols) {
        const val = (ln.cols[cIdx] ?? '').trim();
        if (idSet.has(val)) {
          const k = `${rule.sourceTable}:${ln.lineIndex}`;
          if (!reverseSeen.has(k)) {
            reverseSeen.add(k);
            reverse.push({
              table: rule.sourceTable,
              id: ln.id,
              name: ln.name || ln.id,
              lineIndex: ln.lineIndex,
              relation: `${rule.sourceTable}.${rule.note}`,
            });
          }
          break;
        }
      }
    }
  }

  return { forward, reverse };
}

export function exportDependencyBundle(
  items: Array<{ table: string; id: string }>,
  includeRecursiveForward: boolean,
  mode: 'single' | 'multi'
) {
  const collected = new Map<string, Set<string>>();
  const queue = [...items];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const key = `${cur.table}:${cur.id}`;
    if (visited.has(key)) continue;
    visited.add(key);

    const set = collected.get(cur.table) || new Set<string>();
    set.add(cur.id);
    collected.set(cur.table, set);

    if (includeRecursiveForward) {
      const { forward } = getRowDependencies(cur.table, [cur.id]);
      for (const f of forward) {
        if (f.lineIndex >= 0) {
          queue.push({ table: f.table, id: f.id });
        }
      }
    }
  }

  const files: Record<string, string> = {};
  const mergedSections: string[] = [];

  for (const [tKey, idSet] of collected.entries()) {
    const tc = loadTable(tKey);
    const meta = TABLE_MAP[tKey];
    const rows: string[] = [];
    for (const id of idSet) {
      const lineIdxs = tc.idToLineIndices.get(id) || [];
      for (const lIdx of lineIdxs) {
        rows.push(tc.lines[lIdx].raw);
      }
    }
    if (rows.length > 0) {
      files[meta.filename] = rows.join('\r\n') + '\r\n';
      mergedSections.push(`# ===== ${meta.filename} (${rows.length}) =====\r\n` + rows.join('\r\n'));
    }
  }

  return {
    mode,
    fileCount: Object.keys(files).length,
    totalRecords: visited.size,
    files,
    singleContent: mergedSections.join('\r\n\r\n') + '\r\n',
  };
}
