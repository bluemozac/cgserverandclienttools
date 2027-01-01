import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { decodeFileBuffer, encodeFileText, getLineEndingStr, loadTable, lookupName, } from './dataEngine.js';
import { BUILTIN_DATA } from './schema.js';
import { getStudioStatusSummary, reloadStudioStores, renderFromBinStore, } from './studioBridge.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CATEGORIES_FILE = path.resolve(__dirname, '..', 'datatools-categories.json');
let mapCache = null;
export function loadMapInfoList(forceReload = false) {
    const cfg = loadConfig();
    const mapDir = path.join(cfg.dataDir, 'map');
    if (mapCache && !forceReload && mapCache.dir === mapDir) {
        return mapCache.items;
    }
    if (!fs.existsSync(mapDir)) {
        return [];
    }
    const files = fs.readdirSync(mapDir);
    const items = [];
    for (const fn of files) {
        const full = path.join(mapDir, fn);
        try {
            const st = fs.statSync(full);
            if (!st.isFile() || st.size < 44)
                continue;
            const fd = fs.openSync(full, 'r');
            const hdr = Buffer.alloc(44);
            fs.readSync(fd, hdr, 0, 44, 0);
            fs.closeSync(fd);
            const magic = hdr.subarray(0, 6).toString('ascii');
            if (!magic.startsWith('LS2MA') && !magic.startsWith('LS&MA'))
                continue;
            const mapId = hdr.readUInt16BE(6);
            const rawName = hdr.subarray(8, 40);
            const zeroIdx = rawName.indexOf(0);
            const nameSlice = zeroIdx >= 0 ? rawName.subarray(0, zeroIdx) : rawName;
            const { text: name } = decodeFileBuffer(nameSlice, cfg.encoding);
            const width = hdr.readUInt16BE(40);
            const height = hdr.readUInt16BE(42);
            items.push({
                filename: fn,
                mapId,
                name: name.trim(),
                width,
                height,
                magic,
                size: st.size,
            });
        }
        catch {
            // skip unreadable file
        }
    }
    items.sort((a, b) => a.mapId - b.mapId);
    mapCache = { dir: mapDir, items };
    return items;
}
export function getMapRelatedRecords(mapId) {
    const idStr = String(mapId);
    const encounts = loadTable('Encount');
    const npcs = loadTable('Npc');
    const techAreas = loadTable('TechArea');
    const warps = loadWarpList();
    return {
        encounts: encounts.dataRowIndices
            .map((i) => encounts.lines[i])
            .filter((l) => (l.cols[3] ?? '').trim() === idStr)
            .map((l) => ({ lineIndex: l.lineIndex, id: l.id, x1: l.cols[4], y1: l.cols[5], x2: l.cols[6], y2: l.cols[7] })),
        npcs: npcs.dataRowIndices
            .map((i) => npcs.lines[i])
            .filter((l) => (l.cols[8] ?? '').trim() === idStr)
            .map((l) => ({ lineIndex: l.lineIndex, id: l.id, name: l.name, type: l.cols[0], x: l.cols[9], y: l.cols[10] })),
        techAreas: techAreas.dataRowIndices
            .map((i) => techAreas.lines[i])
            .filter((l) => (l.cols[6] ?? '').trim() === idStr)
            .map((l) => ({ lineIndex: l.lineIndex, id: l.id, name: l.name })),
        warps: warps.filter((w) => w.srcMapId === idStr || w.dstMapId === idStr),
    };
}
export function loadWarpList() {
    const cfg = loadConfig();
    const warpPath = path.join(cfg.dataDir, 'warp.txt');
    if (!fs.existsSync(warpPath))
        return [];
    const { text } = decodeFileBuffer(fs.readFileSync(warpPath), cfg.encoding);
    const entries = [];
    for (const raw of text.split(/\r\n|\n|\r/)) {
        const t = raw.trim();
        if (!t || t.startsWith('#'))
            continue;
        const cols = t.split('\t');
        if (cols.length < 7)
            continue;
        entries.push({
            id: cols[0].trim(),
            srcMapId: cols[1].trim(),
            srcX: cols[2].trim(),
            srcY: cols[3].trim(),
            dstMapId: cols[4].trim(),
            dstX: cols[5].trim(),
            dstY: cols[6].trim(),
            comment: cols[7] ? cols.slice(7).join('\t') : '',
        });
    }
    return entries;
}
export function saveWarpList(entries) {
    const cfg = loadConfig();
    const warpPath = path.join(cfg.dataDir, 'warp.txt');
    if (cfg.autoBackup && fs.existsSync(warpPath)) {
        const bakDir = path.join(cfg.dataDir, '_datatools_bak');
        fs.mkdirSync(bakDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        fs.copyFileSync(warpPath, path.join(bakDir, `warp.txt.${stamp}.bak`));
    }
    const eol = getLineEndingStr(cfg.lineEnding);
    const lines = entries.map((e) => {
        const base = [e.id, e.srcMapId, e.srcX, e.srcY, e.dstMapId, e.dstX, e.dstY];
        if (e.comment)
            base.push(e.comment);
        return base.join('\t');
    });
    const enc = cfg.encoding === 'auto' ? 'utf8' : cfg.encoding;
    fs.writeFileSync(warpPath, encodeFileText(lines.join(eol) + eol, enc));
    return { savedPath: warpPath, count: entries.length };
}
/* ======================== 3. GM ACCOUNTS (debugger.txt) ======================== */
export function loadGmAccounts() {
    const cfg = loadConfig();
    const p = path.join(cfg.dataDir, 'debugger.txt');
    if (!fs.existsSync(p))
        return [];
    const { text } = decodeFileBuffer(fs.readFileSync(p), cfg.encoding);
    return text.split(/\r\n|\n|\r/).map((s) => s.trim()).filter(Boolean);
}
export function saveGmAccounts(accounts) {
    const cfg = loadConfig();
    const p = path.join(cfg.dataDir, 'debugger.txt');
    const eol = getLineEndingStr(cfg.lineEnding);
    const clean = accounts.map((s) => s.trim()).filter(Boolean);
    fs.writeFileSync(p, Buffer.from(clean.join(eol) + eol, 'utf-8'));
    return { savedPath: p, count: clean.length };
}
/* ======================== 4. SERVER LOG VIEWER ======================== */
export function listLogFiles(category) {
    const cfg = loadConfig();
    if (!cfg.logDir || !fs.existsSync(cfg.logDir))
        return [];
    const results = [];
    const catLower = (category || 'all').toLowerCase();
    const walk = (dir, prefix = '') => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, ent.name);
            const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
            if (ent.isDirectory()) {
                walk(full, rel);
            }
            else if (ent.name.toLowerCase().endsWith('.log') || ent.name.toLowerCase().endsWith('.txt')) {
                if (catLower === 'all' || rel.toLowerCase().includes(catLower)) {
                    const st = fs.statSync(full);
                    results.push({ name: ent.name, relPath: rel, size: st.size, mtimeMs: st.mtimeMs });
                }
            }
        }
    };
    walk(cfg.logDir);
    results.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return results.slice(0, 500);
}
export function queryLogFiles(relPaths, keyword, limit = 500) {
    const cfg = loadConfig();
    const kw = keyword.trim().toLowerCase();
    const matches = [];
    const stats = new Map();
    for (const rel of relPaths) {
        const safeRel = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
        const full = path.join(cfg.logDir, safeRel);
        if (!fs.existsSync(full) || !full.startsWith(path.resolve(cfg.logDir)))
            continue;
        const { text } = decodeFileBuffer(fs.readFileSync(full), cfg.encoding);
        const lines = text.split(/\r\n|\n|\r/);
        for (let i = 0; i < lines.length; i++) {
            const ln = lines[i];
            if (!ln)
                continue;
            if (kw && !ln.toLowerCase().includes(kw))
                continue;
            const itemMatch = ln.match(/ITEM:(\d+)/i) || ln.match(/itemId=(\d+)/i);
            const coordMatch = ln.match(/(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
            if (matches.length < limit) {
                matches.push({
                    file: rel,
                    lineNo: i + 1,
                    text: ln,
                    itemId: itemMatch?.[1],
                    mapCoord: coordMatch ? `${coordMatch[1]} ${coordMatch[2]} ${coordMatch[3]}` : undefined,
                });
            }
            // Stat token extraction (first meaningful tag or item ID)
            const statKey = itemMatch ? `ITEM:${itemMatch[1]} (${lookupName('ItemSet', itemMatch[1]) || '?'})` : ln.split(/[\t ]+/)[1] || 'other';
            stats.set(statKey, (stats.get(statKey) || 0) + 1);
        }
    }
    const statSummary = [...stats.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 100)
        .map(([key, count]) => ({ key, count }));
    return { totalMatched: matches.length, matches, statSummary };
}
export function listNpcScripts() {
    const cfg = loadConfig();
    const npcDir = path.join(cfg.dataDir, 'npc');
    const allFiles = [];
    // Map references from Npc.txt and ItemSet.txt
    const refMap = new Map();
    const addRef = (fn, source, id, name) => {
        const key = fn.toLowerCase().replace(/^.*[\\/]/, '');
        if (!key)
            return;
        const arr = refMap.get(key) || [];
        arr.push({ source, id, name });
        refMap.set(key, arr);
    };
    const npcs = loadTable('Npc');
    for (const idx of npcs.dataRowIndices) {
        const ln = npcs.lines[idx];
        const params = (ln.cols[24] ?? '').trim();
        const m = params.match(/([\w\-]+\.txt)/i);
        if (m)
            addRef(m[1], 'Npc', ln.id, ln.name);
    }
    const items = loadTable('ItemSet');
    for (const idx of items.dataRowIndices) {
        const ln = items.lines[idx];
        for (const cIdx of [82, 83, 81]) {
            const v = (ln.cols[cIdx] ?? '').trim();
            const m = v.match(/([\w\-]+\.txt)/i);
            if (m)
                addRef(m[1], 'ItemSet', ln.id, ln.name);
        }
    }
    if (fs.existsSync(npcDir)) {
        for (const fn of fs.readdirSync(npcDir)) {
            if (!fn.toLowerCase().endsWith('.txt'))
                continue;
            const full = path.join(npcDir, fn);
            const st = fs.statSync(full);
            if (!st.isFile())
                continue;
            allFiles.push({
                filename: fn,
                size: st.size,
                mtimeMs: st.mtimeMs,
                refs: refMap.get(fn.toLowerCase()) || [],
            });
        }
    }
    allFiles.sort((a, b) => a.filename.localeCompare(b.filename));
    return allFiles;
}
export function readNpcScript(filename) {
    const cfg = loadConfig();
    const safeName = path.basename(filename);
    const full = path.join(cfg.dataDir, 'npc', safeName);
    if (!fs.existsSync(full)) {
        return { filename: safeName, exists: false, content: '', encoding: 'big5' };
    }
    const { text, encoding } = decodeFileBuffer(fs.readFileSync(full), cfg.encoding);
    return { filename: safeName, exists: true, content: text, encoding };
}
export function saveNpcScript(filename, content, encodingOverride) {
    const cfg = loadConfig();
    const safeName = path.basename(filename);
    const npcDir = path.join(cfg.dataDir, 'npc');
    fs.mkdirSync(npcDir, { recursive: true });
    const full = path.join(npcDir, safeName);
    let enc = encodingOverride || (cfg.encoding === 'auto' ? 'big5' : cfg.encoding);
    if (!encodingOverride && cfg.encoding === 'auto' && fs.existsSync(full)) {
        enc = decodeFileBuffer(fs.readFileSync(full), 'auto').encoding;
    }
    if (cfg.autoBackup && fs.existsSync(full)) {
        const bakDir = path.join(cfg.dataDir, '_datatools_bak', 'npc');
        fs.mkdirSync(bakDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        fs.copyFileSync(full, path.join(bakDir, `${safeName}.${stamp}.bak`));
    }
    const eol = getLineEndingStr(cfg.lineEnding);
    const normalized = content.replace(/\r\n|\n|\r/g, eol);
    fs.writeFileSync(full, encodeFileText(normalized, enc));
    return { savedPath: full, encoding: enc };
}
export function analyzeNpcScript(content) {
    const cfg = loadConfig();
    const jumps = [];
    const flags = new Set();
    const messages = [];
    const lines = content.split(/\r\n|\n|\r/);
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed)
            continue;
        if (cfg.skipCommentAnalysisInScript && (trimmed.startsWith('#') || trimmed.startsWith('//')))
            continue;
        // 1. Warp command: warp 0,1000,20,30
        const warpM = trimmed.match(/\bwarp\s+([\d,\s]+)/i);
        if (warpM) {
            const parts = warpM[1].split(/[,\s]+/).filter(Boolean);
            const mapId = parts.length >= 2 ? parts[1] : parts[0];
            jumps.push({
                lineNo: i + 1,
                command: 'Warp',
                targetTable: 'Map',
                targetId: mapId || '',
                resolvedName: `地圖 ${mapId} (${parts.slice(2).join(',')})`,
                rawLine: trimmed,
            });
        }
        // 2. GiveItem / KillItem / Item(...)
        const giveM = trimmed.match(/\b(GiveItem|KillItem|AddItem|DelItem)\s+([^\r\n#]+)/i);
        if (giveM) {
            const cmd = giveM[1];
            const argStr = giveM[2].trim();
            for (const token of argStr.split(',')) {
                const clean = token.trim();
                const itemM = clean.match(/^(\d+)(?:\$(\d+))?(?:%(\d+))?/);
                if (itemM) {
                    const itemId = itemM[1];
                    const nm = lookupName('ItemSet', itemId) || '(未知道具)';
                    jumps.push({
                        lineNo: i + 1,
                        command: cmd,
                        targetTable: 'ItemSet',
                        targetId: itemId,
                        resolvedName: nm + (itemM[2] ? ` x${itemM[2]}` : ''),
                        probability: itemM[3] ? `${itemM[3]}%` : undefined,
                        rawLine: trimmed,
                    });
                }
            }
        }
        // item(12345) or item 12345 >= 1
        for (const m of trimmed.matchAll(/\bitem(?:\s*\(\s*|\s+)(\d+)/gi)) {
            const itemId = m[1];
            jumps.push({
                lineNo: i + 1,
                command: 'ItemCheck',
                targetTable: 'ItemSet',
                targetId: itemId,
                resolvedName: lookupName('ItemSet', itemId) || '(未知道具)',
                rawLine: trimmed,
            });
        }
        // 3. GivePet / KillPet / PetLevel
        for (const m of trimmed.matchAll(/\b(GivePet|KillPetL?|PetLevel)\s+(\d+)/gi)) {
            const petId = m[2];
            jumps.push({
                lineNo: i + 1,
                command: m[1],
                targetTable: 'Enemy',
                targetId: petId,
                resolvedName: lookupName('Enemy', petId) || '(未知魔物)',
                rawLine: trimmed,
            });
        }
        // 4. Encount / StandEnemy
        for (const m of trimmed.matchAll(/\b(Encount|Battle)\s+[^\d]*(\d+)/gi)) {
            const eid = m[2];
            jumps.push({
                lineNo: i + 1,
                command: m[1],
                targetTable: 'Encount',
                targetId: eid,
                resolvedName: `遇敵 #${eid}`,
                rawLine: trimmed,
            });
        }
        // 5. Event flags: NowEvent / EndEvent / Event
        for (const m of trimmed.matchAll(/\b(NowEvent|EndEvent|Event)\s*(\d+)/gi)) {
            flags.add(`${m[1]} ${m[2]}`);
        }
        // 6. Msg / Window numeric ID
        const winM = trimmed.match(/\b(Window|EndWindow)\s+(\d+)/i);
        if (winM) {
            const msgId = winM[2];
            messages.push(msgId);
            jumps.push({
                lineNo: i + 1,
                command: winM[1],
                targetTable: 'Msg',
                targetId: msgId,
                resolvedName: (lookupName('Msg', msgId) || '(未知Msg)').slice(0, 60),
                rawLine: trimmed,
            });
        }
    }
    return { jumps, flags: [...flags], messages };
}
export function cleanUnusedNpcScripts(dryRun = true) {
    const cfg = loadConfig();
    const scripts = listNpcScripts();
    const unused = scripts.filter((s) => s.refs.length === 0).map((s) => s.filename);
    if (dryRun) {
        return { dryRun: true, unusedCount: unused.length, unused };
    }
    const npcDir = path.join(cfg.dataDir, 'npc');
    const bakDir = path.join(cfg.dataDir, 'npc_sh_bak');
    fs.mkdirSync(bakDir, { recursive: true });
    let moved = 0;
    for (const fn of unused) {
        const src = path.join(npcDir, fn);
        const dst = path.join(bakDir, fn);
        if (fs.existsSync(src)) {
            fs.renameSync(src, dst);
            moved++;
        }
    }
    return { dryRun: false, moved, backupDir: bakDir, unused };
}
export function extractQuestChain(npcLineIndex) {
    const npcs = loadTable('Npc');
    const row = npcs.lines[npcLineIndex];
    if (!row || row.kind !== 'data')
        throw new Error('無效的 NPC 資料列');
    const params = (row.cols[24] ?? '').trim();
    const scriptMatch = params.match(/([\w\-]+\.txt)/i);
    const scriptFile = scriptMatch ? scriptMatch[1] : null;
    let scriptAnalysis = null;
    let scriptContent = '';
    if (scriptFile) {
        const sc = readNpcScript(scriptFile);
        if (sc.exists) {
            scriptContent = sc.content;
            scriptAnalysis = analyzeNpcScript(sc.content);
        }
    }
    // Find related items, enemies, msgs, maps from scriptAnalysis
    const relatedItems = new Map();
    const relatedEnemies = new Map();
    const relatedMsgs = new Map();
    const relatedMaps = new Set();
    if (scriptAnalysis) {
        for (const j of scriptAnalysis.jumps) {
            if (j.targetTable === 'ItemSet')
                relatedItems.set(j.targetId, j.resolvedName);
            else if (j.targetTable === 'Enemy')
                relatedEnemies.set(j.targetId, j.resolvedName);
            else if (j.targetTable === 'Msg')
                relatedMsgs.set(j.targetId, j.resolvedName);
            else if (j.targetTable === 'Map')
                relatedMaps.add(j.targetId);
        }
    }
    return {
        npc: { id: row.id, name: row.name, type: row.cols[0], mapId: row.cols[8], x: row.cols[9], y: row.cols[10], params },
        scriptFile,
        scriptContent,
        flags: scriptAnalysis?.flags || [],
        items: [...relatedItems.entries()].map(([id, name]) => ({ id, name })),
        enemies: [...relatedEnemies.entries()].map(([id, name]) => ({ id, name })),
        msgs: [...relatedMsgs.entries()].map(([id, name]) => ({ id, name })),
        maps: [...relatedMaps],
        jumps: scriptAnalysis?.jumps || [],
    };
}
export function listFavorites() {
    const cfg = loadConfig();
    const favDir = path.join(cfg.dataDir, 'Favorite');
    if (!fs.existsSync(favDir)) {
        return [
            {
                name: '對話框是否條件.txt (內建範例)',
                relPath: '__builtin_default__',
                isDir: false,
            },
        ];
    }
    const walk = (dir, prefix = '') => {
        const out = [];
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
            const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
            const full = path.join(dir, ent.name);
            if (ent.isDirectory()) {
                out.push({ name: ent.name, relPath: rel, isDir: true, children: walk(full, rel) });
            }
            else if (ent.name.toLowerCase().endsWith('.txt')) {
                out.push({ name: ent.name, relPath: rel, isDir: false });
            }
        }
        return out;
    };
    return walk(favDir);
}
export function readFavorite(relPath) {
    if (relPath === '__builtin_default__')
        return BUILTIN_DATA.defaultFavorite;
    const cfg = loadConfig();
    const favDir = path.resolve(cfg.dataDir, 'Favorite');
    const full = path.resolve(favDir, relPath);
    if (!full.startsWith(favDir) || !fs.existsSync(full))
        return '';
    return decodeFileBuffer(fs.readFileSync(full), cfg.encoding).text;
}
let graphicIndex = null;
function ensureGraphicIndex() {
    const cfg = loadConfig();
    const dir = (cfg.gifDir || '').trim();
    if (!dir || !fs.existsSync(dir))
        return null;
    if (graphicIndex && graphicIndex.dir === dir) {
        return graphicIndex;
    }
    const looseMap = new Map();
    const walk = (d, depth = 0) => {
        if (depth > 5)
            return;
        for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, ent.name);
            if (ent.isDirectory()) {
                walk(full, depth + 1);
            }
            else if (/\.(gif|png|bmp|jpg|jpeg|webp)$/i.test(ent.name)) {
                const base = ent.name.replace(/\.[^.]+$/, '');
                if (!looseMap.has(base))
                    looseMap.set(base, full);
                // Also index stripped leading zeros (e.g. 00101000.gif -> 101000) and leading numeric prefix (e.g. 101000_0.gif -> 101000)
                const numOnly = base.replace(/^0+(?=\d)/, '');
                if (numOnly && !looseMap.has(numOnly))
                    looseMap.set(numOnly, full);
                const prefixM = base.match(/^0*(\d+)[_\-\s]/);
                if (prefixM && !looseMap.has(prefixM[1]))
                    looseMap.set(prefixM[1], full);
            }
        }
    };
    try {
        walk(dir);
    }
    catch {
        // ignore permission issues
    }
    graphicIndex = { dir, looseMap };
    return graphicIndex;
}
export function resolveGraphicAsset(graphicId, kind = 'auto') {
    const idx = ensureGraphicIndex();
    if (!idx)
        return null;
    const cfg = loadConfig();
    const cleanId = graphicId.trim();
    if (!cleanId || cleanId === '0')
        return null;
    const num = parseInt(cleanId, 10);
    const adjusted = Number.isNaN(num) ? cleanId : String(num + (cfg.graphicOffset || 0));
    // 1. Loose image file lookup (GIF / PNG / BMP / JPG / WEBP)
    const fileHit = idx.looseMap.get(adjusted) ||
        idx.looseMap.get(cleanId) ||
        idx.looseMap.get(cleanId.replace(/^0+(?=\d)/, ''));
    if (fileHit) {
        return { kind: 'file', filePath: fileHit };
    }
    // 2. Shared CG Asset Studio BinStore lookup (all 8 packs + CGLoadSpr.dbf shared palettes + CoordV3)
    if (!Number.isNaN(num)) {
        const queryNum = num + (cfg.graphicOffset || 0);
        const png = renderFromBinStore(queryNum, kind) ||
            (queryNum !== num ? renderFromBinStore(num, kind) : null);
        if (png) {
            return { kind: 'png', buffer: png };
        }
    }
    return null;
}
export function getGraphicStatus() {
    const cfg = loadConfig();
    const dir = (cfg.gifDir || '').trim();
    const exists = Boolean(dir && fs.existsSync(dir));
    const idx = exists ? ensureGraphicIndex() : null;
    const studio = getStudioStatusSummary();
    return {
        gifDir: dir,
        exists,
        looseCount: idx ? idx.looseMap.size : 0,
        binGraphicCount: studio.binGraphicCount,
        binTotalRecords: studio.binTotalRecords,
        binAnimeCount: studio.binAnimeCount,
        mapCount: studio.mapCount,
        studioReady: studio.binReady,
        mapStudioReady: studio.mapReady,
    };
}
export function resetGraphicIndex() {
    graphicIndex = null;
    reloadStudioStores();
}
export function findServerAssetUsage(type, rawId) {
    const idStr = rawId.trim();
    const groups = [];
    if (!idStr || idStr === '0') {
        return { type, id: idStr, total: 0, groups };
    }
    const MAX_PER_GROUP = 60;
    if (type === 'anime') {
        // 1. EnemyBase (col 30 = graphic animeId)
        const eb = loadTable('EnemyBase');
        const matchedBaseIds = new Set();
        const ebItems = [];
        for (const idx of eb.dataRowIndices) {
            const l = eb.lines[idx];
            if ((l.cols[30] ?? '').trim() === idStr) {
                if (l.id)
                    matchedBaseIds.add(l.id);
                if (ebItems.length < MAX_PER_GROUP) {
                    ebItems.push({ id: l.id, name: l.name, lineIndex: l.lineIndex });
                }
            }
        }
        if (ebItems.length > 0) {
            groups.push({ table: 'EnemyBase', label: 'EnemyBase（基礎魔物）', items: ebItems });
        }
        // 2. Enemy referencing matched EnemyBase (col 3)
        if (matchedBaseIds.size > 0) {
            const en = loadTable('Enemy');
            const enItems = [];
            for (const idx of en.dataRowIndices) {
                const l = en.lines[idx];
                const baseId = (l.cols[3] ?? '').trim();
                if (matchedBaseIds.has(baseId)) {
                    if (enItems.length < MAX_PER_GROUP) {
                        enItems.push({
                            id: l.id,
                            name: l.name,
                            lineIndex: l.lineIndex,
                            extra: `Base #${baseId}`,
                        });
                    }
                }
            }
            if (enItems.length > 0) {
                groups.push({ table: 'Enemy', label: 'Enemy（魔物實例）', items: enItems });
            }
        }
        // 3. Npc (col 20 = graphic animeId)
        const npc = loadTable('Npc');
        const npcItems = [];
        for (const idx of npc.dataRowIndices) {
            const l = npc.lines[idx];
            if ((l.cols[20] ?? '').trim() === idStr) {
                if (npcItems.length < MAX_PER_GROUP) {
                    npcItems.push({
                        id: l.id,
                        name: l.name,
                        lineIndex: l.lineIndex,
                        extra: l.cols[8] ? `Map ${l.cols[8]}` : undefined,
                    });
                }
            }
        }
        if (npcItems.length > 0) {
            groups.push({ table: 'Npc', label: 'Npc（NPC外觀）', items: npcItems });
        }
        // 4. ToBossNpc (col 1 = graphic animeId)
        const tb = loadTable('ToBossNpc');
        const tbItems = [];
        for (const idx of tb.dataRowIndices) {
            const l = tb.lines[idx];
            if ((l.cols[1] ?? '').trim() === idStr) {
                if (tbItems.length < MAX_PER_GROUP) {
                    tbItems.push({ id: l.id, name: l.name, lineIndex: l.lineIndex });
                }
            }
        }
        if (tbItems.length > 0) {
            groups.push({ table: 'ToBossNpc', label: 'ToBossNpc（迷宮交換NPC）', items: tbItems });
        }
    }
    else if (type === 'tile') {
        // 1. ItemSet (col 12 = graphic tile/mapId)
        const itemSet = loadTable('ItemSet');
        const itemItems = [];
        for (const idx of itemSet.dataRowIndices) {
            const l = itemSet.lines[idx];
            if ((l.cols[12] ?? '').trim() === idStr) {
                if (itemItems.length < MAX_PER_GROUP) {
                    itemItems.push({ id: l.id, name: l.name, lineIndex: l.lineIndex });
                }
            }
        }
        if (itemItems.length > 0) {
            groups.push({ table: 'ItemSet', label: 'ItemSet（道具圖檔）', items: itemItems });
        }
        // 2. DungeonConf (ground, walls, stairs, decorations)
        const dg = loadTable('DungeonConf');
        const dgTileCols = [22, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 57, 61, 65, 69, 73, 77, 81, 85, 89, 93];
        const dgItems = [];
        for (const idx of dg.dataRowIndices) {
            const l = dg.lines[idx];
            if (dgTileCols.some((c) => (l.cols[c] ?? '').trim() === idStr)) {
                if (dgItems.length < MAX_PER_GROUP) {
                    dgItems.push({ id: l.id, name: l.name, lineIndex: l.lineIndex });
                }
            }
        }
        if (dgItems.length > 0) {
            groups.push({ table: 'DungeonConf', label: 'DungeonConf（迷宮磚塊）', items: dgItems });
        }
    }
    else if (type === 'map') {
        const mapNum = Number(idStr);
        const rel = Number.isNaN(mapNum) ? null : getMapRelatedRecords(mapNum);
        if (rel) {
            if (rel.npcs.length > 0) {
                groups.push({
                    table: 'Npc',
                    label: `Npc（地圖 NPC，共 ${rel.npcs.length}）`,
                    items: rel.npcs.slice(0, MAX_PER_GROUP).map((n) => ({
                        id: n.id,
                        name: n.name || n.type,
                        lineIndex: n.lineIndex,
                        extra: `(${n.x},${n.y})`,
                    })),
                });
            }
            if (rel.encounts.length > 0) {
                groups.push({
                    table: 'Encount',
                    label: `Encount（遇敵區域，共 ${rel.encounts.length}）`,
                    items: rel.encounts.slice(0, MAX_PER_GROUP).map((e) => ({
                        id: e.id,
                        name: `(${e.x1},${e.y1})~(${e.x2},${e.y2})`,
                        lineIndex: e.lineIndex,
                    })),
                });
            }
            if (rel.techAreas.length > 0) {
                groups.push({
                    table: 'TechArea',
                    label: `TechArea（採集點，共 ${rel.techAreas.length}）`,
                    items: rel.techAreas.slice(0, MAX_PER_GROUP).map((t) => ({
                        id: t.id,
                        name: t.name,
                        lineIndex: t.lineIndex,
                    })),
                });
            }
            if (rel.warps.length > 0) {
                groups.push({
                    table: '__warp',
                    label: `Warp（傳送點，共 ${rel.warps.length}）`,
                    items: rel.warps.slice(0, MAX_PER_GROUP).map((w, i) => ({
                        id: w.id || String(i),
                        name: `${w.srcMapId}(${w.srcX},${w.srcY}) → ${w.dstMapId}(${w.dstX},${w.dstY})`,
                        lineIndex: i,
                    })),
                });
            }
        }
        // Also DungeonConf entry/exit map references (col 9, 15)
        const dg = loadTable('DungeonConf');
        const dgItems = [];
        for (const idx of dg.dataRowIndices) {
            const l = dg.lines[idx];
            const inMatch = (l.cols[9] ?? '').trim() === idStr;
            const outMatch = (l.cols[15] ?? '').trim() === idStr;
            if (inMatch || outMatch) {
                if (dgItems.length < MAX_PER_GROUP) {
                    dgItems.push({
                        id: l.id,
                        name: l.name,
                        lineIndex: l.lineIndex,
                        extra: inMatch && outMatch ? '入口/出口' : inMatch ? '入口' : '出口',
                    });
                }
            }
        }
        if (dgItems.length > 0) {
            groups.push({ table: 'DungeonConf', label: 'DungeonConf（迷宮出入口）', items: dgItems });
        }
    }
    const total = groups.reduce((acc, g) => acc + g.items.length, 0);
    return { type, id: idStr, total, groups };
}
const DEFAULT_CATEGORIES = [
    { id: 'cat-main', parentId: null, name: '主線任務', order: 1, items: {} },
    { id: 'cat-side', parentId: null, name: '支線任務', order: 2, items: {} },
    { id: 'cat-boss', parentId: null, name: 'BOSS 與副本', order: 3, items: {} },
    { id: 'cat-equip', parentId: null, name: '自訂裝備與道具', order: 4, items: {} },
    { id: 'cat-pet', parentId: null, name: '特色寵物', order: 5, items: {} },
];
export function loadCategories() {
    try {
        if (fs.existsSync(CATEGORIES_FILE)) {
            return JSON.parse(fs.readFileSync(CATEGORIES_FILE, 'utf-8'));
        }
    }
    catch {
        // fallback
    }
    fs.writeFileSync(CATEGORIES_FILE, JSON.stringify(DEFAULT_CATEGORIES, null, 2), 'utf-8');
    return structuredClone(DEFAULT_CATEGORIES);
}
export function saveCategories(nodes) {
    fs.writeFileSync(CATEGORIES_FILE, JSON.stringify(nodes, null, 2), 'utf-8');
    return nodes;
}
/* ======================== 9. ENEMY SPECIAL GENERATORS ======================== */
export function generateXiChongScript(enemyIds, itemId = '220115') {
    const enemies = loadTable('Enemy');
    const bases = loadTable('EnemyBase');
    const blocks = [];
    for (const eid of enemyIds) {
        const idxs = enemies.idToLineIndices.get(eid) || [];
        if (idxs.length === 0)
            continue;
        const row = enemies.lines[idxs[0]];
        const baseId = (row.cols[3] || '').trim();
        const name = bases.idToName.get(baseId) || row.name || eid;
        blocks.push(`#洗寵-【${name}】\r\n` +
            `block item ${itemId} >=1 && petlevel ${eid} == 1\r\n` +
            `Window "\\n\\n    @n,您好，您需要更換您的【${name}】嗎？",YES,NO\r\n` +
            `window_yes item ${itemId} >=1 && petlevel ${eid} == 1\r\n` +
            `killitem ${itemId},1\r\n` +
            `killpetl ${eid},1\r\n` +
            `GivePet ${eid},1\r\n` +
            `window_no\r\n` +
            `endwindow "\\n\\n    考慮清楚再來吧！"\r\n`);
    }
    return blocks.join('\r\n');
}
