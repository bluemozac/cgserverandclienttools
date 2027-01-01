import {
  parseSpritePacket,
  renderIndexedToRgba,
} from '/studio/lib/cg-codec.mjs';
import {
  parseLs2MapHeader,
  parseLs2Map,
  parseCutDat,
  computeCutSliceRect,
  mapCellToTileId,
  parseClientMapDat,
  jsonToMap,
  resizeMap,
  u16ArrayToBase64,
  base64ToU16Array,
  WARP_TILE_FLAGS,
} from '/studio/lib/ls2map-codec.mjs';

const MIN_DRAW_TILE = 1000;
const VOID_INDEX = 155;

const WARP_COLORS = {
  3:  { fill: 'rgba(64, 210, 255, 0.34)', stroke: '#1e90ff' },
  6:  { fill: 'rgba(80, 255, 140, 0.32)', stroke: '#24cc66' },
  7:  { fill: 'rgba(80, 255, 140, 0.32)', stroke: '#24cc66' },
  8:  { fill: 'rgba(80, 255, 140, 0.32)', stroke: '#24cc66' },
  9:  { fill: 'rgba(255, 224, 64, 0.34)', stroke: '#ffaa00' },
  10: { fill: 'rgba(255, 224, 64, 0.34)', stroke: '#ffaa00' },
  11: { fill: 'rgba(255, 90, 140, 0.34)', stroke: '#ff3b78' },
  13: { fill: 'rgba(255, 224, 64, 0.34)', stroke: '#ffaa00' },
};

function isGroundPrio1(tid) {
  return (tid >= 5000 && tid <= 5009) || (tid >= 7664 && tid <= 7679);
}

function mapToScreen(mx, my, ox, oy, zoom) {
  return {
    x: ox + (mx + my) * 32 * zoom,
    y: oy + (my - mx) * 24 * zoom,
  };
}

function screenToMap(sx, sy, ox, oy, zoom) {
  const fx = (sx - ox) / (32 * zoom);
  const fy = (sy - oy) / (24 * zoom);
  return {
    x: (fx - fy) * 0.5,
    y: (fx + fy) * 0.5,
  };
}

function bboxesOverlap(a, b) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

function isBehind(a, b) {
  if (b.tileEast <= 1 && b.tileSouth <= 1) {
    return (a.mx - a.my) > (b.mx - b.my);
  }
  if (a.mx > b.mx && a.my < b.my) return true;
  if (a.sx > b.sx) return (b.sy + ((48 - b.tileEast * 48) >> 1)) > a.sy;
  if (a.sx < b.sx) return (b.sy + ((48 - b.tileSouth * 48) >> 1)) > a.sy;
  return b.sy > a.sy;
}

function topoSortObjects(items) {
  const n = items.length;
  if (n <= 1) return items;
  const sortedIdx = items.map((_, i) => i).sort((ia, ib) => {
    const a = items[ia], b = items[ib];
    return (a.my - a.mx) - (b.my - b.mx) || a.mx - b.mx || ia - ib;
  });
  const rank = new Int32Array(n);
  for (let r = 0; r < n; r++) rank[sortedIdx[r]] = r;

  const adj = Array.from({ length: n }, () => []);
  const indeg = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const a = items[i];
    for (let j = i + 1; j < n; j++) {
      const b = items[j];
      if (!bboxesOverlap(a, b)) continue;
      const ab = isBehind(a, b);
      const ba = isBehind(b, a);
      if (ab && !ba) {
        adj[i].push(j);
        indeg[j]++;
      } else if (ba && !ab) {
        adj[j].push(i);
        indeg[i]++;
      }
    }
  }

  const ready = [];
  for (let i = 0; i < n; i++) if (indeg[i] === 0) ready.push(i);
  ready.sort((a, b) => rank[a] - rank[b]);

  const out = [];
  const used = new Uint8Array(n);
  while (ready.length) {
    const u = ready.shift();
    used[u] = 1;
    out.push(items[u]);
    for (const v of adj[u]) {
      if (--indeg[v] === 0) {
        let lo = 0, hi = ready.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (rank[ready[mid]] < rank[v]) lo = mid + 1;
          else hi = mid;
        }
        ready.splice(lo, 0, v);
      }
    }
  }
  if (out.length < n) {
    for (const i of sortedIdx) if (!used[i]) out.push(items[i]);
  }
  return out;
}

function u8ToBase64(u8) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode(...u8.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function initMapsModule(studio) {
  const {
    $,
    fetchJson,
    showToast,
    state: appState,
    loadPalette,
    getSharedPalette,
    getSpritePacket,
    jumpToGraphic,
    jumpToAnime,
    loadServerUsage,
  } = studio;

  const ms = {
    initialized: false,
    summary: null,
    page: 1,
    pageSize: 80,
    query: '',
    kind: 'ls2map',
    sort: 'id',
    items: [],
    total: 0,
    totalPages: 1,
    selectedFiles: new Set(),

    // Active map
    active: null, // { filename, kind, mapId, name, encoding, w, h, bgGid, param56, ground, object, flags, rawHeaderHex, cutDat, dirty, nameChanged }
    cutDat: null,
    collision: null,

    // Camera & Viewport
    cam: { x: 0, y: 0, zoom: 1 },
    hoverCell: null, // { x, y }
    selectedCell: null, // { x, y }
    spaceDown: false,
    panDrag: null,
    paintDrag: null,
    rectAnchor: null,
    rectCurrent: null,
    minimapDrag: false,

    // Tools & Views
    tool: 'pan', // 'pan' | 'brush' | 'rect' | 'fill' | 'eyedrop' | 'eraser'
    editLayer: 'ground', // 'ground' | 'object' | 'flags'
    brushVal: 0,
    showGround: true,
    showObject: true,
    showCollision: false,
    showWarp: true,
    showMarkers: false,
    showGrid: false,
    playAnim: true,
    inspTab: 'cell',
    usedTab: 'ground',

    // Undo / Redo (cell & map transforms)
    undoStack: [],
    redoStack: [],

    // Asset Caches
    tilePktCache: new Map(), // tileId -> pkt | null
    tilePktQueue: [],
    tilePktPending: new Set(),
    tilePktInFlight: 0,
    tileSprCache: new Map(), // `${palName}:${tileId}` -> { canvas, w, h, xoff, yoff, tileEast, tileSouth, flags }
    tileMetaCache: new Map(), // tileId -> meta
    animeCache: new Map(), // animeId -> anime | null
    animeFetching: new Set(),
    animeSprCache: new Map(), // `${palName}:${packIdx}:${gid}:${palIdx}` -> { canvas, w, h, xoff, yoff }

    renderRequested: false,
    animLoopStarted: false,
    importDraft: null, // { dataB64, json, sourceType, parsed }
  };

  function voidColorHex() {
    const pal = appState.palUint32;
    if (!pal) return '#0b0e14';
    const c = pal[VOID_INDEX] >>> 0;
    const r = (c >>> 16) & 0xff;
    const g = (c >>> 8) & 0xff;
    const b = c & 0xff;
    return `rgb(${r},${g},${b})`;
  }

  function requestRender() {
    ms.renderRequested = true;
  }

  // ---- Tile Packet Fetch Queue (max 8 concurrent) ----
  function enqueueTileFetch(tileId) {
    if (!tileId || tileId < MIN_DRAW_TILE) return;
    if (ms.tilePktCache.has(tileId) || ms.tilePktPending.has(tileId)) return;
    ms.tilePktPending.add(tileId);
    ms.tilePktQueue.push(tileId);
    pumpTileQueue();
  }

  function pumpTileQueue() {
    while (ms.tilePktInFlight < 8 && ms.tilePktQueue.length > 0) {
      const tid = ms.tilePktQueue.shift();
      ms.tilePktInFlight++;
      fetch(`/studio/api/graphic/by-tile/${tid}/packet`)
        .then(async (r) => {
          if (!r.ok) return null;
          const buf = new Uint8Array(await r.arrayBuffer());
          const pkt = parseSpritePacket(buf);
          if (pkt) pkt.tileId = tid;
          return pkt;
        })
        .catch(() => null)
        .then((pkt) => {
          ms.tilePktPending.delete(tid);
          if (ms.tilePktCache.size > 6000) {
            ms.tilePktCache.clear();
            ms.tileSprCache.clear();
          }
          ms.tilePktCache.set(tid, pkt);
          if (pkt) {
            ms.tileMetaCache.set(tid, {
              w: pkt.w, h: pkt.h, xoff: pkt.xoff, yoff: pkt.yoff,
              tileEast: pkt.tileEast, tileSouth: pkt.tileSouth, flags: pkt.flags,
            });
          }
          ms.tilePktInFlight--;
          pumpTileQueue();
          requestRender();
        });
    }
  }

  function getTileSprite(tileId, palUint32 = appState.palUint32, palName = appState.palName) {
    if (!tileId || tileId < MIN_DRAW_TILE) return null;
    const key = `${palName}:${tileId}`;
    if (ms.tileSprCache.has(key)) return ms.tileSprCache.get(key);
    if (!ms.tilePktCache.has(tileId)) {
      enqueueTileFetch(tileId);
      return null;
    }
    const pkt = ms.tilePktCache.get(tileId);
    if (!pkt) return null;
    const pal = pkt.innerPalette || palUint32;
    if (!pal) return null;
    const rgba = renderIndexedToRgba(pkt.pixels, pal);
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, pkt.w);
    cv.height = Math.max(1, pkt.h);
    const ctx = cv.getContext('2d');
    ctx.putImageData(new ImageData(rgba, cv.width, cv.height), 0, 0);
    const spr = {
      canvas: cv,
      w: pkt.w,
      h: pkt.h,
      xoff: pkt.xoff,
      yoff: pkt.yoff,
      tileEast: pkt.tileEast || 1,
      tileSouth: pkt.tileSouth || 1,
      flags: pkt.flags || 0,
    };
    if (ms.tileSprCache.size > 6000) ms.tileSprCache.clear();
    ms.tileSprCache.set(key, spr);
    return spr;
  }

  async function ensureTileSpriteAsync(tileId) {
    if (!tileId || tileId < MIN_DRAW_TILE) return null;
    if (!ms.tilePktCache.has(tileId)) {
      try {
        const r = await fetch(`/studio/api/graphic/by-tile/${tileId}/packet`);
        if (!r.ok) {
          ms.tilePktCache.set(tileId, null);
          return null;
        }
        const buf = new Uint8Array(await r.arrayBuffer());
        const pkt = parseSpritePacket(buf);
        ms.tilePktCache.set(tileId, pkt || null);
      } catch {
        ms.tilePktCache.set(tileId, null);
        return null;
      }
    }
    return getTileSprite(tileId);
  }

  // ---- Animation Cache for 60B Cutdat Animated Objects ----
  function enqueueAnimeFetch(animeId) {
    if (!animeId || ms.animeCache.has(animeId) || ms.animeFetching.has(animeId)) return;
    ms.animeFetching.add(animeId);
    fetchJson(`/studio/api/anime/by-id/${animeId}`)
      .then(async (anime) => {
        ms.animeCache.set(animeId, anime);
        if (anime && anime.blocks) {
          const blk = anime.blocks.find((b) => b.dir === 0 && b.action === 0) || anime.blocks[0];
          if (blk) {
            for (const f of blk.frames) {
              await ensureAnimFrameSprite(anime.packIdx, f.gid, blk.palIdx || 0);
            }
          }
        }
        requestRender();
      })
      .catch(() => {
        ms.animeCache.set(animeId, null);
      })
      .finally(() => {
        ms.animeFetching.delete(animeId);
      });
  }

  async function ensureAnimFrameSprite(packIdx, gid, palIdx = 0) {
    const key = `${appState.palName}:${packIdx}:${gid}:${palIdx}`;
    if (ms.animeSprCache.has(key)) return ms.animeSprCache.get(key);
    const pkt = await getSpritePacket(packIdx, gid);
    if (!pkt) return null;
    let pal = pkt.innerPalette || appState.palUint32;
    if (palIdx > 0) {
      const sp = await getSharedPalette(palIdx);
      if (sp) pal = sp;
    }
    if (!pal) return null;
    const rgba = renderIndexedToRgba(pkt.pixels, pal);
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, pkt.w);
    cv.height = Math.max(1, pkt.h);
    cv.getContext('2d').putImageData(new ImageData(rgba, cv.width, cv.height), 0, 0);
    const spr = { canvas: cv, w: pkt.w, h: pkt.h, xoff: pkt.xoff, yoff: pkt.yoff };
    ms.animeSprCache.set(key, spr);
    return spr;
  }

  function getAnimeFrameNow(animeId, nowMs) {
    const anime = ms.animeCache.get(animeId);
    if (anime === undefined) {
      enqueueAnimeFetch(animeId);
      return null;
    }
    if (!anime || !anime.blocks || !anime.blocks.length) return null;
    const blk = anime.blocks.find((b) => b.dir === 0 && b.action === 0) || anime.blocks[0];
    if (!blk || !blk.frames || !blk.frames.length) return null;
    const msPerFrame = Math.max(40, blk.msPerFrame || 120);
    const idx = ms.playAnim ? Math.floor(nowMs / msPerFrame) % blk.frames.length : 0;
    const f = blk.frames[idx];
    const key = `${appState.palName}:${anime.packIdx}:${f.gid}:${blk.palIdx || 0}`;
    let spr = ms.animeSprCache.get(key);
    if (!spr) {
      ensureAnimFrameSprite(anime.packIdx, f.gid, blk.palIdx || 0).then(() => requestRender());
      return null;
    }
    const coord = anime.coords ? anime.coords.find((c) => c.gid === f.gid) : null;
    return {
      spr,
      xoff: coord ? coord.xoff : spr.xoff,
      yoff: coord ? coord.yoff : spr.yoff,
      dx: f.dx || 0,
      dy: f.dy || 0,
    };
  }

  // ---- Collision Rebuild ----
  function rebuildCollision() {
    const m = ms.active;
    if (!m) { ms.collision = null; return; }
    const n = m.w * m.h;
    const col = new Uint8Array(n);
    if (m.kind === 'extended60') {
      for (let i = 0; i < n; i++) {
        if ((m.flags && (m.flags[i] & 0x0100)) || m.object[i] === 2) col[i] = 1;
      }
      ms.collision = col;
      return;
    }

    // Classic 44B collision using tileMetaCache
    for (let i = 0; i < n; i++) {
      const gv = mapCellToTileId(m.ground[i]);
      if (gv >= MIN_DRAW_TILE) {
        const meta = ms.tileMetaCache.get(gv);
        if (meta) {
          if (meta.flags === 2) col[i] = 2;
          else if (meta.flags === 0 && col[i] !== 2) col[i] = 1;
        }
      }
    }
    for (let y = 0; y < m.h; y++) {
      const row = y * m.w;
      for (let x = 0; x < m.w; x++) {
        const idx = row + x;
        const ovRaw = m.object[idx];
        if (ovRaw === 2) {
          col[idx] = 1;
          continue;
        }
        const ov = mapCellToTileId(ovRaw);
        if (ov < MIN_DRAW_TILE) continue;
        const meta = ms.tileMetaCache.get(ov);
        if (!meta || (meta.flags !== 0 && meta.flags !== 2)) continue;
        const te = Math.max(1, meta.tileEast || 1);
        const ts = Math.max(1, meta.tileSouth || 1);
        for (let dy = 0; dy < ts; dy++) {
          const cy = y - dy;
          if (cy < 0 || cy >= m.h) continue;
          for (let dx = 0; dx < te; dx++) {
            const cx = x + dx;
            if (cx < 0 || cx >= m.w) continue;
            const dst = cy * m.w + cx;
            if (meta.flags === 2) col[dst] = 2;
            else if (col[dst] !== 2) col[dst] = 1;
          }
        }
      }
    }
    ms.collision = col;
  }

  // ---- Core Isometric Renderer (used for Viewport & PNG Export) ----
  function renderMapScene(ctx, vw, vh, cam, opts = {}) {
    const m = ms.active;
    if (!m) return;
    const {
      showGround = ms.showGround,
      showObject = ms.showObject,
      showCollision = ms.showCollision,
      showWarp = ms.showWarp,
      showMarkers = ms.showMarkers,
      showGrid = ms.showGrid,
      showSelection = true,
      bgFill = voidColorHex(),
      nowMs = performance.now(),
    } = opts;

    const zoom = cam.zoom || 1;
    const c0 = mapToScreen(cam.x, cam.y, 0, 0, zoom);
    const ox = vw * 0.5 - c0.x;
    const oy = vh * 0.5 - c0.y;

    ctx.clearRect(0, 0, vw, vh);
    if (bgFill) {
      ctx.fillStyle = bgFill;
      ctx.fillRect(0, 0, vw, vh);
    }

    const corners = [
      screenToMap(0, 0, ox, oy, zoom),
      screenToMap(vw, 0, ox, oy, zoom),
      screenToMap(0, vh, ox, oy, zoom),
      screenToMap(vw, vh, ox, oy, zoom),
    ];
    const cx0 = Math.min(...corners.map((c) => c.x));
    const cx1 = Math.max(...corners.map((c) => c.x));
    const cy0 = Math.min(...corners.map((c) => c.y));
    const cy1 = Math.max(...corners.map((c) => c.y));
    const x0 = Math.max(0, Math.floor(cx0) - 5);
    const y0 = Math.max(0, Math.floor(cy0) - 5);
    const x1 = Math.min(m.w - 1, Math.ceil(cx1) + 6);
    const y1 = Math.min(m.h - 1, Math.ceil(cy1) + 6);

    ctx.imageSmoothingEnabled = zoom < 1;
    const isCutMode = m.kind === 'extended60' && Boolean(ms.cutDat);
    const cutEntries = isCutMode ? ms.cutDat.entries : null;

    if (isCutMode) {
      const flatObjs = [];
      const uprightObjs = [];
      const warpTiles = [];

      for (let my = y0; my <= y1; my++) {
        const row = my * m.w;
        for (let mx = x0; mx <= x1; mx++) {
          const idx = row + mx;
          const flLow = m.flags ? (m.flags[idx] & 0xff) : 0;
          if (showWarp && WARP_TILE_FLAGS.has(flLow)) warpTiles.push({ mx, my, flLow });

          if (showGround) {
            const gRaw = m.ground[idx];
            if (gRaw >= MIN_DRAW_TILE) {
              const e = cutEntries[gRaw - MIN_DRAW_TILE];
              if (e && e.type === 0 && e.gid > 0) {
                const spr = getTileSprite(e.gid);
                if (spr && spr.canvas) {
                  const sl = computeCutSliceRect(e, spr);
                  if (sl) {
                    const p = mapToScreen(mx, my, ox, oy, zoom);
                    const dx = Math.round(p.x + sl.dxRel * zoom);
                    const dx2 = Math.round(p.x + (sl.dxRel + sl.sw) * zoom);
                    const dy = Math.round(p.y + sl.dyRel * zoom);
                    const dy2 = Math.round(p.y + (sl.dyRel + sl.sh) * zoom);
                    const dw = dx2 - dx, dh = dy2 - dy;
                    if (dw > 0 && dh > 0 && dx + dw > 0 && dx < vw && dy + dh > 0 && dy < vh) {
                      ctx.drawImage(spr.canvas, sl.sx, sl.sy, sl.sw, sl.sh, dx, dy, dw, dh);
                    }
                  }
                }
              }
            }
          }

          if (showObject) {
            const oRaw = m.object[idx];
            if (oRaw >= MIN_DRAW_TILE) {
              const e = cutEntries[oRaw - MIN_DRAW_TILE];
              if (e && e.gid > 0) {
                if (e.type === 0) {
                  const spr = getTileSprite(e.gid);
                  if (spr && spr.canvas) {
                    const sl = computeCutSliceRect(e, spr);
                    if (sl) {
                      const p = mapToScreen(mx, my, ox, oy, zoom);
                      const dx = Math.round(p.x + sl.dxRel * zoom);
                      const dx2 = Math.round(p.x + (sl.dxRel + sl.sw) * zoom);
                      const dy = Math.round(p.y + sl.dyRel * zoom);
                      const dy2 = Math.round(p.y + (sl.dyRel + sl.sh) * zoom);
                      const dw = dx2 - dx, dh = dy2 - dy;
                      if (dw > 0 && dh > 0 && dx + dw > 0 && dx < vw && dy + dh > 0 && dy < vh) {
                        const sx = (mx + my) * 32;
                        const sy = (my - mx) * 24;
                        const obj = {
                          mx, my, sx, sy,
                          x0: sx + sl.dxRel, y0: sy + sl.dyRel,
                          x1: sx + sl.dxRel + sl.sw, y1: sy + sl.dyRel + sl.sh,
                          tileEast: 1, tileSouth: 1,
                          draw(c) { c.drawImage(spr.canvas, sl.sx, sl.sy, sl.sw, sl.sh, dx, dy, dw, dh); },
                        };
                        if (spr.flags === 3) flatObjs.push(obj);
                        else uprightObjs.push(obj);
                      }
                    }
                  }
                } else if (e.type === 1) {
                  const f = getAnimeFrameNow(e.gid, nowMs);
                  if (f && f.spr && f.spr.canvas) {
                    const spr = f.spr;
                    const p = mapToScreen(mx, my, ox, oy, zoom);
                    const offX = e.offX + (f.xoff || 0) + f.dx;
                    const offY = e.offY + (f.yoff || 0) + f.dy;
                    const dx = Math.round(p.x + offX * zoom);
                    const dy = Math.round(p.y + offY * zoom);
                    const dw = Math.round(spr.w * zoom);
                    const dh = Math.round(spr.h * zoom);
                    if (dw > 0 && dh > 0 && dx + dw > 0 && dx < vw && dy + dh > 0 && dy < vh) {
                      const sx = (mx + my) * 32;
                      const sy = (my - mx) * 24;
                      uprightObjs.push({
                        mx, my, sx, sy,
                        x0: sx + offX, y0: sy + offY,
                        x1: sx + offX + spr.w, y1: sy + offY + spr.h,
                        tileEast: 1, tileSouth: 1,
                        draw(c) { c.drawImage(spr.canvas, dx, dy, dw, dh); },
                      });
                    }
                  }
                }
              }
            }
          }
        }
      }

      if (showObject) {
        for (const o of flatObjs) o.draw(ctx);
      }
      if (showWarp) drawWarpDiamonds(ctx, warpTiles, ox, oy, zoom);
      if (showObject) {
        for (const item of topoSortObjects(uprightObjs)) item.draw(ctx);
      }
    } else {
      // Classic 44B rendering (or fallback when extended60 misses .cut)
      const groundPrio1 = [];
      const groundPrio5 = [];
      const flatObjs = [];
      const uprightObjs = [];

      for (let my = y0; my <= y1; my++) {
        const row = my * m.w;
        for (let mx = x0; mx <= x1; mx++) {
          const idx = row + mx;
          if (showGround) {
            const gt = mapCellToTileId(m.ground[idx]);
            if (gt >= MIN_DRAW_TILE) {
              const spr = getTileSprite(gt);
              if (spr && spr.canvas) {
                const p = mapToScreen(mx, my, ox, oy, zoom);
                const dx = Math.round(p.x + spr.xoff * zoom);
                const dy = Math.round(p.y + spr.yoff * zoom);
                const dw = Math.round(spr.w * zoom);
                const dh = Math.round(spr.h * zoom);
                if (dw > 0 && dh > 0 && dx + dw > 0 && dx < vw && dy + dh > 0 && dy < vh) {
                  const item = { spr, dx, dy, dw, dh };
                  if (isGroundPrio1(gt)) groundPrio1.push(item);
                  else groundPrio5.push(item);
                }
              }
            }
          }

          if (showObject) {
            const ot = mapCellToTileId(m.object[idx]);
            if (ot >= MIN_DRAW_TILE) {
              const spr = getTileSprite(ot);
              if (spr && spr.canvas) {
                const p = mapToScreen(mx, my, ox, oy, zoom);
                const dx = Math.round(p.x + spr.xoff * zoom);
                const dy = Math.round(p.y + spr.yoff * zoom);
                const dw = Math.round(spr.w * zoom);
                const dh = Math.round(spr.h * zoom);
                if (dw > 0 && dh > 0 && dx + dw > 0 && dx < vw && dy + dh > 0 && dy < vh) {
                  const sx = (mx + my) * 32;
                  const sy = (my - mx) * 24;
                  const obj = {
                    mx, my, sx, sy,
                    x0: sx + spr.xoff, y0: sy + spr.yoff,
                    x1: sx + spr.xoff + spr.w, y1: sy + spr.yoff + spr.h,
                    tileEast: spr.tileEast || 1,
                    tileSouth: spr.tileSouth || 1,
                    spr, dx, dy, dw, dh,
                  };
                  if (spr.flags === 3) flatObjs.push(obj);
                  else uprightObjs.push(obj);
                }
              }
            }
          }
        }
      }

      for (const g of groundPrio1) ctx.drawImage(g.spr.canvas, g.dx, g.dy, g.dw, g.dh);
      for (const g of groundPrio5) ctx.drawImage(g.spr.canvas, g.dx, g.dy, g.dw, g.dh);
      for (const o of flatObjs) ctx.drawImage(o.spr.canvas, o.dx, o.dy, o.dw, o.dh);
      if (showObject) {
        for (const item of topoSortObjects(uprightObjs)) {
          ctx.drawImage(item.spr.canvas, item.dx, item.dy, item.dw, item.dh);
        }
      }
      if (showWarp && m.flags) {
        const warpTiles = [];
        for (let my = y0; my <= y1; my++) {
          const row = my * m.w;
          for (let mx = x0; mx <= x1; mx++) {
            const flLow = m.flags[row + mx] & 0xff;
            if (WARP_TILE_FLAGS.has(flLow)) warpTiles.push({ mx, my, flLow });
          }
        }
        drawWarpDiamonds(ctx, warpTiles, ox, oy, zoom);
      }
    }

    // Overlays: Grid, Markers (<1000), Collision
    if (showGrid || showMarkers || showCollision) {
      for (let my = y0; my <= y1; my++) {
        const row = my * m.w;
        for (let mx = x0; mx <= x1; mx++) {
          const idx = row + mx;
          const p = mapToScreen(mx, my, ox, oy, zoom);
          if (showGrid) {
            ctx.strokeStyle = 'rgba(255,255,255,0.12)';
            ctx.lineWidth = 1;
            drawDiamondPath(ctx, p.x, p.y, zoom);
            ctx.stroke();
          }
          if (showCollision && ms.collision && ms.collision[idx] === 1) {
            ctx.fillStyle = 'rgba(239, 68, 68, 0.36)';
            drawDiamondPath(ctx, p.x, p.y, zoom);
            ctx.fill();
          }
          if (showMarkers) {
            const gv = m.ground[idx];
            const ov = m.object[idx];
            if ((gv > 0 && gv < MIN_DRAW_TILE) || (ov > 0 && ov < MIN_DRAW_TILE)) {
              ctx.fillStyle = ov === 2 ? 'rgba(239, 68, 68, 0.48)' : 'rgba(245, 158, 11, 0.40)';
              drawDiamondPath(ctx, p.x, p.y, zoom);
              ctx.fill();
              if (zoom >= 0.75) {
                ctx.fillStyle = '#fff';
                ctx.font = `${Math.max(9, Math.round(10 * zoom))}px Consolas, monospace`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(ov > 0 && ov < MIN_DRAW_TILE ? `O:${ov}` : `G:${gv}`, p.x, p.y);
              }
            }
          }
        }
      }
    }

    if (showSelection) {
      // Rect tool preview
      if (ms.rectAnchor && ms.rectCurrent) {
        const rx0 = Math.min(ms.rectAnchor.x, ms.rectCurrent.x);
        const rx1 = Math.max(ms.rectAnchor.x, ms.rectCurrent.x);
        const ry0 = Math.min(ms.rectAnchor.y, ms.rectCurrent.y);
        const ry1 = Math.max(ms.rectAnchor.y, ms.rectCurrent.y);
        ctx.fillStyle = 'rgba(59, 130, 246, 0.28)';
        ctx.strokeStyle = '#60a5fa';
        ctx.lineWidth = 1.5;
        for (let y = ry0; y <= ry1; y++) {
          for (let x = rx0; x <= rx1; x++) {
            const p = mapToScreen(x, y, ox, oy, zoom);
            drawDiamondPath(ctx, p.x, p.y, zoom);
            ctx.fill();
          }
        }
      }
      if (ms.selectedCell) {
        const p = mapToScreen(ms.selectedCell.x, ms.selectedCell.y, ox, oy, zoom);
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2;
        drawDiamondPath(ctx, p.x, p.y, zoom);
        ctx.stroke();
      }
      if (ms.hoverCell) {
        const p = mapToScreen(ms.hoverCell.x, ms.hoverCell.y, ox, oy, zoom);
        ctx.strokeStyle = 'rgba(80, 255, 120, 0.85)';
        ctx.lineWidth = 1.5;
        drawDiamondPath(ctx, p.x, p.y, zoom);
        ctx.stroke();
      }
    }
  }

  function drawDiamondPath(ctx, cx, cy, zoom) {
    ctx.beginPath();
    ctx.moveTo(cx, cy - 24 * zoom);
    ctx.lineTo(cx + 32 * zoom, cy);
    ctx.lineTo(cx, cy + 24 * zoom);
    ctx.lineTo(cx - 32 * zoom, cy);
    ctx.closePath();
  }

  function drawWarpDiamonds(ctx, warpTiles, ox, oy, zoom) {
    for (const w of warpTiles) {
      const p = mapToScreen(w.mx, w.my, ox, oy, zoom);
      const col = WARP_COLORS[w.flLow] || WARP_COLORS[3];
      ctx.fillStyle = col.fill;
      ctx.strokeStyle = col.stroke;
      ctx.lineWidth = 1.5;
      drawDiamondPath(ctx, p.x, p.y, zoom);
      ctx.fill();
      ctx.stroke();
    }
  }

  // ---- Minimap Renderer ----
  function renderMinimap() {
    const box = $('#map-minimap-box');
    const cv = $('#map-minimap');
    const m = ms.active;
    if (!m) {
      box.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    const mw = cv.width, mh = cv.height;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#090c12';
    ctx.fillRect(0, 0, mw, mh);

    // Map corners in unscaled iso space: x in [0, m.w-1], y in [0, m.h-1]
    // isoX = (x + y)*32 -> [0, (w+h)*32], isoY = (y - x)*24 -> [-w*24, h*24]
    const totalIsoW = Math.max(64, (m.w + m.h) * 32);
    const totalIsoH = Math.max(48, (m.w + m.h) * 24);
    const s = Math.min((mw - 8) / totalIsoW, (mh - 8) / totalIsoH);
    const ox = (mw - totalIsoW * s) * 0.5;
    const oy = (mh - totalIsoH * s) * 0.5 + m.w * 24 * s;

    const step = Math.max(1, Math.floor(Math.max(m.w, m.h) / 140));
    const dotSize = Math.max(1, Math.ceil(step * 32 * s));
    for (let y = 0; y < m.h; y += step) {
      const row = y * m.w;
      for (let x = 0; x < m.w; x += step) {
        const idx = row + x;
        const gv = m.ground[idx];
        const ov = m.object[idx];
        const fl = m.flags ? (m.flags[idx] & 0xff) : 0;
        const blk = (ms.collision && ms.collision[idx] === 1) || ov === 2;
        if (gv === 0 && ov === 0 && !blk && !WARP_TILE_FLAGS.has(fl)) continue;
        if (WARP_TILE_FLAGS.has(fl)) ctx.fillStyle = '#38bdf8';
        else if (blk) ctx.fillStyle = '#ef4444';
        else if (ov >= MIN_DRAW_TILE) ctx.fillStyle = '#f59e0b';
        else if (gv >= MIN_DRAW_TILE) ctx.fillStyle = '#4b6b53';
        else ctx.fillStyle = '#334155';
        const px = ox + (x + y) * 32 * s;
        const py = oy + (y - x) * 24 * s;
        ctx.fillRect(px, py, dotSize, dotSize);
      }
    }

    // Viewport rectangle
    const mainCv = $('#map-canvas');
    if (mainCv.width > 0 && mainCv.height > 0) {
      const c0 = mapToScreen(ms.cam.x, ms.cam.y, 0, 0, ms.cam.zoom);
      const camOx = mainCv.width * 0.5 - c0.x;
      const camOy = mainCv.height * 0.5 - c0.y;
      const tl = screenToMap(0, 0, camOx, camOy, ms.cam.zoom);
      const br = screenToMap(mainCv.width, mainCv.height, camOx, camOy, ms.cam.zoom);
      const center = screenToMap(mainCv.width * 0.5, mainCv.height * 0.5, camOx, camOy, ms.cam.zoom);
      const vx = ox + (center.x + center.y) * 32 * s;
      const vy = oy + (center.y - center.x) * 24 * s;
      const spanW = (mainCv.width / ms.cam.zoom) * s;
      const spanH = (mainCv.height / ms.cam.zoom) * s;
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1;
      ctx.strokeRect(vx - spanW * 0.5, vy - spanH * 0.5, Math.max(4, spanW), Math.max(4, spanH));
      void tl; void br;
    }
  }

  function minimapClickToCam(clientX, clientY) {
    const m = ms.active;
    if (!m) return;
    const cv = $('#map-minimap');
    const rect = cv.getBoundingClientRect();
    const px = ((clientX - rect.left) / rect.width) * cv.width;
    const py = ((clientY - rect.top) / rect.height) * cv.height;
    const totalIsoW = Math.max(64, (m.w + m.h) * 32);
    const totalIsoH = Math.max(48, (m.w + m.h) * 24);
    const s = Math.min((cv.width - 8) / totalIsoW, (cv.height - 8) / totalIsoH);
    const ox = (cv.width - totalIsoW * s) * 0.5;
    const oy = (cv.height - totalIsoH * s) * 0.5 + m.w * 24 * s;
    const coord = screenToMap(px, py, ox, oy, s);
    ms.cam.x = Math.max(0, Math.min(m.w - 1, coord.x));
    ms.cam.y = Math.max(0, Math.min(m.h - 1, coord.y));
    requestRender();
  }

  // ---- Animation & Render Loop ----
  function startRenderLoop() {
    if (ms.animLoopStarted) return;
    ms.animLoopStarted = true;
    const tick = (now) => {
      if (appState.mode === 'maps' && ms.active) {
        const hasAnim = ms.playAnim && ms.cutDat && ms.cutDat.animCount > 0;
        if (ms.renderRequested || hasAnim) {
          ms.renderRequested = false;
          const wrap = $('#map-canvas-wrap');
          const cv = $('#map-canvas');
          const rw = Math.max(100, wrap.clientWidth);
          const rh = Math.max(100, wrap.clientHeight);
          if (cv.width !== rw || cv.height !== rh) {
            cv.width = rw;
            cv.height = rh;
          }
          const ctx = cv.getContext('2d');
          renderMapScene(ctx, cv.width, cv.height, ms.cam, { nowMs: now });
          renderMinimap();
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // ---- Map List & Summary ----
  async function refreshMapSummary() {
    const s = await fetchJson('/studio/api/maps/summary');
    ms.summary = s;
    const c = s.counts;
    $('#map-summary-text').innerHTML =
      `共 <b>${c.total.toLocaleString()}</b> 檔 · 經典 44B: <b>${c.classic44.toLocaleString()}</b> · ` +
      `擴展 60B: <b>${c.extended60}</b> (Cutdat ${c.hasCut}) · 損毀: <b>${c.corrupted}</b>`;
    $('#map-journal-count').textContent = s.journalCount || 0;
  }

  async function loadMapList() {
    const params = new URLSearchParams({
      page: ms.page,
      pageSize: ms.pageSize,
      q: ms.query,
      kind: ms.kind,
      sort: ms.sort,
    });
    const res = await fetchJson(`/studio/api/maps?${params}`);
    ms.items = res.items;
    ms.total = res.total;
    ms.page = res.page;
    ms.totalPages = res.totalPages;
    renderMapList();
  }

  function renderMapList() {
    const list = $('#map-list');
    list.innerHTML = '';
    $('#map-list-info').textContent = `${ms.total.toLocaleString()} 項`;
    $('#map-page-input').value = ms.page;
    $('#map-total-pages').textContent = ms.totalPages;

    for (const item of ms.items) {
      const row = document.createElement('div');
      row.className = 'map-row' +
        (ms.active && ms.active.filename === item.filename ? ' active' : '') +
        (item.kind === 'corrupted' ? ' corrupted' : '');

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = ms.selectedFiles.has(item.filename);
      cb.addEventListener('click', (e) => {
        e.stopPropagation();
        if (cb.checked) ms.selectedFiles.add(item.filename);
        else ms.selectedFiles.delete(item.filename);
        updateMapBatchBar();
      });

      const main = document.createElement('div');
      main.className = 'map-row-main';

      let badgeCls = 'classic';
      let badgeText = '44B';
      if (item.kind === 'extended60') {
        badgeCls = item.hasCut ? 'cut' : 'ext';
        badgeText = item.hasCut ? '60B+CUT' : '60B';
      } else if (item.kind === 'corrupted') {
        badgeCls = 'bad';
        badgeText = '損毀';
      } else if (item.kind === 'aux') {
        badgeCls = 'aux';
        badgeText = '輔助';
      }

      const title = item.ok
        ? `#${item.mapId} ${item.displayName || item.name || '(無名稱)'}`
        : `${item.filename}`;
      const dimText = item.w && item.h ? `${item.w}×${item.h}` : `${item.size}B`;

      main.innerHTML = `
        <div class="map-row-top">
          <span class="map-row-title" title="${title}">${title}</span>
          <span class="map-badge ${badgeCls}">${badgeText}</span>
        </div>
        <div class="map-row-sub">
          <span class="map-row-fname" title="${item.filename}">${item.filename}</span>
          <span>${dimText}</span>
        </div>
      `;

      row.appendChild(cb);
      row.appendChild(main);
      row.addEventListener('click', () => {
        if (!item.ok) {
          showToast(`無法載入 ${item.filename}：${item.error || '非 LS2MAP 地圖檔'}`, 'error');
          return;
        }
        openMap(item.filename);
      });
      list.appendChild(row);
    }
    updateMapBatchBar();
  }

  function updateMapBatchBar() {
    const n = ms.selectedFiles.size;
    $('#map-batch-bar').classList.toggle('hidden', n === 0);
    $('#map-batch-count').textContent = `已選 ${n} 張`;
  }

  // ---- Open Map ----
  async function openMap(filename, { encoding = 'auto' } = {}) {
    if (ms.active && ms.active.dirty) {
      if (!confirm(`地圖「${ms.active.filename}」有未儲存的變更，確定要切換並捨棄變更嗎？`)) return;
    }

    const data = await fetchJson(`/studio/api/maps/${encodeURIComponent(filename)}/data?encoding=${encodeURIComponent(encoding)}`);
    const ground = base64ToU16Array(data.groundB64);
    const object = base64ToU16Array(data.objectB64);
    const flags = data.flagsB64 ? base64ToU16Array(data.flagsB64) : null;

    ms.cutDat = null;
    if (data.kind === 'extended60' && data.hasCut) {
      try {
        const res = await fetch(`/studio/api/cutdat/${data.mapId}.cut`);
        if (res.ok) {
          ms.cutDat = parseCutDat(new Uint8Array(await res.arrayBuffer()));
        }
      } catch {}
    }

    ms.active = {
      filename: data.filename,
      kind: data.kind,
      mapId: data.mapId,
      name: data.name,
      displayName: data.displayName,
      paletteHint: data.paletteHint,
      encoding: data.encoding || 'big5',
      w: data.w,
      h: data.h,
      bgGid: data.bgGid || 0,
      param56: data.param56 || 0,
      rawHeaderHex: data.rawHeaderHex,
      size: data.size,
      stats: data.stats,
      cutInfo: data.cutInfo,
      ground,
      object,
      flags,
      dirty: false,
      nameChanged: false,
    };

    ms.undoStack = [];
    ms.redoStack = [];
    ms.selectedCell = { x: Math.floor(data.w / 2), y: Math.floor(data.h / 2) };
    ms.hoverCell = null;

    // Auto-select palette if map name has |N suffix
    if (data.paletteHint != null) {
      const palName = `palet_${String(data.paletteHint).padStart(2, '0')}.cgp`;
      if (appState.summary?.palettes?.includes(palName) && appState.palName !== palName) {
        appState.palName = palName;
        $('#global-palette').value = palName;
        await loadPalette(palName);
      }
    }

    if (loadServerUsage) {
      loadServerUsage($('#map-server-usage-body'), 'map', String(data.mapId));
    }

    // Batch pre-fetch tile metadata for accurate classic44 collision overlay
    if (data.kind === 'classic44' && data.stats) {
      const tileIds = [];
      for (const it of data.stats.usedGround) if (it.tileId >= MIN_DRAW_TILE && !ms.tileMetaCache.has(it.tileId)) tileIds.push(it.tileId);
      for (const it of data.stats.usedObject) if (it.tileId >= MIN_DRAW_TILE && !ms.tileMetaCache.has(it.tileId)) tileIds.push(it.tileId);
      if (tileIds.length > 0) {
        try {
          const metaRes = await fetchJson('/studio/api/graphics/tile-meta-batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tileIds }),
          });
          for (const [k, v] of Object.entries(metaRes.items || {})) {
            ms.tileMetaCache.set(Number(k), v);
          }
        } catch {}
      }
    }

    rebuildCollision();
    fitMapCamera();

    $('#map-empty-hint').classList.add('hidden');
    $('#map-inspector-empty').classList.add('hidden');
    $('#map-inspector-body').classList.remove('hidden');

    syncMapHeaderUI();
    syncCellInspector();
    syncBrushPicker();
    renderUsedAssetsList();
    renderMapList();
    updateEditLayerOptions();
    requestRender();
  }

  function fitMapCamera() {
    const m = ms.active;
    if (!m) return;
    // Find non-empty bounding box so sparse maps center on actual content
    let minX = m.w, minY = m.h, maxX = -1, maxY = -1;
    for (let y = 0; y < m.h; y++) {
      const row = y * m.w;
      for (let x = 0; x < m.w; x++) {
        const i = row + x;
        if (m.ground[i] !== 0 || m.object[i] !== 0) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX >= minX) {
      ms.cam.x = (minX + maxX) * 0.5;
      ms.cam.y = (minY + maxY) * 0.5;
    } else {
      ms.cam.x = m.w * 0.5;
      ms.cam.y = m.h * 0.5;
    }
    const span = Math.max(10, Math.max(maxX - minX + 1, maxY - minY + 1, m.w <= 60 ? m.w : 40));
    const wrap = $('#map-canvas-wrap');
    const vw = wrap.clientWidth || 800;
    ms.cam.zoom = span <= 35 ? 1 : Math.max(0.25, Math.min(1, vw / (span * 64)));
    $('#map-zoom-label').textContent = `${Math.round(ms.cam.zoom * 100)}%`;
    requestRender();
  }

  function setDirty(flag) {
    if (!ms.active) return;
    ms.active.dirty = flag;
    $('#map-dirty-badge').classList.toggle('hidden', !flag);
    $('#btn-map-save').disabled = !flag;
  }

  function updateEditLayerOptions() {
    const sel = $('#map-edit-layer');
    const flagsOpt = sel.querySelector('option[value="flags"]');
    const isExt = ms.active && ms.active.kind === 'extended60';
    if (flagsOpt) flagsOpt.disabled = !isExt;
    if (!isExt && ms.editLayer === 'flags') {
      ms.editLayer = 'ground';
      sel.value = 'ground';
    }
  }

  function syncMapHeaderUI() {
    const m = ms.active;
    const hasMap = Boolean(m);
    $('#btn-map-save').disabled = !hasMap || !m.dirty;
    $('#btn-map-export-png').disabled = !hasMap;
    $('#btn-map-export-raw').disabled = !hasMap;
    $('#btn-map-export-json').disabled = !hasMap;
    $('#btn-map-export-dat').disabled = !hasMap;
    $('#btn-map-delete').disabled = !hasMap;
    if (!m) return;

    const tag = m.kind === 'extended60' ? (ms.cutDat ? '60B+CUT' : '60B') : '44B';
    $('#map-active-name').textContent = `[${tag}] #${m.mapId} ${m.name || '(無名稱)'} (${m.w}×${m.h}) — ${m.filename}`;
    $('#map-dirty-badge').classList.toggle('hidden', !m.dirty);

    $('#edit-map-id').value = m.mapId;
    $('#edit-map-kind').value = m.kind;
    $('#edit-map-name').value = m.name;
    $('#edit-map-encoding').value = m.encoding || 'big5';
    $('#edit-map-palhint').value = m.paletteHint != null ? String(m.paletteHint) : '';
    $('#edit-map-bggid').value = m.bgGid || 0;
    $('#edit-map-param56').value = m.param56 || 0;
    $('#resize-map-w').value = m.w;
    $('#resize-map-h').value = m.h;

    const st = m.stats || {};
    $('#map-tech-stats').innerHTML = `
      <span>格式: ${m.kind} (${m.layers} 層)</span>
      <span>總格數: ${(m.w * m.h).toLocaleString()}</span>
      <span>非空地板: ${(st.nonZeroGround ?? '-').toLocaleString?.() || '-'}</span>
      <span>非空物件: ${(st.nonZeroObject ?? '-').toLocaleString?.() || '-'}</span>
      <span>不可通行: ${(st.blockedCount ?? '-').toLocaleString?.() || '-'}</span>
      <span>傳送點: ${(st.warpCount ?? '-').toLocaleString?.() || '-'}</span>
      ${m.cutInfo ? `<span>Cutdat: ${m.cutInfo.cutFile} (${m.cutInfo.totalEntries} 項)</span>` : ''}
    `;
    $('#map-header-hex').textContent = (m.rawHeaderHex || '').replace(/(.{2})/g, '$1 ').trim();
  }

  // ---- Cell Inspector & Brush ----
  async function drawMiniRawPreview(canvas, rawVal, isObject = false) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!rawVal || rawVal < MIN_DRAW_TILE) return;

    const m = ms.active;
    if (m && m.kind === 'extended60' && ms.cutDat) {
      const e = ms.cutDat.entries[rawVal - MIN_DRAW_TILE];
      if (!e) return;
      if (e.type === 0 && e.gid > 0) {
        const spr = await ensureTileSpriteAsync(e.gid);
        if (!spr) return;
        const sl = computeCutSliceRect(e, spr);
        if (!sl) return;
        const sc = Math.min((canvas.width - 4) / sl.sw, (canvas.height - 4) / sl.sh, 1);
        const dw = sl.sw * sc, dh = sl.sh * sc;
        ctx.drawImage(spr.canvas, sl.sx, sl.sy, sl.sw, sl.sh, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
      } else if (e.type === 1 && e.gid > 0) {
        const f = getAnimeFrameNow(e.gid, performance.now());
        if (f && f.spr) {
          const sc = Math.min((canvas.width - 4) / f.spr.w, (canvas.height - 4) / f.spr.h, 1);
          const dw = f.spr.w * sc, dh = f.spr.h * sc;
          ctx.drawImage(f.spr.canvas, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
        }
      }
      return;
    }

    const tid = mapCellToTileId(rawVal);
    const spr = await ensureTileSpriteAsync(tid);
    if (!spr) return;
    const sc = Math.min((canvas.width - 4) / spr.w, (canvas.height - 4) / spr.h, 1);
    const dw = spr.w * sc, dh = spr.h * sc;
    ctx.drawImage(spr.canvas, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
    void isObject;
  }

  function describeRawCell(rawVal) {
    if (!rawVal) return '0 (空白)';
    if (rawVal < MIN_DRAW_TILE) return rawVal === 2 ? '2 (隱形阻擋)' : `${rawVal} (編輯標記)`;
    const m = ms.active;
    if (m && m.kind === 'extended60' && ms.cutDat) {
      const e = ms.cutDat.entries[rawVal - MIN_DRAW_TILE];
      if (!e) return `Cut #${rawVal - MIN_DRAW_TILE} (無效)`;
      return e.type === 1 ? `Cut #${e.index} → 動畫 #${e.gid}` : `Cut #${e.index} → 圖塊 #${e.gid} (${e.srcW}×${e.srcH})`;
    }
    return `Tile ID #${mapCellToTileId(rawVal)}`;
  }

  function syncCellInspector() {
    const m = ms.active;
    const cell = ms.selectedCell;
    if (!m || !cell) return;
    const idx = cell.y * m.w + cell.x;
    const gv = m.ground[idx];
    const ov = m.object[idx];
    const fv = m.flags ? m.flags[idx] : 0;

    $('#map-cell-coord').textContent = `(${cell.x}, ${cell.y})`;
    $('#cell-g-val').value = gv;
    $('#cell-g-info').textContent = describeRawCell(gv);
    $('#cell-o-val').value = ov;
    $('#cell-o-info').textContent = describeRawCell(ov);

    const flagsWrap = $('#cell-flags-wrap');
    flagsWrap.classList.toggle('hidden', m.kind !== 'extended60');
    if (m.flags) {
      $('#cell-f-val').value = fv;
      $('#cell-f-blocked').checked = Boolean(fv & 0x0100);
      $('#cell-f-warp').value = WARP_TILE_FLAGS.has(fv & 0xff) || (fv & 0xff) === 2 ? String(fv & 0xff) : '0';
    }

    drawMiniRawPreview($('#cell-g-preview'), gv, false);
    drawMiniRawPreview($('#cell-o-preview'), ov, true);
  }

  function updateBrushPreview() {
    $('#map-brush-val').value = ms.brushVal;
    if (ms.editLayer === 'flags') {
      $('#brush-info').textContent = `Flags: 0x${ms.brushVal.toString(16).toUpperCase()} (${ms.brushVal})`;
      const ctx = $('#brush-preview').getContext('2d');
      ctx.clearRect(0, 0, 56, 56);
    } else {
      $('#brush-info').textContent = describeRawCell(ms.brushVal);
      drawMiniRawPreview($('#brush-preview'), ms.brushVal, ms.editLayer === 'object');
    }
  }

  function syncBrushPicker() {
    const grid = $('#brush-picker-grid');
    grid.innerHTML = '';
    const m = ms.active;
    if (!m) return;

    if (m.kind === 'extended60' && ms.cutDat) {
      const entries = ms.cutDat.entries.slice(0, 120);
      for (const e of entries) {
        const btn = document.createElement('button');
        btn.className = 'brush-tile-btn' + (ms.brushVal === e.cellValue ? ' active' : '');
        const cv = document.createElement('canvas');
        cv.width = 48; cv.height = 38;
        btn.appendChild(cv);
        const lbl = document.createElement('span');
        lbl.textContent = e.type === 1 ? `A:${e.cellValue}` : `${e.cellValue}`;
        btn.appendChild(lbl);
        btn.title = describeRawCell(e.cellValue);
        drawMiniRawPreview(cv, e.cellValue, e.type === 1);
        btn.addEventListener('click', () => {
          ms.brushVal = e.cellValue;
          if (ms.tool === 'pan' || ms.tool === 'eraser') setTool('brush');
          updateBrushPreview();
        });
        grid.appendChild(btn);
      }
      return;
    }

    // Classic 44B: show top used tiles of active map for fast painting
    const src = ms.editLayer === 'object' ? (m.stats?.usedObject || []) : (m.stats?.usedGround || []);
    const list = src.filter((x) => x.raw >= MIN_DRAW_TILE).slice(0, 60);
    for (const it of list) {
      const btn = document.createElement('button');
      btn.className = 'brush-tile-btn' + (ms.brushVal === it.raw ? ' active' : '');
      const cv = document.createElement('canvas');
      cv.width = 48; cv.height = 38;
      btn.appendChild(cv);
      const lbl = document.createElement('span');
      lbl.textContent = `${it.raw}`;
      btn.appendChild(lbl);
      btn.title = `Raw ${it.raw} -> Tile #${it.tileId} (使用 ${it.count} 次)`;
      drawMiniRawPreview(cv, it.raw);
      btn.addEventListener('click', () => {
        ms.brushVal = it.raw;
        if (ms.tool === 'pan' || ms.tool === 'eraser') setTool('brush');
        updateBrushPreview();
      });
      grid.appendChild(btn);
    }
  }

  // ---- Used Assets List ----
  function renderUsedAssetsList() {
    const list = $('#map-used-list');
    list.innerHTML = '';
    const m = ms.active;
    if (!m || !m.stats) return;

    let items = [];
    if (ms.usedTab === 'ground') items = m.stats.usedGround || [];
    else if (ms.usedTab === 'object') items = m.stats.usedObject || [];
    else {
      items = [
        ...(m.stats.usedGround || []).filter((x) => x.cutIndex != null),
        ...(m.stats.usedObject || []).filter((x) => x.cutIndex != null || x.animeId),
      ];
    }

    const shown = items.slice(0, 150);
    for (const it of shown) {
      const row = document.createElement('div');
      row.className = 'used-asset-row';

      const cv = document.createElement('canvas');
      cv.className = 'mini-tile-cv';
      cv.width = 40; cv.height = 34;
      drawMiniRawPreview(cv, it.raw, ms.usedTab === 'object');

      const info = document.createElement('div');
      info.className = 'used-asset-info';
      const idDesc = it.animeId
        ? `Cut #${it.cutIndex} · Anime #${it.animeId}`
        : it.tileId
          ? `Raw ${it.raw} → Tile #${it.tileId}`
          : `Raw ${it.raw}`;
      info.innerHTML = `<div class="used-asset-title">${idDesc}</div><div class="used-asset-meta">出現 ${it.count.toLocaleString()} 次</div>`;

      const useBtn = document.createElement('button');
      useBtn.className = 'btn btn-xs btn-secondary';
      useBtn.textContent = '畫筆';
      useBtn.addEventListener('click', () => {
        if (ms.usedTab === 'object') {
          ms.editLayer = 'object';
          $('#map-edit-layer').value = 'object';
        } else if (ms.usedTab === 'ground') {
          ms.editLayer = 'ground';
          $('#map-edit-layer').value = 'ground';
        }
        ms.brushVal = it.raw;
        setTool('brush');
        updateBrushPreview();
      });

      row.appendChild(cv);
      row.appendChild(info);

      if (it.animeId || it.tileId >= MIN_DRAW_TILE) {
        const jumpBtn = document.createElement('button');
        jumpBtn.className = 'btn btn-xs btn-ghost';
        jumpBtn.textContent = '查看';
        jumpBtn.addEventListener('click', () => jumpToAssetByRaw(it.raw, it));
        row.appendChild(jumpBtn);
      }
      row.appendChild(useBtn);
      list.appendChild(row);
    }
    if (items.length > shown.length) {
      const more = document.createElement('div');
      more.className = 'pack-meta';
      more.textContent = `僅顯示前 ${shown.length} / ${items.length} 項`;
      list.appendChild(more);
    }
  }

  async function jumpToAssetByRaw(rawVal, itemInfo = null) {
    if (!rawVal || rawVal < MIN_DRAW_TILE) return;
    if (itemInfo?.animeId) {
      await jumpToAnime('auto', itemInfo.animeId);
      return;
    }
    let tid = itemInfo?.tileId || 0;
    if (!tid) {
      if (ms.active?.kind === 'extended60' && ms.cutDat) {
        const e = ms.cutDat.entries[rawVal - MIN_DRAW_TILE];
        if (!e) return;
        if (e.type === 1) {
          await jumpToAnime('auto', e.gid);
          return;
        }
        tid = e.gid;
      } else {
        tid = mapCellToTileId(rawVal);
      }
    }
    if (!tid) return;
    try {
      const res = await fetchJson(`/studio/api/graphics/tile/${tid}`);
      if (res.active) {
        await jumpToGraphic(res.active.packIdx, res.active.recId);
      } else if (res.matches?.length) {
        await jumpToGraphic(res.matches[0].packIdx, res.matches[0].recId);
      } else {
        showToast(`圖庫找不到 Tile ID #${tid}`, 'error');
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ---- Canvas Editing & Undo/Redo ----
  function getLayerArray(layerName = ms.editLayer) {
    if (!ms.active) return null;
    if (layerName === 'object') return ms.active.object;
    if (layerName === 'flags') return ms.active.flags;
    return ms.active.ground;
  }

  function pushUndoOp(op) {
    ms.undoStack.push(op);
    if (ms.undoStack.length > 60) ms.undoStack.shift();
    ms.redoStack.length = 0;
    updateUndoButtons();
  }

  function updateUndoButtons() {
    $('#btn-map-undo').disabled = ms.undoStack.length === 0;
    $('#btn-map-redo').disabled = ms.redoStack.length === 0;
  }

  function applyOp(op, reverse = false) {
    const m = ms.active;
    if (!m) return;
    if (op.type === 'cells') {
      const arr = getLayerArray(op.layer);
      if (!arr) return;
      for (const ch of op.changes) {
        arr[ch.idx] = reverse ? ch.prev : ch.next;
      }
      rebuildCollision();
    } else if (op.type === 'snapshot') {
      const snap = reverse ? op.before : op.after;
      m.kind = snap.kind;
      m.mapId = snap.mapId;
      m.name = snap.name;
      m.encoding = snap.encoding;
      m.w = snap.w;
      m.h = snap.h;
      m.bgGid = snap.bgGid;
      m.param56 = snap.param56;
      m.nameChanged = snap.nameChanged;
      m.ground = new Uint16Array(snap.ground);
      m.object = new Uint16Array(snap.object);
      m.flags = snap.flags ? new Uint16Array(snap.flags) : null;
      rebuildCollision();
      syncMapHeaderUI();
      updateEditLayerOptions();
    }
    setDirty(true);
    syncCellInspector();
    requestRender();
  }

  function undoCanvas() {
    if (!ms.undoStack.length) return;
    const op = ms.undoStack.pop();
    applyOp(op, true);
    ms.redoStack.push(op);
    updateUndoButtons();
  }

  function redoCanvas() {
    if (!ms.redoStack.length) return;
    const op = ms.redoStack.pop();
    applyOp(op, false);
    ms.undoStack.push(op);
    updateUndoButtons();
  }

  function floodFill(x0, y0, newVal) {
    const m = ms.active;
    const arr = getLayerArray();
    if (!m || !arr) return;
    const startIdx = y0 * m.w + x0;
    const target = arr[startIdx];
    if (target === newVal) return;

    const changes = [];
    const visited = new Uint8Array(m.w * m.h);
    const queue = [x0, y0];
    visited[startIdx] = 1;
    let head = 0;

    while (head < queue.length && changes.length < 250000) {
      const x = queue[head++];
      const y = queue[head++];
      const idx = y * m.w + x;
      changes.push({ idx, prev: target, next: newVal });
      arr[idx] = newVal;

      const neighbors = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
      for (const [nx, ny] of neighbors) {
        if (nx < 0 || nx >= m.w || ny < 0 || ny >= m.h) continue;
        const ni = ny * m.w + nx;
        if (!visited[ni] && arr[ni] === target) {
          visited[ni] = 1;
          queue.push(nx, ny);
        }
      }
    }

    if (changes.length > 0) {
      pushUndoOp({ type: 'cells', layer: ms.editLayer, changes });
      rebuildCollision();
      setDirty(true);
      syncCellInspector();
      requestRender();
    }
  }

  function setTool(tool) {
    ms.tool = tool;
    for (const b of $('#map-tool-group').querySelectorAll('button')) {
      const active = b.dataset.tool === tool;
      b.classList.toggle('btn-primary', active);
      b.classList.toggle('btn-secondary', !active);
    }
    const cv = $('#map-canvas');
    cv.classList.toggle('painting', tool !== 'pan');
  }

  // ---- Save, Export, Import, Create, Delete ----
  async function saveActiveMap() {
    const m = ms.active;
    if (!m) return;
    try {
      const res = await fetchJson(`/studio/api/maps/${encodeURIComponent(m.filename)}/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: m.kind,
          mapId: m.mapId,
          name: m.name,
          encoding: m.encoding,
          forceEncodeName: Boolean(m.nameChanged),
          w: m.w,
          h: m.h,
          bgGid: m.bgGid,
          param56: m.param56,
          groundB64: u16ArrayToBase64(m.ground),
          objectB64: u16ArrayToBase64(m.object),
          flagsB64: m.flags ? u16ArrayToBase64(m.flags) : null,
        }),
      });
      setDirty(false);
      m.nameChanged = false;
      m.size = res.summary.size;
      await refreshMapSummary();
      await loadMapList();
      showToast(`已儲存地圖 ${m.filename} (#${res.summary.mapId})`, 'success');
    } catch (err) {
      showToast(`儲存失敗：${err.message}`, 'error');
    }
  }

  async function exportMapPng() {
    const m = ms.active;
    if (!m) return;
    const scope = $('#map-png-scope').value;
    let scale = Number($('#map-png-scale').value) || 1;
    const bg = $('#map-png-bg').value === 'transparent' ? null : voidColorHex();

    const cv = document.createElement('canvas');
    if (scope === 'viewport') {
      const mainCv = $('#map-canvas');
      cv.width = Math.max(64, Math.min(8192, Math.round(mainCv.width * scale)));
      cv.height = Math.max(64, Math.min(8192, Math.round(mainCv.height * scale)));
      const ctx = cv.getContext('2d');
      renderMapScene(ctx, cv.width, cv.height, { ...ms.cam, zoom: ms.cam.zoom * scale }, {
        bgFill: bg,
        showSelection: false,
      });
    } else {
      // Compute tight non-empty bounding box in iso space
      let minIsoX = Infinity, maxIsoX = -Infinity, minIsoY = Infinity, maxIsoY = -Infinity;
      for (let y = 0; y < m.h; y++) {
        const row = y * m.w;
        for (let x = 0; x < m.w; x++) {
          const i = row + x;
          if (m.ground[i] === 0 && m.object[i] === 0) continue;
          const ix = (x + y) * 32;
          const iy = (y - x) * 24;
          if (ix - 64 < minIsoX) minIsoX = ix - 64;
          if (ix + 64 > maxIsoX) maxIsoX = ix + 64;
          if (iy - 128 < minIsoY) minIsoY = iy - 128;
          if (iy + 48 > maxIsoY) maxIsoY = iy + 48;
        }
      }
      if (!Number.isFinite(minIsoX)) {
        minIsoX = 0; maxIsoX = (m.w + m.h) * 32;
        minIsoY = -m.w * 24; maxIsoY = m.h * 24;
      }
      const rawW = Math.max(128, maxIsoX - minIsoX);
      const rawH = Math.max(128, maxIsoY - minIsoY);
      const maxDim = Math.max(rawW * scale, rawH * scale);
      if (maxDim > 8192) {
        scale = 8192 / Math.max(rawW, rawH);
        showToast(`地圖過大，已自動調整匯出倍率為 ${scale.toFixed(2)}x 以符合 8192px 上限`, 'info');
      }
      cv.width = Math.max(64, Math.round(rawW * scale));
      cv.height = Math.max(64, Math.round(rawH * scale));
      const midIsoX = (minIsoX + maxIsoX) * 0.5;
      const midIsoY = (minIsoY + maxIsoY) * 0.5;
      const fx = midIsoX / 32;
      const fy = midIsoY / 24;
      const centerCam = { x: (fx - fy) * 0.5, y: (fx + fy) * 0.5, zoom: scale };
      const ctx = cv.getContext('2d');
      renderMapScene(ctx, cv.width, cv.height, centerCam, {
        bgFill: bg,
        showSelection: false,
      });
    }

    cv.toBlob((blob) => {
      if (!blob) return;
      downloadBlob(blob, `${m.filename}.png`);
      $('#map-png-modal').classList.add('hidden');
      showToast(`已匯出 ${m.filename}.png (${cv.width}×${cv.height})`, 'success');
    }, 'image/png');
  }

  async function refreshMapJournal() {
    const res = await fetchJson('/studio/api/maps/journal');
    const list = $('#map-journal-list');
    list.innerHTML = '';
    if (!res.items.length) {
      list.innerHTML = '<div class="pack-meta">尚無地圖異動紀錄</div>';
      return;
    }
    for (const item of res.items) {
      const el = document.createElement('div');
      el.className = 'journal-item';
      el.innerHTML = `
        <div><b>${item.description}</b></div>
        <div class="j-time">${new Date(item.ts).toLocaleString()} · ${item.type}</div>
      `;
      list.appendChild(el);
    }
  }

  // ---- Event Wiring ----
  function bindMapEvents() {
    $('#map-search-btn').addEventListener('click', () => {
      ms.query = $('#map-search').value.trim();
      ms.page = 1;
      loadMapList();
    });
    $('#map-search').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('#map-search-btn').click();
    });
    $('#map-kind-filter').addEventListener('change', (e) => {
      ms.kind = e.target.value;
      ms.page = 1;
      loadMapList();
    });
    $('#map-sort').addEventListener('change', (e) => {
      ms.sort = e.target.value;
      ms.page = 1;
      loadMapList();
    });
    $('#map-prev').addEventListener('click', () => { if (ms.page > 1) { ms.page--; loadMapList(); } });
    $('#map-next').addEventListener('click', () => { if (ms.page < ms.totalPages) { ms.page++; loadMapList(); } });
    $('#map-page-input').addEventListener('change', (e) => {
      ms.page = Math.max(1, Math.min(ms.totalPages, Number(e.target.value) || 1));
      loadMapList();
    });

    $('#map-select-page').addEventListener('click', () => {
      for (const it of ms.items) ms.selectedFiles.add(it.filename);
      renderMapList();
    });
    $('#map-clear-select').addEventListener('click', () => {
      ms.selectedFiles.clear();
      renderMapList();
    });
    $('#btn-map-batch-zip').addEventListener('click', async () => {
      if (!ms.selectedFiles.size) return;
      try {
        const res = await fetch('/studio/api/maps/export-zip', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filenames: [...ms.selectedFiles],
            includeJson: true,
            includeRaw: true,
          }),
        });
        if (!res.ok) throw new Error('ZIP 匯出失敗');
        const blob = await res.blob();
        downloadBlob(blob, 'cg_maps_export.zip');
        showToast(`已匯出 ${ms.selectedFiles.size} 張地圖 ZIP`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Toolbar actions
    $('#btn-map-save').addEventListener('click', saveActiveMap);
    $('#btn-map-export-png').addEventListener('click', () => $('#map-png-modal').classList.remove('hidden'));
    $('#btn-close-map-png').addEventListener('click', () => $('#map-png-modal').classList.add('hidden'));
    $('#btn-commit-map-png').addEventListener('click', exportMapPng);

    $('#btn-map-export-raw').addEventListener('click', () => {
      if (!ms.active) return;
      window.location.href = `/studio/api/maps/${encodeURIComponent(ms.active.filename)}/raw`;
    });
    $('#btn-map-export-json').addEventListener('click', () => {
      if (!ms.active) return;
      window.location.href = `/studio/api/maps/${encodeURIComponent(ms.active.filename)}/json`;
    });
    $('#btn-map-export-dat').addEventListener('click', () => {
      if (!ms.active) return;
      window.location.href = `/studio/api/maps/${encodeURIComponent(ms.active.filename)}/client-dat`;
    });
    $('#btn-map-delete').addEventListener('click', async () => {
      if (!ms.active) return;
      if (!confirm(`確定要刪除地圖「${ms.active.filename}」嗎？（會建立還原快照）`)) return;
      try {
        await fetchJson(`/studio/api/maps/${encodeURIComponent(ms.active.filename)}`, { method: 'DELETE' });
        showToast(`已刪除 ${ms.active.filename}`, 'success');
        ms.active = null;
        ms.cutDat = null;
        $('#map-empty-hint').classList.remove('hidden');
        $('#map-inspector-empty').classList.remove('hidden');
        $('#map-inspector-body').classList.add('hidden');
        $('#map-minimap-box').classList.add('hidden');
        syncMapHeaderUI();
        await refreshMapSummary();
        await loadMapList();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Tools & toggles
    for (const btn of $('#map-tool-group').querySelectorAll('button')) {
      btn.addEventListener('click', () => setTool(btn.dataset.tool));
    }
    $('#btn-map-undo').addEventListener('click', undoCanvas);
    $('#btn-map-redo').addEventListener('click', redoCanvas);
    $('#map-edit-layer').addEventListener('change', (e) => {
      ms.editLayer = e.target.value;
      updateBrushPreview();
      syncBrushPicker();
    });

    const bindToggle = (id, key) => {
      $(id).addEventListener('change', (e) => {
        ms[key] = e.target.checked;
        requestRender();
      });
    };
    bindToggle('#map-show-ground', 'showGround');
    bindToggle('#map-show-object', 'showObject');
    bindToggle('#map-show-collision', 'showCollision');
    bindToggle('#map-show-warp', 'showWarp');
    bindToggle('#map-show-markers', 'showMarkers');
    bindToggle('#map-show-grid', 'showGrid');
    bindToggle('#map-play-anim', 'playAnim');

    const setZoom = (z) => {
      ms.cam.zoom = Math.max(0.15, Math.min(3, z));
      $('#map-zoom-label').textContent = `${Math.round(ms.cam.zoom * 100)}%`;
      requestRender();
    };
    $('#btn-map-zoom-out').addEventListener('click', () => setZoom(ms.cam.zoom / 1.25));
    $('#btn-map-zoom-in').addEventListener('click', () => setZoom(ms.cam.zoom * 1.25));
    $('#btn-map-fit').addEventListener('click', fitMapCamera);

    // Canvas Mouse Interactions
    const cv = $('#map-canvas');
    function canvasPointToCell(clientX, clientY) {
      if (!ms.active) return null;
      const rect = cv.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const c0 = mapToScreen(ms.cam.x, ms.cam.y, 0, 0, ms.cam.zoom);
      const ox = cv.width * 0.5 - c0.x;
      const oy = cv.height * 0.5 - c0.y;
      const p = screenToMap(sx, sy, ox, oy, ms.cam.zoom);
      const x = Math.round(p.x);
      const y = Math.round(p.y);
      if (x < 0 || x >= ms.active.w || y < 0 || y >= ms.active.h) return null;
      return { x, y };
    }

    function updateStatusBar(cell) {
      const m = ms.active;
      const bar = $('#map-status-bar');
      if (!m || !cell) {
        bar.innerHTML = `<span>座標: (-, -)</span><span>縮放: ${Math.round(ms.cam.zoom * 100)}%</span>`;
        return;
      }
      const idx = cell.y * m.w + cell.x;
      const gv = m.ground[idx];
      const ov = m.object[idx];
      const fv = m.flags ? m.flags[idx] : 0;
      bar.innerHTML =
        `<span>座標: (${cell.x}, ${cell.y})</span>` +
        `<span>地板: ${describeRawCell(gv)}</span>` +
        `<span>物件: ${describeRawCell(ov)}</span>` +
        `<span>旗標: 0x${fv.toString(16).toUpperCase().padStart(4, '0')}</span>` +
        `<span>縮放: ${Math.round(ms.cam.zoom * 100)}%</span>`;
    }

    cv.addEventListener('mousedown', (e) => {
      if (!ms.active) return;
      if (e.button === 1 || ms.spaceDown || (ms.tool === 'pan' && e.button === 0)) {
        ms.panDrag = {
          clientX: e.clientX,
          clientY: e.clientY,
          camX: ms.cam.x,
          camY: ms.cam.y,
          moved: false,
        };
        cv.classList.add('panning');
        return;
      }
      if (e.button !== 0) return;
      const cell = canvasPointToCell(e.clientX, e.clientY);
      if (!cell) return;
      ms.selectedCell = cell;
      syncCellInspector();

      if (ms.tool === 'eyedrop') {
        const arr = getLayerArray();
        if (arr) {
          ms.brushVal = arr[cell.y * ms.active.w + cell.x];
          setTool('brush');
          updateBrushPreview();
        }
        return;
      }
      if (ms.tool === 'fill') {
        floodFill(cell.x, cell.y, ms.brushVal);
        return;
      }
      if (ms.tool === 'rect') {
        ms.rectAnchor = cell;
        ms.rectCurrent = cell;
        requestRender();
        return;
      }
      if (ms.tool === 'brush' || ms.tool === 'eraser') {
        const val = ms.tool === 'eraser' ? 0 : ms.brushVal;
        ms.paintDrag = {
          layer: ms.editLayer,
          val,
          seen: new Map(), // idx -> prev
        };
        const arr = getLayerArray();
        const idx = cell.y * ms.active.w + cell.x;
        if (arr && arr[idx] !== val) {
          ms.paintDrag.seen.set(idx, arr[idx]);
          arr[idx] = val;
          rebuildCollision();
          setDirty(true);
        }
        requestRender();
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (ms.minimapDrag) {
        minimapClickToCam(e.clientX, e.clientY);
        return;
      }
      if (ms.panDrag) {
        const dx = e.clientX - ms.panDrag.clientX;
        const dy = e.clientY - ms.panDrag.clientY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) ms.panDrag.moved = true;
        const dMapX = ((dx / (32 * ms.cam.zoom)) - (dy / (24 * ms.cam.zoom))) * 0.5;
        const dMapY = ((dx / (32 * ms.cam.zoom)) + (dy / (24 * ms.cam.zoom))) * 0.5;
        ms.cam.x = ms.panDrag.camX - dMapX;
        ms.cam.y = ms.panDrag.camY - dMapY;
        requestRender();
        return;
      }
      if (appState.mode !== 'maps' || !ms.active) return;
      const cell = canvasPointToCell(e.clientX, e.clientY);
      ms.hoverCell = cell;
      updateStatusBar(cell);

      if (ms.rectAnchor && cell) {
        ms.rectCurrent = cell;
        requestRender();
      } else if (ms.paintDrag && cell) {
        const arr = getLayerArray(ms.paintDrag.layer);
        const idx = cell.y * ms.active.w + cell.x;
        if (arr && !ms.paintDrag.seen.has(idx) && arr[idx] !== ms.paintDrag.val) {
          ms.paintDrag.seen.set(idx, arr[idx]);
          arr[idx] = ms.paintDrag.val;
          rebuildCollision();
          setDirty(true);
        }
        requestRender();
      } else {
        requestRender();
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (ms.minimapDrag) {
        ms.minimapDrag = false;
      }
      if (ms.panDrag) {
        cv.classList.remove('panning');
        const wasClick = !ms.panDrag.moved && ms.tool === 'pan';
        ms.panDrag = null;
        if (wasClick) {
          const cell = canvasPointToCell(e.clientX, e.clientY);
          if (cell) {
            ms.selectedCell = cell;
            syncCellInspector();
            requestRender();
          }
        }
      }
      if (ms.paintDrag) {
        const changes = [];
        for (const [idx, prev] of ms.paintDrag.seen.entries()) {
          changes.push({ idx, prev, next: ms.paintDrag.val });
        }
        if (changes.length) {
          pushUndoOp({ type: 'cells', layer: ms.paintDrag.layer, changes });
          syncCellInspector();
        }
        ms.paintDrag = null;
      }
      if (ms.rectAnchor && ms.rectCurrent && ms.active) {
        const arr = getLayerArray();
        const rx0 = Math.min(ms.rectAnchor.x, ms.rectCurrent.x);
        const rx1 = Math.max(ms.rectAnchor.x, ms.rectCurrent.x);
        const ry0 = Math.min(ms.rectAnchor.y, ms.rectCurrent.y);
        const ry1 = Math.max(ms.rectAnchor.y, ms.rectCurrent.y);
        const changes = [];
        for (let y = ry0; y <= ry1; y++) {
          for (let x = rx0; x <= rx1; x++) {
            const idx = y * ms.active.w + x;
            if (arr[idx] !== ms.brushVal) {
              changes.push({ idx, prev: arr[idx], next: ms.brushVal });
              arr[idx] = ms.brushVal;
            }
          }
        }
        if (changes.length) {
          pushUndoOp({ type: 'cells', layer: ms.editLayer, changes });
          rebuildCollision();
          setDirty(true);
          syncCellInspector();
        }
        ms.rectAnchor = null;
        ms.rectCurrent = null;
        requestRender();
      }
    });

    cv.addEventListener('wheel', (e) => {
      if (!ms.active) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setZoom(ms.cam.zoom * factor);
    }, { passive: false });

    // Minimap click/drag
    const mm = $('#map-minimap');
    mm.addEventListener('mousedown', (e) => {
      ms.minimapDrag = true;
      minimapClickToCam(e.clientX, e.clientY);
    });

    // Keyboard shortcuts for Maps tab
    window.addEventListener('keydown', (e) => {
      if (appState.mode !== 'maps') return;
      if (e.code === 'Space') ms.spaceDown = true;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undoCanvas();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redoCanvas();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveActiveMap();
      } else if (!e.ctrlKey && !e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'v') setTool('pan');
        else if (k === 'b') setTool('brush');
        else if (k === 'r') setTool('rect');
        else if (k === 'f') setTool('fill');
        else if (k === 'i') setTool('eyedrop');
        else if (k === 'e') setTool('eraser');
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') ms.spaceDown = false;
    });

    // Inspector Sub-tabs
    for (const btn of $('#map-insp-tabs').querySelectorAll('.subtab-btn')) {
      btn.addEventListener('click', () => {
        ms.inspTab = btn.dataset.mapTab;
        for (const b of $('#map-insp-tabs').querySelectorAll('.subtab-btn')) {
          b.classList.toggle('active', b.dataset.mapTab === ms.inspTab);
        }
        $('#map-pane-cell').classList.toggle('hidden', ms.inspTab !== 'cell');
        $('#map-pane-info').classList.toggle('hidden', ms.inspTab !== 'info');
        $('#map-pane-used').classList.toggle('hidden', ms.inspTab !== 'used');
      });
    }

    for (const btn of $('#map-used-filter').querySelectorAll('.subtab-btn')) {
      btn.addEventListener('click', () => {
        ms.usedTab = btn.dataset.used;
        for (const b of $('#map-used-filter').querySelectorAll('.subtab-btn')) {
          b.classList.toggle('active', b.dataset.used === ms.usedTab);
        }
        renderUsedAssetsList();
      });
    }

    // Cell apply
    $('#cell-f-blocked').addEventListener('change', (e) => {
      let v = Number($('#cell-f-val').value || 0);
      v = e.target.checked ? (v | 0x0100) : (v & ~0x0100);
      $('#cell-f-val').value = v;
    });
    $('#cell-f-warp').addEventListener('change', (e) => {
      let v = Number($('#cell-f-val').value || 0) & ~0xff;
      v |= Number(e.target.value) & 0xff;
      $('#cell-f-val').value = v;
    });

    $('#btn-cell-apply').addEventListener('click', () => {
      const m = ms.active;
      const cell = ms.selectedCell;
      if (!m || !cell) return;
      const idx = cell.y * m.w + cell.x;
      const ng = Number($('#cell-g-val').value || 0) & 0xffff;
      const no = Number($('#cell-o-val').value || 0) & 0xffff;
      const nf = Number($('#cell-f-val').value || 0) & 0xffff;

      if (m.ground[idx] !== ng) {
        pushUndoOp({ type: 'cells', layer: 'ground', changes: [{ idx, prev: m.ground[idx], next: ng }] });
        m.ground[idx] = ng;
      }
      if (m.object[idx] !== no) {
        pushUndoOp({ type: 'cells', layer: 'object', changes: [{ idx, prev: m.object[idx], next: no }] });
        m.object[idx] = no;
      }
      if (m.flags && m.flags[idx] !== nf) {
        pushUndoOp({ type: 'cells', layer: 'flags', changes: [{ idx, prev: m.flags[idx], next: nf }] });
        m.flags[idx] = nf;
      }
      rebuildCollision();
      setDirty(true);
      syncCellInspector();
      requestRender();
    });

    $('#btn-cell-g-jump').addEventListener('click', () => jumpToAssetByRaw(Number($('#cell-g-val').value)));
    $('#btn-cell-o-jump').addEventListener('click', () => jumpToAssetByRaw(Number($('#cell-o-val').value)));

    // Brush controls
    $('#map-brush-val').addEventListener('change', (e) => {
      ms.brushVal = Math.max(0, Math.min(65535, Number(e.target.value) || 0));
      updateBrushPreview();
    });
    for (const b of document.querySelectorAll('.brush-preset')) {
      b.addEventListener('click', () => {
        const layer = b.dataset.layer;
        if (layer === 'flags' && (!ms.active || ms.active.kind !== 'extended60')) {
          showToast('經典 44B 地圖無獨立旗標層，請使用物件層 2 (隱形牆)', 'error');
          return;
        }
        ms.editLayer = layer;
        $('#map-edit-layer').value = layer;
        ms.brushVal = Number(b.dataset.val);
        setTool('brush');
        updateBrushPreview();
      });
    }
    $('#brush-search-btn').addEventListener('click', async () => {
      const q = Number($('#brush-search-input').value.trim());
      if (!q) {
        syncBrushPicker();
        return;
      }
      const grid = $('#brush-picker-grid');
      grid.innerHTML = '';
      if (ms.active?.kind === 'extended60' && ms.cutDat) {
        const matches = ms.cutDat.entries.filter((e) => e.cellValue === q || e.index === q || e.gid === q).slice(0, 40);
        for (const e of matches) {
          const btn = document.createElement('button');
          btn.className = 'brush-tile-btn';
          const cv = document.createElement('canvas');
          cv.width = 48; cv.height = 38;
          btn.appendChild(cv);
          btn.insertAdjacentHTML('beforeend', `<span>${e.cellValue}</span>`);
          drawMiniRawPreview(cv, e.cellValue, e.type === 1);
          btn.addEventListener('click', () => {
            ms.brushVal = e.cellValue;
            setTool('brush');
            updateBrushPreview();
          });
          grid.appendChild(btn);
        }
        return;
      }
      // Classic 44B: search by Tile ID
      const rawVal = q >= 200000 ? q - 200000 : q;
      const btn = document.createElement('button');
      btn.className = 'brush-tile-btn';
      const cv = document.createElement('canvas');
      cv.width = 48; cv.height = 38;
      btn.appendChild(cv);
      btn.insertAdjacentHTML('beforeend', `<span>${rawVal}</span>`);
      await drawMiniRawPreview(cv, rawVal);
      btn.addEventListener('click', () => {
        ms.brushVal = rawVal;
        setTool('brush');
        updateBrushPreview();
      });
      grid.appendChild(btn);
    });

    // Header & Resize Edit
    $('#edit-map-palhint').addEventListener('change', async (e) => {
      const val = e.target.value;
      let name = $('#edit-map-name').value;
      const pipeIdx = name.lastIndexOf('|');
      const base = pipeIdx >= 0 ? name.slice(0, pipeIdx) : name;
      $('#edit-map-name').value = val === '' ? base : `${base}|${val}`;
      if (val !== '') {
        const palName = `palet_${val.padStart(2, '0')}.cgp`;
        if (appState.summary?.palettes?.includes(palName)) {
          appState.palName = palName;
          $('#global-palette').value = palName;
          await loadPalette(palName);
          requestRender();
        }
      }
    });

    function cloneActiveSnapshot() {
      const m = ms.active;
      return {
        kind: m.kind,
        mapId: m.mapId,
        name: m.name,
        encoding: m.encoding,
        w: m.w,
        h: m.h,
        bgGid: m.bgGid,
        param56: m.param56,
        nameChanged: m.nameChanged,
        ground: new Uint16Array(m.ground),
        object: new Uint16Array(m.object),
        flags: m.flags ? new Uint16Array(m.flags) : null,
      };
    }

    $('#btn-apply-map-header').addEventListener('click', () => {
      const m = ms.active;
      if (!m) return;
      const before = cloneActiveSnapshot();
      const newKind = $('#edit-map-kind').value;
      const newId = Number($('#edit-map-id').value || 0) >>> 0;
      const newName = $('#edit-map-name').value;
      const newEnc = $('#edit-map-encoding').value;
      const newBg = Number($('#edit-map-bggid').value || 0) >>> 0;
      const newParam56 = Number($('#edit-map-param56').value || 0) & 0xffff;

      m.kind = newKind;
      m.mapId = newId;
      if (newName !== m.name) m.nameChanged = true;
      m.name = newName;
      m.encoding = newEnc === 'auto' ? (m.encoding || 'big5') : newEnc;
      m.bgGid = newBg;
      m.param56 = newParam56;
      if (newKind === 'extended60' && !m.flags) {
        m.flags = new Uint16Array(m.w * m.h);
      } else if (newKind === 'classic44') {
        m.flags = null;
      }

      pushUndoOp({ type: 'snapshot', before, after: cloneActiveSnapshot() });
      rebuildCollision();
      updateEditLayerOptions();
      setDirty(true);
      syncMapHeaderUI();
      requestRender();
      showToast('已套用標頭變更（請按「儲存修改」寫入磁碟）', 'info');
    });

    $('#btn-apply-map-resize').addEventListener('click', () => {
      const m = ms.active;
      if (!m) return;
      try {
        const before = cloneActiveSnapshot();
        const nw = Number($('#resize-map-w').value);
        const nh = Number($('#resize-map-h').value);
        const ox = Number($('#resize-map-ox').value || 0);
        const oy = Number($('#resize-map-oy').value || 0);
        const fg = Number($('#resize-fill-g').value || 0);
        const fo = Number($('#resize-fill-o').value || 0);
        const resized = resizeMap(m, nw, nh, { offsetX: ox, offsetY: oy, fillGround: fg, fillObject: fo });
        m.w = resized.w;
        m.h = resized.h;
        m.ground = resized.ground;
        m.object = resized.object;
        m.flags = resized.flags;
        pushUndoOp({ type: 'snapshot', before, after: cloneActiveSnapshot() });
        rebuildCollision();
        setDirty(true);
        syncMapHeaderUI();
        fitMapCamera();
        showToast(`已調整地圖尺寸為 ${nw}×${nh}（請按「儲存修改」寫入磁碟）`, 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Import Map Modal
    $('#btn-map-import').addEventListener('click', () => $('#map-import-modal').classList.remove('hidden'));
    $('#btn-close-map-import').addEventListener('click', () => $('#map-import-modal').classList.add('hidden'));

    const drop = $('#map-import-drop');
    const fileInp = $('#map-import-file');
    drop.addEventListener('click', () => fileInp.click());
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('dragover'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('dragover');
      if (e.dataTransfer.files[0]) handleMapImportFile(e.dataTransfer.files[0]);
    });
    fileInp.addEventListener('change', (e) => {
      if (e.target.files[0]) handleMapImportFile(e.target.files[0]);
    });

    async function handleMapImportFile(file) {
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        const baseName = file.name.replace(/\.(json|dat)$/i, '');
        $('#map-imp-filename').value = baseName;

        let sourceType = 'ls2map';
        let infoHtml = '';
        if (file.name.toLowerCase().endsWith('.json') || buf[0] === 0x7b) {
          sourceType = 'json';
          const text = new TextDecoder('utf-8').decode(buf);
          const json = JSON.parse(text);
          const m = jsonToMap(json);
          ms.importDraft = { sourceType, json };
          infoHtml = `<span>格式: JSON (${m.kind})</span><span>ID: ${m.mapId}</span><span>名稱: ${m.name}</span><span>尺寸: ${m.w}×${m.h}</span>`;
        } else if (buf[0] === 0x4d && buf[1] === 0x41 && buf[2] === 0x50) {
          sourceType = 'client-dat';
          const dat = parseClientMapDat(buf);
          ms.importDraft = { sourceType, dataB64: u8ToBase64(buf) };
          infoHtml = `<span>格式: 客戶端 .dat (MAP)</span><span>尺寸: ${dat.w}×${dat.h}</span><span>可自動轉為伺服器經典 44B</span>`;
        } else {
          sourceType = 'ls2map';
          const hdr = parseLs2MapHeader(buf, buf.length, { encoding: $('#map-imp-encoding').value });
          if (!hdr.ok) throw new Error(hdr.error || '無法辨識的地圖檔');
          parseLs2Map(buf);
          ms.importDraft = { sourceType, dataB64: u8ToBase64(buf) };
          infoHtml = `<span>格式: ${hdr.kind}</span><span>ID: ${hdr.mapId}</span><span>名稱: ${hdr.name} (${hdr.encodingUsed})</span><span>尺寸: ${hdr.w}×${hdr.h}</span>`;
        }

        $('#map-imp-source-type').value = sourceType;
        $('#map-imp-preview').innerHTML = infoHtml;
        $('#btn-commit-map-import').disabled = false;
      } catch (err) {
        ms.importDraft = null;
        $('#map-imp-preview').textContent = `解析錯誤：${err.message}`;
        $('#btn-commit-map-import').disabled = true;
      }
    }

    $('#btn-commit-map-import').addEventListener('click', async () => {
      if (!ms.importDraft) return;
      try {
        const filename = $('#map-imp-filename').value.trim();
        if (!filename) throw new Error('請輸入目標檔案名稱');
        const idVal = $('#map-imp-id').value.trim();
        const nameVal = $('#map-imp-name').value.trim();
        const res = await fetchJson('/studio/api/maps/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename,
            overwrite: $('#map-imp-overwrite').checked,
            sourceType: $('#map-imp-source-type').value,
            encoding: $('#map-imp-encoding').value,
            dataB64: ms.importDraft.dataB64,
            json: ms.importDraft.json,
            overrideMeta: Boolean(idVal || nameVal),
            mapId: idVal ? Number(idVal) : undefined,
            name: nameVal || undefined,
          }),
        });
        $('#map-import-modal').classList.add('hidden');
        await refreshMapSummary();
        await loadMapList();
        await openMap(res.summary.filename);
        showToast(`已匯入地圖 ${res.summary.filename}`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Create Map Modal
    $('#btn-map-create').addEventListener('click', () => $('#map-create-modal').classList.remove('hidden'));
    $('#btn-close-map-create').addEventListener('click', () => $('#map-create-modal').classList.add('hidden'));
    $('#btn-commit-map-create').addEventListener('click', async () => {
      try {
        const filename = $('#map-new-filename').value.trim();
        if (!filename) throw new Error('請輸入檔案名稱');
        const res = await fetchJson('/studio/api/maps/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename,
            kind: $('#map-new-kind').value,
            mapId: Number($('#map-new-id').value || 0),
            name: $('#map-new-name').value,
            w: Number($('#map-new-w').value || 40),
            h: Number($('#map-new-h').value || 40),
            fillGround: Number($('#map-new-fillg').value || 0),
            encoding: $('#map-new-enc').value,
          }),
        });
        $('#map-create-modal').classList.add('hidden');
        await refreshMapSummary();
        await loadMapList();
        await openMap(res.summary.filename);
        showToast(`已建立新地圖 ${res.summary.filename}`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Map Journal / Undo Drawer
    $('#btn-map-journal').addEventListener('click', async () => {
      $('#map-journal-drawer').classList.remove('hidden');
      await refreshMapJournal();
    });
    $('#btn-close-map-journal').addEventListener('click', () => {
      $('#map-journal-drawer').classList.add('hidden');
    });
    $('#btn-map-undo-last').addEventListener('click', async () => {
      try {
        const res = await fetchJson('/studio/api/maps/journal/undo', { method: 'POST' });
        await refreshMapSummary();
        await refreshMapJournal();
        await loadMapList();
        if (ms.active && ms.active.filename === res.undone.filename) {
          ms.active.dirty = false;
          if (res.undone.existed) await openMap(res.undone.filename);
          else {
            ms.active = null;
            $('#map-empty-hint').classList.remove('hidden');
            $('#map-inspector-empty').classList.remove('hidden');
            $('#map-inspector-body').classList.add('hidden');
          }
        }
        showToast(`已復原：${res.undone.description}`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  return {
    async activate() {
      if (!ms.initialized) {
        ms.initialized = true;
        bindMapEvents();
        startRenderLoop();
        await refreshMapSummary();
        await loadMapList();
      }
      requestRender();
    },
    async openMap(filename) {
      await openMap(filename);
    },
    async openMapByIdOrName(filename, mapId) {
      if (filename) {
        try {
          await openMap(filename);
          return;
        } catch {
          // fallback to search by mapId
        }
      }
      if (mapId != null) {
        const res = await fetchJson(`/studio/api/maps?kind=all&q=${encodeURIComponent(String(mapId))}&pageSize=50`);
        const hit =
          (res.items || []).find((m) => String(m.mapId) === String(mapId)) ||
          (res.items || [])[0];
        if (hit) {
          await openMap(hit.filename);
          return;
        }
      }
      showToast(`找不到地圖 ${filename || mapId}`, 'error');
    },
    onPaletteChanged() {
      if (ms.active) {
        syncCellInspector();
        updateBrushPreview();
        syncBrushPicker();
        renderUsedAssetsList();
        requestRender();
      }
    },
  };
}
