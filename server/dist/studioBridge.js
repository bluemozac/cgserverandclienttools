import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Works identically from both `server/src` (tsx dev) and `server/dist` (compiled prod)
const STUDIO_ROOT = fs.existsSync(path.resolve(__dirname, '..', 'studio'))
    ? path.resolve(__dirname, '..', 'studio')
    : path.resolve(__dirname, 'studio');
const BACKUP_ROOT = path.resolve(STUDIO_ROOT, '..', 'studio-backups');
// Dynamic ESM imports of pure JS studio modules (no TS emit duplication)
const binStoreMod = await import(pathToFileURL(path.join(STUDIO_ROOT, 'lib', 'bin-store.mjs')).href);
const mapStoreMod = await import(pathToFileURL(path.join(STUDIO_ROOT, 'lib', 'map-store.mjs')).href);
const packExportMod = await import(pathToFileURL(path.join(STUDIO_ROOT, 'lib', 'pack-export.mjs')).href);
const handlerMod = await import(pathToFileURL(path.join(STUDIO_ROOT, 'studio-handler.mjs')).href);
const { BinStore } = binStoreMod;
const { MapStore } = mapStoreMod;
const { encodePng } = packExportMod;
const { handleStudioRequest } = handlerMod;
let activeBinStore = null;
let activeMapStore = null;
let activeBinDir = '';
let activeMapDir = '';
const pngCache = new Map();
export function clearStudioPngCache() {
    pngCache.clear();
}
export function ensureStudioStores(force = false) {
    const cfg = loadConfig();
    const binDir = (cfg.gifDir || '').trim();
    const mapDir = cfg.dataDir ? path.join(cfg.dataDir, 'map') : '';
    const binDirChanged = binDir !== activeBinDir;
    if (force || binDirChanged) {
        if (activeBinStore) {
            try {
                activeBinStore.close();
            }
            catch {
                // ignore
            }
            activeBinStore = null;
        }
        pngCache.clear();
        activeBinDir = binDir;
        if (binDir && fs.existsSync(binDir)) {
            try {
                const t0 = Date.now();
                const s = new BinStore({ binDir, backupDir: BACKUP_ROOT });
                const sum = s.init();
                activeBinStore = s;
                console.log(`[CG Studio Bridge] BinStore indexed ${sum.totalGraphics} graphics, ${sum.totalAnimes} animes, ${sum.palettes.length} palettes from ${binDir} in ${Date.now() - t0}ms`);
            }
            catch (err) {
                console.error('[CG Studio Bridge] BinStore init failed:', err?.message);
            }
        }
    }
    if (force || mapDir !== activeMapDir || binDirChanged) {
        activeMapStore = null;
        activeMapDir = mapDir;
        if (mapDir && fs.existsSync(mapDir)) {
            try {
                const m = new MapStore({
                    mapDir,
                    binDir: binDir || undefined,
                    backupDir: path.join(BACKUP_ROOT, 'maps'),
                });
                const msum = m.init();
                activeMapStore = m;
                console.log(`[CG Studio Bridge] MapStore indexed ${msum.counts.classic44 + msum.counts.extended60} maps from ${mapDir}`);
            }
            catch (err) {
                console.error('[CG Studio Bridge] MapStore init failed:', err?.message);
            }
        }
    }
    return { store: activeBinStore, mapStore: activeMapStore };
}
export function getBinStore() {
    ensureStudioStores(false);
    return activeBinStore;
}
export function getMapStore() {
    ensureStudioStores(false);
    return activeMapStore;
}
export function reloadStudioStores() {
    return ensureStudioStores(true);
}
/**
 * Renders a CrossGate sprite/item/monster directly via shared BinStore
 * (supports all 8 packs, shared CGLoadSpr.dbf palettes, CoordV3, ver=0/1/2/3 RD)
 */
export function renderFromBinStore(queryId, kind = 'auto', palName = 'palet_00.cgp') {
    const store = getBinStore();
    if (!store)
        return null;
    const cacheKey = `${kind}:${queryId}:${palName}`;
    const cached = pngCache.get(cacheKey);
    if (cached)
        return cached;
    const tryAnime = () => {
        const anime = store.readAnime('auto', queryId);
        if (!anime || !anime.blocks || anime.blocks.length === 0)
            return null;
        // Pick best idle/stand pose facing front-right/front-left (action 0, dir 5/6/4/0)
        let bestBlock = anime.blocks[0];
        let bestScore = -1;
        for (const blk of anime.blocks) {
            if (!blk.frames || blk.frames.length === 0)
                continue;
            let sc = 1;
            if (blk.action === 0)
                sc += 100;
            else if (blk.action === 1)
                sc += 40;
            if (blk.dir === 4 || blk.dir === 5 || blk.dir === 6)
                sc += 30;
            else if (blk.dir === 0)
                sc += 20;
            if (sc > bestScore) {
                bestScore = sc;
                bestBlock = blk;
            }
        }
        const firstFrame = bestBlock.frames[0];
        if (!firstFrame)
            return null;
        const rendered = store.renderGraphic(anime.packIdx, firstFrame.gid, {
            palName,
            palIdxOverride: bestBlock.palIdx || 0,
        });
        if (!rendered)
            return null;
        return encodePng(rendered.rgba, rendered.g.w, rendered.g.h);
    };
    const tryTile = () => {
        const hit = store.tileIndex.get(queryId);
        if (!hit)
            return null;
        const rendered = store.renderGraphic(hit.packIdx, hit.recId, { palName });
        if (!rendered)
            return null;
        return encodePng(rendered.rgba, rendered.g.w, rendered.g.h);
    };
    let png = null;
    if (kind === 'anime') {
        png = tryAnime() || tryTile();
    }
    else if (kind === 'item') {
        png = tryTile() || tryAnime();
    }
    else {
        png = queryId >= 100000 ? tryAnime() || tryTile() : tryTile() || tryAnime();
    }
    if (png) {
        if (pngCache.size > 800)
            pngCache.clear();
        pngCache.set(cacheKey, png);
    }
    return png;
}
export function getStudioStatusSummary() {
    const store = getBinStore();
    const mapStore = getMapStore();
    return {
        binReady: Boolean(store),
        mapReady: Boolean(mapStore),
        binDir: activeBinDir,
        mapDir: activeMapDir,
        binGraphicCount: store ? store.tileIndex.size : 0,
        binTotalRecords: store ? store.getSummary().totalGraphics : 0,
        binAnimeCount: store ? store.animeIndex.size : 0,
        mapCount: mapStore ? mapStore.getSummary().counts.classic44 + mapStore.getSummary().counts.extended60 : 0,
    };
}
export function studioExpressMiddleware(req, res) {
    handleStudioRequest(req, res, {
        getStore: getBinStore,
        getMapStore: getMapStore,
        onAssetsMutated: () => {
            clearStudioPngCache();
        },
    });
}
