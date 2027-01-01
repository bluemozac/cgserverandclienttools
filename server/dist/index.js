import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { loadConfig, saveConfig } from './config.js';
import { BUILTIN_DATA, DEPENDENCY_RULES, TABLE_LIST } from './schema.js';
import { batchModifyRows, checkDuplicateIds, clearAllCache, deleteRows, exportDependencyBundle, getNextAvailableId, getRowDependencies, getRowWithExplanations, getTableLookupMap, getTableStatusList, insertRow, loadAllTables, loadTable, moveRow, queryTableRows, renumberRows, runAdvancedQuery, saveTable, updateRow, } from './dataEngine.js';
import { analyzeNpcScript, cleanUnusedNpcScripts, extractQuestChain, findServerAssetUsage, generateXiChongScript, getGraphicStatus, listFavorites, listLogFiles, listNpcScripts, loadCategories, loadGmAccounts, loadMapInfoList, loadWarpList, queryLogFiles, readFavorite, readNpcScript, resetGraphicIndex, resolveGraphicAsset, saveCategories, saveGmAccounts, saveNpcScript, saveWarpList, getMapRelatedRecords, } from './toolsEngine.js';
import { getStudioStatusSummary, reloadStudioStores, studioExpressMiddleware, } from './studioBridge.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3456);
app.use(cors());
app.use(express.json({ limit: '64mb' }));
// Health & Meta
app.get('/api/health', (_req, res) => {
    res.json({ ok: true, name: 'DaTaTools Web', version: '3.0.0', offlineOnly: true });
});
app.get('/api/meta', (_req, res) => {
    res.json({
        config: loadConfig(),
        tables: TABLE_LIST,
        dependencies: DEPENDENCY_RULES,
        techConf: BUILTIN_DATA.techConf,
        scriptBase: BUILTIN_DATA.scriptBase,
        events: BUILTIN_DATA.events,
        status: getTableStatusList(),
    });
});
// Config
app.get('/api/config', (_req, res) => {
    res.json(loadConfig());
});
app.put('/api/config', (req, res) => {
    const prev = loadConfig();
    const next = saveConfig(req.body || {});
    if (prev.dataDir !== next.dataDir || prev.encoding !== next.encoding) {
        clearAllCache();
    }
    if (prev.gifDir !== next.gifDir || prev.dataDir !== next.dataDir) {
        resetGraphicIndex();
    }
    res.json(next);
});
// Table Bulk Load / Status
app.post('/api/tables/load-all', (req, res) => {
    const force = Boolean(req.body?.force);
    res.json({ tables: loadAllTables(force) });
});
app.get('/api/tables/status', (_req, res) => {
    res.json({ tables: getTableStatusList() });
});
// Single Table CRUD
app.get('/api/tables/:key/rows', (req, res) => {
    try {
        const key = req.params.key;
        const search = typeof req.query.search === 'string' ? req.query.search : '';
        const offset = Number(req.query.offset || 0);
        const limit = Number(req.query.limit || 200);
        const includeComments = req.query.includeComments === '1';
        const ids = typeof req.query.ids === 'string' && req.query.ids ? req.query.ids.split(',') : undefined;
        res.json(queryTableRows(key, { search, offset, limit, includeComments, ids }));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.get('/api/tables/:key/lookup', (req, res) => {
    try {
        res.json({ lookup: getTableLookupMap(req.params.key) });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.get('/api/tables/:key/next-id', (req, res) => {
    try {
        res.json({ nextId: getNextAvailableId(req.params.key) });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.get('/api/tables/:key/row/:lineIndex', (req, res) => {
    try {
        res.json(getRowWithExplanations(req.params.key, Number(req.params.lineIndex)));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.put('/api/tables/:key/row/:lineIndex', (req, res) => {
    try {
        const updated = updateRow(req.params.key, Number(req.params.lineIndex), req.body.cols || []);
        res.json({ row: updated });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.post('/api/tables/:key/row', (req, res) => {
    try {
        const inserted = insertRow(req.params.key, req.body.cols || [], {
            position: req.body.position,
            currentLineIndex: req.body.currentLineIndex,
            autoId: req.body.autoId,
        });
        res.json({ row: inserted });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.post('/api/tables/:key/delete', (req, res) => {
    try {
        const result = deleteRows(req.params.key, req.body.lineIndices || [], Boolean(req.body.forcePhysical));
        res.json(result);
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.post('/api/tables/:key/move', (req, res) => {
    try {
        const result = moveRow(req.params.key, Number(req.body.lineIndex), req.body.direction);
        res.json(result);
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.post('/api/tables/:key/save', (req, res) => {
    try {
        res.json(saveTable(req.params.key, req.body?.encoding));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.post('/api/tables/:key/reload', (req, res) => {
    try {
        const tc = loadTable(req.params.key, true);
        res.json({ key: tc.key, rowCount: tc.dataRowIndices.length, encoding: tc.detectedEncoding });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// Advanced Query & Batch Operations
app.post('/api/query/run', (req, res) => {
    try {
        const { table, logic, conditions } = req.body;
        res.json(runAdvancedQuery(table, logic || 'and', conditions || []));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.post('/api/query/batch-modify', (req, res) => {
    try {
        const { table, lineIndices, colIndex, mode, value, stepOrReplaceWith } = req.body;
        res.json(batchModifyRows(table, lineIndices || [], Number(colIndex), mode, String(value ?? ''), String(stepOrReplaceWith ?? '')));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// Duplicate Check & Cascade Renumbering
app.post('/api/renumber/check', (req, res) => {
    try {
        res.json(checkDuplicateIds(req.body.table, req.body.candidateIds));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.post('/api/renumber/apply', (req, res) => {
    try {
        const { table, lineIndices, startId, decrement, cascadeReferences } = req.body;
        res.json(renumberRows(table, lineIndices || [], Number(startId), Boolean(decrement), Boolean(cascadeReferences)));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// Dependencies & Export Bundle
app.post('/api/dependencies', (req, res) => {
    try {
        const { table, ids } = req.body;
        res.json(getRowDependencies(table, ids || []));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.post('/api/export', (req, res) => {
    try {
        const { items, includeRecursiveForward, mode } = req.body;
        res.json(exportDependencyBundle(items || [], Boolean(includeRecursiveForward), mode || 'single'));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// Enemy Special Helpers
app.post('/api/enemy/xichong', (req, res) => {
    try {
        const { enemyIds, itemId, saveToFile } = req.body;
        const code = generateXiChongScript(enemyIds || [], itemId || '220115');
        if (saveToFile) {
            const saved = saveNpcScript('XiChong.txt', code);
            return res.json({ code, ...saved });
        }
        res.json({ code });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.post('/api/enemy/sync-base-names', (_req, res) => {
    try {
        const enemies = loadTable('Enemy');
        const bases = loadTable('EnemyBase');
        let updated = 0;
        for (const idx of enemies.dataRowIndices) {
            const ln = enemies.lines[idx];
            const baseId = (ln.cols[3] || '').trim();
            const bName = bases.idToName.get(baseId);
            if (bName && ln.cols[0] !== bName) {
                const nextCols = [...ln.cols];
                nextCols[0] = bName;
                updateRow('Enemy', idx, nextCols);
                updated++;
            }
        }
        res.json({ updated });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.post('/api/enemy/resolve-batch', (req, res) => {
    try {
        const enemyIds = Array.isArray(req.body?.enemyIds) ? req.body.enemyIds : [];
        const enemies = loadTable('Enemy');
        const bases = loadTable('EnemyBase');
        const result = {};
        for (const rawId of enemyIds) {
            const eid = String(rawId ?? '').trim();
            if (!eid || eid === '0' || eid === '-1' || result[eid])
                continue;
            const eIdxs = enemies.idToLineIndices.get(eid);
            if (!eIdxs || eIdxs.length === 0)
                continue;
            const eRow = enemies.lines[eIdxs[0]];
            const baseId = (eRow.cols[3] ?? '').trim();
            let baseName = '';
            let graphicId = '';
            if (baseId) {
                const bIdxs = bases.idToLineIndices.get(baseId);
                if (bIdxs && bIdxs.length > 0) {
                    const bRow = bases.lines[bIdxs[0]];
                    baseName = (bRow.cols[0] ?? '').trim();
                    graphicId = (bRow.cols[30] ?? '').trim();
                }
            }
            result[eid] = {
                enemyId: eid,
                name: baseName || (eRow.cols[0] ?? '').trim() || eid,
                baseId,
                baseName,
                minLv: (eRow.cols[4] ?? '').trim(),
                maxLv: (eRow.cols[5] ?? '').trim(),
                graphicId,
            };
        }
        res.json({ enemies: result });
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// NPC Scripts & Favorites & Quest Extractor
app.get('/api/scripts', (_req, res) => {
    res.json({ scripts: listNpcScripts() });
});
app.get('/api/scripts/:filename', (req, res) => {
    res.json(readNpcScript(req.params.filename));
});
app.put('/api/scripts/:filename', (req, res) => {
    try {
        res.json(saveNpcScript(req.params.filename, req.body.content || '', req.body.encoding));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.post('/api/scripts/analyze', (req, res) => {
    res.json(analyzeNpcScript(req.body.content || ''));
});
app.post('/api/scripts/clean-unused', (req, res) => {
    try {
        res.json(cleanUnusedNpcScripts(req.body.dryRun !== false));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.get('/api/npc/:lineIndex/quest-chain', (req, res) => {
    try {
        res.json(extractQuestChain(Number(req.params.lineIndex)));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
app.get('/api/favorites', (_req, res) => {
    res.json({ tree: listFavorites() });
});
app.get('/api/favorites/content', (req, res) => {
    const rel = typeof req.query.path === 'string' ? req.query.path : '';
    res.json({ content: readFavorite(rel) });
});
// Maps & Warps
app.get('/api/maps', (req, res) => {
    const force = req.query.reload === '1';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    let list = loadMapInfoList(force);
    if (search) {
        list = list.filter((m) => String(m.mapId).includes(search) || m.name.toLowerCase().includes(search) || m.filename.toLowerCase().includes(search));
    }
    res.json({ total: list.length, maps: list });
});
app.get('/api/maps/:mapId/related', (req, res) => {
    res.json(getMapRelatedRecords(Number(req.params.mapId)));
});
app.get('/api/warps', (_req, res) => {
    res.json({ warps: loadWarpList() });
});
app.put('/api/warps', (req, res) => {
    try {
        res.json(saveWarpList(req.body.warps || []));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// GM Accounts
app.get('/api/gm-accounts', (_req, res) => {
    res.json({ accounts: loadGmAccounts() });
});
app.put('/api/gm-accounts', (req, res) => {
    try {
        res.json(saveGmAccounts(req.body.accounts || []));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// Logs
app.get('/api/logs', (req, res) => {
    const cat = typeof req.query.category === 'string' ? req.query.category : 'all';
    res.json({ files: listLogFiles(cat) });
});
app.post('/api/logs/query', (req, res) => {
    try {
        const { files, keyword, limit } = req.body;
        res.json(queryLogFiles(files || [], keyword || '', Number(limit || 500)));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// Categories
app.get('/api/categories', (_req, res) => {
    res.json({ categories: loadCategories() });
});
app.put('/api/categories', (req, res) => {
    res.json({ categories: saveCategories(req.body.categories || []) });
});
// Graphic Image Preview Stream (supports loose GIF/PNG/BMP/JPG + native CG .bin archives)
app.get('/api/graphics-status', (_req, res) => {
    res.json(getGraphicStatus());
});
app.post('/api/graphics/reindex', (_req, res) => {
    resetGraphicIndex();
    res.json(getGraphicStatus());
});
app.get('/api/graphics/:id', (req, res) => {
    const rawKind = typeof req.query.kind === 'string' ? req.query.kind : 'auto';
    const kind = rawKind === 'anime' || rawKind === 'item' ? rawKind : 'auto';
    const asset = resolveGraphicAsset(req.params.id, kind);
    if (!asset)
        return res.status(404).end();
    res.setHeader('Cache-Control', 'no-cache');
    if (asset.kind === 'file') {
        return res.sendFile(asset.filePath);
    }
    res.setHeader('Content-Type', 'image/png');
    return res.send(asset.buffer);
});
// Bidirectional Server <-> Client Asset Usage Cross-Reference
app.get('/api/asset-usage', (req, res) => {
    const rawType = typeof req.query.type === 'string' ? req.query.type : 'anime';
    const type = rawType === 'tile' || rawType === 'map' ? rawType : 'anime';
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    try {
        res.json(findServerAssetUsage(type, id));
    }
    catch (err) {
        res.status(400).json({ error: err.message });
    }
});
// Studio bridge status & reload
app.get('/api/studio/status', (_req, res) => {
    res.json(getStudioStatusSummary());
});
app.post('/api/studio/reload', (_req, res) => {
    reloadStudioStores();
    res.json(getStudioStatusSummary());
});
// Mount integrated CG Asset Studio (client .bin graphics/animes + isometric LS2MAP editor)
app.use('/studio', studioExpressMiddleware);
// Serve built frontend in production
const clientDist = path.resolve(__dirname, '..', '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (_req, res) => {
        res.sendFile(path.join(clientDist, 'index.html'));
    });
}
app.listen(PORT, '127.0.0.1', () => {
    console.log(`[DaTaTools Web API] Running offline at http://127.0.0.1:${PORT}`);
    console.log(`[DaTaTools Web API] Data dir: ${loadConfig().dataDir}`);
});
