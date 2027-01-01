import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng, createZip, encodeGif } from './lib/pack-export.mjs';
import { encodeClientMapDat, mapToJson, parseLs2Map } from './lib/ls2map-codec.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const LIB_DIR = path.join(__dirname, 'lib');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.zip': 'application/zip',
  '.cgp': 'application/octet-stream',
  '.rd': 'application/octet-stream',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function getBody(req) {
  // Express express.json() may have already parsed req.body
  if (req.body !== undefined && typeof req.body === 'object' && req.body !== null) {
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const maxBytes = 64 * 1024 * 1024;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function safePath(baseDir, relPath) {
  const target = path.resolve(baseDir, relPath);
  if (!target.startsWith(baseDir + path.sep) && target !== baseDir) return null;
  return target;
}

/**
 * Handles all requests mounted under `/studio` (req.url already stripped of `/studio` prefix by Express app.use('/studio', ...))
 */
export async function handleStudioRequest(req, res, { getStore, getMapStore, onAssetsMutated }) {
  try {
    const store = getStore();
    const mapStore = getMapStore();
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = decodeURIComponent(url.pathname);

    // ---- Browser shared ESM libs ----
    if (p === '/lib/cg-codec.mjs' || p === '/lib/quantize.mjs' || p === '/lib/ls2map-codec.mjs') {
      const fp = path.join(LIB_DIR, path.basename(p));
      const data = fs.readFileSync(fp);
      res.writeHead(200, { 'Content-Type': MIME['.mjs'], 'Cache-Control': 'no-store' });
      res.end(data);
      return;
    }

    // ---- API Routes ----
    if (p.startsWith('/api/')) {
      if (!store && !p.startsWith('/api/maps') && !p.startsWith('/api/cutdat')) {
        return sendError(res, 503, '客戶端 bin 目錄尚未設定或不存在，請先於「程式設定」指定圖檔目錄');
      }

      if (req.method === 'GET' && p === '/api/summary') {
        sendJson(res, 200, store.getSummary());
        return;
      }

      if (req.method === 'GET' && p.startsWith('/api/palettes/')) {
        const name = p.slice('/api/palettes/'.length);
        const buf = store.getPaletteRaw(name);
        if (!buf) return sendError(res, 404, 'Palette not found');
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': buf.length,
          'Cache-Control': 'public, max-age=3600',
        });
        res.end(buf);
        return;
      }

      if (req.method === 'GET' && p.startsWith('/api/shared-palette/')) {
        const palIdx = Number(p.slice('/api/shared-palette/'.length));
        const buf = store.getSharedPaletteBuffer(palIdx);
        if (!buf) return sendError(res, 404, 'Shared palette not found');
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': buf.length,
          'Cache-Control': 'public, max-age=3600',
        });
        res.end(buf);
        return;
      }

      if (req.method === 'GET' && p === '/api/graphics') {
        const result = store.listGraphics({
          packIdx: url.searchParams.get('pack') ?? 0,
          page: url.searchParams.get('page') ?? 1,
          pageSize: url.searchParams.get('pageSize') ?? 60,
          query: url.searchParams.get('q') ?? '',
          onlyTiles: url.searchParams.get('onlyTiles') === '1',
          nonEmpty: url.searchParams.get('nonEmpty') === '1',
        });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'GET' && p.startsWith('/api/graphics/tile/')) {
        const tileId = Number(p.slice('/api/graphics/tile/'.length));
        sendJson(res, 200, store.searchByTileId(tileId));
        return;
      }

      const tilePktMatch = p.match(/^\/api\/graphic\/by-tile\/(\d+)\/packet$/);
      if (req.method === 'GET' && tilePktMatch) {
        const tileId = Number(tilePktMatch[1]);
        const hit = store.tileIndex.get(tileId);
        if (!hit) return sendError(res, 404, 'Tile ID not found');
        const pkt = store.readGraphicPacket(hit.packIdx, hit.recId);
        if (!pkt) return sendError(res, 404, 'Graphic record not found');
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': pkt.packet.length,
          'X-Tile-Id': String(tileId),
          'Cache-Control': 'no-cache',
        });
        res.end(pkt.packet);
        return;
      }

      if (req.method === 'POST' && p === '/api/graphics/tile-meta-batch') {
        const body = await getBody(req);
        const rawIds = Array.isArray(body.tileIds) ? body.tileIds : [];
        const items = {};
        const seen = new Set();
        for (const rawId of rawIds) {
          const tid = Number(rawId);
          if (!Number.isInteger(tid) || tid <= 0 || seen.has(tid)) continue;
          seen.add(tid);
          const hit = store.tileIndex.get(tid);
          if (!hit) continue;
          const rec = store.readGraphicRecord(hit.packIdx, hit.recId);
          if (!rec) continue;
          items[tid] = {
            packIdx: rec.packIdx,
            recId: rec.recId,
            w: rec.w,
            h: rec.h,
            xoff: rec.xoff,
            yoff: rec.yoff,
            tileEast: rec.tileEast,
            tileSouth: rec.tileSouth,
            flags: rec.flags,
          };
        }
        sendJson(res, 200, { items });
        return;
      }

      const gfxMatch = p.match(/^\/api\/graphic\/(\d+)\/(\d+)\/(packet|png|raw)$/);
      if (req.method === 'GET' && gfxMatch) {
        const packIdx = Number(gfxMatch[1]);
        const recId = Number(gfxMatch[2]);
        const action = gfxMatch[3];

        if (action === 'packet') {
          const pkt = store.readGraphicPacket(packIdx, recId);
          if (!pkt) return sendError(res, 404, 'Graphic record not found');
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': pkt.packet.length,
            'X-Tile-Id': String(pkt.rec.tileId || 0),
            'Cache-Control': 'no-cache',
          });
          res.end(pkt.packet);
          return;
        }

        if (action === 'raw') {
          const pkt = store.readGraphicPacket(packIdx, recId);
          if (!pkt) return sendError(res, 404, 'Graphic record not found');
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': pkt.rd.length,
            'Content-Disposition': `attachment; filename="pack${packIdx}_rec${recId}.rd"`,
          });
          res.end(pkt.rd);
          return;
        }

        if (action === 'png') {
          const palName = url.searchParams.get('pal') || 'palet_00.cgp';
          const palIdxOverride = Number(url.searchParams.get('overridePal') || 0);
          const forceExternalPal = url.searchParams.get('forceExt') === '1';
          const rendered = store.renderGraphic(packIdx, recId, { palName, palIdxOverride, forceExternalPal });
          if (!rendered) return sendError(res, 404, 'Graphic not decodable');
          const png = encodePng(rendered.rgba, rendered.g.w, rendered.g.h);
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Content-Length': png.length,
            'Content-Disposition': `attachment; filename="pack${packIdx}_rec${recId}.png"`,
          });
          res.end(png);
          return;
        }
      }

      if (req.method === 'POST' && p === '/api/graphics/export-zip') {
        const body = await getBody(req);
        const packIdx = Number(body.packIdx ?? 0);
        const recIds = Array.isArray(body.recIds) ? body.recIds.map(Number).filter(Number.isInteger) : [];
        const palName = body.palName || 'palet_00.cgp';
        const includeRaw = Boolean(body.includeRaw);
        if (recIds.length === 0) return sendError(res, 400, 'No recIds provided');
        if (recIds.length > 2000) return sendError(res, 400, 'Too many items for single ZIP (max 2000)');

        const entries = [];
        const manifest = [];
        for (const recId of recIds) {
          const rendered = store.renderGraphic(packIdx, recId, { palName });
          if (!rendered) continue;
          const png = encodePng(rendered.rgba, rendered.g.w, rendered.g.h);
          const fname = `${recId}.png`;
          entries.push({ name: fname, data: png });
          if (includeRaw) {
            const pkt = store.readGraphicPacket(packIdx, recId);
            if (pkt) entries.push({ name: `raw/${recId}.rd`, data: pkt.rd });
          }
          manifest.push({
            packIdx,
            recId,
            file: fname,
            w: rendered.g.w,
            h: rendered.g.h,
            xoff: rendered.rec.xoff,
            yoff: rendered.rec.yoff,
            tileEast: rendered.rec.tileEast,
            tileSouth: rendered.rec.tileSouth,
            flags: rendered.rec.flags,
            tileId: rendered.rec.tileId,
            hasInnerPalette: Boolean(rendered.g.innerPalette),
          });
        }
        entries.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') });
        const zip = createZip(entries);
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': zip.length,
          'Content-Disposition': `attachment; filename="cg_pack${packIdx}_export.zip"`,
        });
        res.end(zip);
        return;
      }

      if (req.method === 'POST' && p === '/api/graphic/import') {
        const body = await getBody(req);
        if (!body.rdBase64) return sendError(res, 400, 'Missing rdBase64');
        const rdBuffer = Buffer.from(body.rdBase64, 'base64');
        const result = await store.writeGraphic({
          packIdx: Number(body.packIdx ?? 0),
          mode: body.mode === 'append' ? 'append' : 'replace',
          recId: body.recId != null ? Number(body.recId) : undefined,
          rdBuffer,
          meta: body.meta || {},
        });
        onAssetsMutated?.();
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && p === '/api/graphic/meta') {
        const body = await getBody(req);
        const result = await store.updateGraphicMeta({
          packIdx: Number(body.packIdx ?? 0),
          recId: Number(body.recId),
          meta: body.meta || {},
        });
        onAssetsMutated?.();
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && p === '/api/graphic/rename') {
        const body = await getBody(req);
        const result = await store.renameGraphic({
          packIdx: Number(body.packIdx ?? 0),
          recId: Number(body.recId),
          newRecId: body.newRecId,
          newTileId: body.newTileId,
          swapIfExists: Boolean(body.swapIfExists),
        });
        onAssetsMutated?.();
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && p === '/api/graphics/renumber') {
        const body = await getBody(req);
        const result = await store.batchRenumberGraphics({
          packIdx: Number(body.packIdx ?? 0),
          recIds: body.recIds,
          field: body.field === 'recId' ? 'recId' : 'tileId',
          startId: body.startId,
          step: body.step ?? 1,
        });
        onAssetsMutated?.();
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && p === '/api/graphics/import-batch') {
        const body = await getBody(req);
        const packIdx = Number(body.packIdx ?? 0);
        const mode = body.mode === 'append' ? 'append' : 'replace';
        const items = Array.isArray(body.items) ? body.items : [];
        if (!items.length) return sendError(res, 400, 'No items provided');

        const results = [];
        const errors = [];
        for (const item of items) {
          try {
            const rdBuffer = Buffer.from(item.rdBase64, 'base64');
            const r = await store.writeGraphic({
              packIdx,
              mode: item.mode || mode,
              recId: item.recId != null ? Number(item.recId) : undefined,
              rdBuffer,
              meta: item.meta || {},
            });
            results.push({ recId: r.rec.recId, transactionId: r.transactionId });
          } catch (err) {
            errors.push({ recId: item.recId, error: err.message });
          }
        }
        onAssetsMutated?.();
        sendJson(res, 200, { imported: results.length, failed: errors.length, results, errors });
        return;
      }

      if (req.method === 'GET' && p === '/api/animes') {
        const result = store.listAnimes({
          pack: url.searchParams.get('pack') ?? 'all',
          page: url.searchParams.get('page') ?? 1,
          pageSize: url.searchParams.get('pageSize') ?? 60,
          query: url.searchParams.get('q') ?? '',
        });
        sendJson(res, 200, result);
        return;
      }

      const animeByIdMatch = p.match(/^\/api\/anime\/by-id\/(\d+)$/);
      if (req.method === 'GET' && animeByIdMatch) {
        const animeId = Number(animeByIdMatch[1]);
        const anime = store.readAnime('auto', animeId);
        if (!anime) return sendError(res, 404, 'Animation not found');
        sendJson(res, 200, anime);
        return;
      }

      const animeMatch = p.match(/^\/api\/anime\/(\d+|auto)\/(\d+)(?:\/(gif|spritesheet|export-zip))?$/);
      if (req.method === 'GET' && animeMatch) {
        const packArg = animeMatch[1];
        const animeId = Number(animeMatch[2]);
        const sub = animeMatch[3] || 'json';

        if (sub === 'json') {
          const anime = store.readAnime(packArg, animeId);
          if (!anime) return sendError(res, 404, 'Animation not found');
          sendJson(res, 200, anime);
          return;
        }

        const dir = Number(url.searchParams.get('dir') || 0);
        const action = Number(url.searchParams.get('action') || 0);
        const palName = url.searchParams.get('pal') || 'palet_00.cgp';
        const useCoord = url.searchParams.get('useCoord') !== '0';

        if (sub === 'gif') {
          const rendered = store.renderAnimeBlockFrames(packArg, animeId, { dir, action, palName, useCoord });
          if (!rendered) return sendError(res, 404, 'No decodable frames for animation');
          const gif = encodeGif(rendered.frames, rendered.width, rendered.height, { loop: 0 });
          res.writeHead(200, {
            'Content-Type': 'image/gif',
            'Content-Length': gif.length,
            'Content-Disposition': `attachment; filename="anime_${animeId}_d${dir}_a${action}.gif"`,
          });
          res.end(gif);
          return;
        }

        if (sub === 'spritesheet') {
          const rendered = store.renderAnimeBlockFrames(packArg, animeId, { dir, action, palName, useCoord });
          if (!rendered) return sendError(res, 404, 'No decodable frames for animation');
          const fw = rendered.width;
          const fh = rendered.height;
          const count = rendered.frames.length;
          const sheetW = fw * count;
          const sheetRgba = new Uint8ClampedArray(sheetW * fh * 4);
          for (let fIdx = 0; fIdx < count; fIdx++) {
            const fRgba = rendered.frames[fIdx].rgba;
            for (let y = 0; y < fh; y++) {
              const dstOff = (y * sheetW + fIdx * fw) * 4;
              const srcOff = y * fw * 4;
              sheetRgba.set(fRgba.subarray(srcOff, srcOff + fw * 4), dstOff);
            }
          }
          const png = encodePng(sheetRgba, sheetW, fh);
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Content-Length': png.length,
            'Content-Disposition': `attachment; filename="anime_${animeId}_d${dir}_a${action}_sheet_${fw}x${fh}_${count}f.png"`,
          });
          res.end(png);
          return;
        }

        if (sub === 'export-zip') {
          const anime = store.readAnime(packArg, animeId);
          if (!anime) return sendError(res, 404, 'Animation not found');
          const entries = [];
          entries.push({ name: `anime_${animeId}.json`, data: Buffer.from(JSON.stringify(anime, null, 2), 'utf8') });

          const seenGids = new Set();
          for (const blk of anime.blocks) {
            for (const f of blk.frames) {
              const key = `${f.gid}:${blk.palIdx || 0}`;
              if (seenGids.has(key)) continue;
              seenGids.add(key);
              const spr = store.renderGraphic(anime.packIdx, f.gid, {
                palName,
                palIdxOverride: blk.palIdx || 0,
              });
              if (spr) {
                const png = encodePng(spr.rgba, spr.g.w, spr.g.h);
                const suffix = blk.palIdx ? `_p${blk.palIdx}` : '';
                entries.push({ name: `frames/${f.gid}${suffix}.png`, data: png });
              }
            }
          }

          const zip = createZip(entries);
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Length': zip.length,
            'Content-Disposition': `attachment; filename="anime_${animeId}_bundle.zip"`,
          });
          res.end(zip);
          return;
        }
      }

      if (req.method === 'POST' && p === '/api/anime/import') {
        const body = await getBody(req);
        const result = await store.writeAnime({
          packIdx: Number(body.packIdx ?? 0),
          mode: body.mode === 'append' ? 'append' : 'replace',
          animeId: body.animeId != null ? Number(body.animeId) : 0,
          unk: body.unk != null ? Number(body.unk) : undefined,
          blocks: body.blocks,
          newSprites: body.newSprites || null,
        });
        onAssetsMutated?.();
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && p === '/api/anime/rename') {
        const body = await getBody(req);
        const result = await store.renameAnime({
          packIdx: Number(body.packIdx ?? 0),
          animeId: Number(body.animeId),
          newAnimeId: Number(body.newAnimeId),
          swapIfExists: Boolean(body.swapIfExists),
        });
        onAssetsMutated?.();
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'GET' && p === '/api/journal') {
        sendJson(res, 200, { items: store.getJournal() });
        return;
      }

      if (req.method === 'POST' && p === '/api/journal/undo') {
        const undone = await store.undoLast();
        onAssetsMutated?.();
        sendJson(res, 200, { undone, remaining: store.journal.length });
        return;
      }

      // ---- Cutdat & Map Store Endpoints ----
      if (req.method === 'GET' && p.startsWith('/api/cutdat/')) {
        if (!mapStore) return sendError(res, 503, 'Map store unavailable');
        const name = p.slice('/api/cutdat/'.length);
        const buf = mapStore.getCutdatRaw(name);
        if (!buf) return sendError(res, 404, 'Cutdat file not found');
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': buf.length,
          'Cache-Control': 'public, max-age=3600',
        });
        res.end(buf);
        return;
      }

      if (p === '/api/maps' || p.startsWith('/api/maps/')) {
        if (!mapStore) return sendError(res, 503, 'Map store unavailable');

        if (req.method === 'GET' && p === '/api/maps/summary') {
          sendJson(res, 200, mapStore.getSummary());
          return;
        }

        if (req.method === 'GET' && p === '/api/maps') {
          const result = mapStore.listMaps({
            page: url.searchParams.get('page') ?? 1,
            pageSize: url.searchParams.get('pageSize') ?? 80,
            query: url.searchParams.get('q') ?? '',
            kind: url.searchParams.get('kind') ?? 'ls2map',
            sort: url.searchParams.get('sort') ?? 'id',
          });
          sendJson(res, 200, result);
          return;
        }

        if (req.method === 'GET' && p === '/api/maps/journal') {
          sendJson(res, 200, { items: mapStore.getJournal() });
          return;
        }

        if (req.method === 'POST' && p === '/api/maps/journal/undo') {
          const undone = await mapStore.undoLast();
          onAssetsMutated?.();
          sendJson(res, 200, { undone, remaining: mapStore.journal.length });
          return;
        }

        if (req.method === 'POST' && p === '/api/maps/create') {
          const body = await getBody(req);
          const filename = String(body.filename || '').trim();
          const w = Number(body.w || 30);
          const h = Number(body.h || 30);
          const cells = w * h;
          const ground = new Uint16Array(cells);
          const object = new Uint16Array(cells);
          const flags = body.kind === 'extended60' ? new Uint16Array(cells) : null;
          if (body.fillGround) ground.fill(Number(body.fillGround) & 0xffff);
          if (body.fillObject) object.fill(Number(body.fillObject) & 0xffff);
          if (flags && body.fillFlags) flags.fill(Number(body.fillFlags) & 0xffff);

          const result = await mapStore.saveMap(filename, {
            overwrite: Boolean(body.overwrite),
            kind: body.kind === 'extended60' ? 'extended60' : 'classic44',
            mapId: Number(body.mapId ?? 0),
            name: String(body.name ?? ''),
            encoding: body.encoding || 'big5',
            w,
            h,
            bgGid: Number(body.bgGid ?? 0),
            param56: Number(body.param56 ?? 0),
            ground,
            object,
            flags,
          }, { mode: 'create' });
          onAssetsMutated?.();
          sendJson(res, 200, result);
          return;
        }

        if (req.method === 'POST' && p === '/api/maps/import') {
          const body = await getBody(req);
          const filename = String(body.filename || '').trim();
          const sourceType = body.sourceType || 'ls2map';
          const overwrite = Boolean(body.overwrite);
          const payload = {
            overwrite,
            mapId: body.mapId,
            name: body.name,
            encoding: body.encoding || 'auto',
            overrideMeta: Boolean(body.overrideMeta),
          };
          if (sourceType === 'json') {
            payload.json = typeof body.json === 'string' ? JSON.parse(body.json) : body.json;
          } else if (sourceType === 'client-dat') {
            if (!body.dataB64) return sendError(res, 400, 'Missing dataB64');
            payload.clientDatBuffer = Buffer.from(body.dataB64, 'base64');
          } else {
            if (!body.dataB64) return sendError(res, 400, 'Missing dataB64');
            payload.rawBuffer = Buffer.from(body.dataB64, 'base64');
          }
          const result = await mapStore.saveMap(filename, payload, { mode: overwrite ? 'import' : 'create' });
          onAssetsMutated?.();
          sendJson(res, 200, result);
          return;
        }

        if (req.method === 'POST' && p === '/api/maps/export-zip') {
          const body = await getBody(req);
          const filenames = Array.isArray(body.filenames) ? body.filenames.map(String) : [];
          const includeJson = body.includeJson !== false;
          const includeRaw = body.includeRaw !== false;
          if (!filenames.length) return sendError(res, 400, 'No filenames provided');
          if (filenames.length > 500) return sendError(res, 400, 'Too many maps for single ZIP (max 500)');

          const zipEntries = [];
          const manifest = [];
          for (const fname of filenames) {
            try {
              const raw = mapStore.readMapRaw(fname);
              if (!raw) continue;
              if (includeRaw) zipEntries.push({ name: `raw/${fname}`, data: raw });
              let parsedMeta = null;
              try {
                const parsed = parseLs2Map(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
                if (includeJson) {
                  zipEntries.push({
                    name: `json/${fname}.json`,
                    data: Buffer.from(JSON.stringify(mapToJson(parsed)), 'utf8'),
                  });
                }
                parsedMeta = {
                  filename: fname,
                  kind: parsed.kind,
                  mapId: parsed.mapId,
                  name: parsed.name,
                  encoding: parsed.encodingUsed,
                  w: parsed.w,
                  h: parsed.h,
                  size: raw.length,
                };
              } catch (err) {
                parsedMeta = { filename: fname, error: err.message, size: raw.length };
              }
              manifest.push(parsedMeta);
            } catch {}
          }
          zipEntries.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') });
          const zip = createZip(zipEntries);
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Length': zip.length,
            'Content-Disposition': 'attachment; filename="cg_maps_export.zip"',
          });
          res.end(zip);
          return;
        }

        const mapActionMatch = p.match(/^\/api\/maps\/([^/]+)\/(data|raw|json|client-dat|save)$/);
        if (mapActionMatch) {
          const filename = mapActionMatch[1];
          const action = mapActionMatch[2];

          if (req.method === 'GET' && action === 'data') {
            const encoding = url.searchParams.get('encoding') || 'auto';
            const data = mapStore.readMap(filename, { encoding });
            if (!data) return sendError(res, 404, 'Map not found');
            sendJson(res, 200, data);
            return;
          }

          if (req.method === 'GET' && action === 'raw') {
            const raw = mapStore.readMapRaw(filename);
            if (!raw) return sendError(res, 404, 'Map not found');
            const safeAscii = filename.replace(/[^\x20-\x7e]/g, '_');
            res.writeHead(200, {
              'Content-Type': 'application/octet-stream',
              'Content-Length': raw.length,
              'Content-Disposition': `attachment; filename="${safeAscii}"`,
            });
            res.end(raw);
            return;
          }

          if (req.method === 'GET' && action === 'json') {
            const raw = mapStore.readMapRaw(filename);
            if (!raw) return sendError(res, 404, 'Map not found');
            const encoding = url.searchParams.get('encoding') || 'auto';
            const parsed = parseLs2Map(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), { encoding });
            const body = Buffer.from(JSON.stringify(mapToJson(parsed), null, 2), 'utf8');
            const safeAscii = filename.replace(/[^\x20-\x7e]/g, '_');
            res.writeHead(200, {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Length': body.length,
              'Content-Disposition': `attachment; filename="${safeAscii}.json"`,
            });
            res.end(body);
            return;
          }

          if (req.method === 'GET' && action === 'client-dat') {
            const raw = mapStore.readMapRaw(filename);
            if (!raw) return sendError(res, 404, 'Map not found');
            const parsed = parseLs2Map(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
            const dat = Buffer.from(encodeClientMapDat(parsed));
            const outName = `${parsed.mapId || filename}.dat`.replace(/[^\x20-\x7e]/g, '_');
            res.writeHead(200, {
              'Content-Type': 'application/octet-stream',
              'Content-Length': dat.length,
              'Content-Disposition': `attachment; filename="${outName}"`,
            });
            res.end(dat);
            return;
          }

          if (req.method === 'POST' && action === 'save') {
            const body = await getBody(req);
            const result = await mapStore.saveMap(filename, body, { mode: 'update' });
            onAssetsMutated?.();
            sendJson(res, 200, result);
            return;
          }
        }

        const mapDelMatch = p.match(/^\/api\/maps\/([^/]+)$/);
        if (req.method === 'DELETE' && mapDelMatch) {
          const filename = mapDelMatch[1];
          const result = await mapStore.deleteMap(filename);
          onAssetsMutated?.();
          sendJson(res, 200, result);
          return;
        }
      }

      return sendError(res, 404, 'Studio API endpoint not found');
    }

    // ---- Static UI files ----
    const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
    let filePath = safePath(PUBLIC_DIR, rel);
    if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(PUBLIC_DIR, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    const content = fs.readFileSync(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': content.length,
      'Cache-Control': 'no-store',
    });
    res.end(content);
  } catch (err) {
    sendError(res, 500, err.message || 'Internal studio error');
  }
}
