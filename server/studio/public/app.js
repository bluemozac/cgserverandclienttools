import {
  parsePalette,
  parseSharedPalette,
  parseGraphic,
  encodeGraphic,
  parseSpritePacket,
  renderIndexedToRgba,
} from '/studio/lib/cg-codec.mjs';
import {
  quantizeRgbaToInnerPalette,
  quantizeRgbaToExternalPalette,
} from '/studio/lib/quantize.mjs';
import { initMapsModule } from '/studio/maps.js';

const DIR_LABELS = ['北 N', '東北 NE', '東 E', '東南 SE', '南 S', '西南 SW', '西 W', '西北 NW'];
const ACTION_LABELS = {
  0: '站立',
  1: '走路',
  2: '跑步',
  3: '攻擊',
  4: '防禦',
  5: '受傷',
  6: '倒地',
  7: '施法',
  8: '投擲',
  9: '點頭',
  10: '快樂',
  11: '生氣',
  12: '悲傷',
  13: '揮手',
};

const state = {
  mode: 'graphics',
  summary: null,
  palName: 'palet_00.cgp',
  palUint32: null,
  palCache: new Map(),
  sharedPalCache: new Map(),
  spriteCache: new Map(), // `${packIdx}:${recId}` -> parsed packet

  // Graphics state
  gfxPackIdx: 0,
  gfxPage: 1,
  gfxPageSize: 60,
  gfxQuery: '',
  gfxOnlyTiles: false,
  gfxNonEmpty: true,
  gfxItems: [],
  gfxTotal: 0,
  gfxTotalPages: 1,
  gfxSelectedSet: new Set(),
  gfxLastClickedIdx: -1,
  activeGraphic: null, // { rec, pkt }

  // Animations state
  animViewMode: 'grid', // 'grid' | 'stage'
  animPackFilter: 'all',
  animPage: 1,
  animPageSize: 60,
  animQuery: '',
  animItems: [],
  animTotal: 0,
  animTotalPages: 1,
  activeAnime: null,
  animDir: 0,
  animAction: 0,
  animPlaying: true,
  animFrameIdx: 0,
  animSpeed: 1,
  animZoom: 2,
  animShowAnchor: true,
  animUseCoord: true,
  animLastTick: 0,
  animAccumMs: 0,

  // Import state
  singleFileData: null, // { type: 'image'|'rd', name, w, h, rgba, rawRdBytes, encodedRdBytes, previewRgba, uniqueColors }
  batchManifestMap: new Map(),
  batchFiles: [],
  animSeqFrames: [], // [{ name, w, h, rgba }]
  animSeqTimer: null,
  animSeqIdx: 0,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function showToast(msg, type = 'info') {
  const wrap = $('#toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function u8ToBase64(u8) {
  let bin = '';
  for (let i = 0; i < u8.length; i += 8192) {
    bin += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
  }
  return btoa(bin);
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const IS_EMBEDDED = new URLSearchParams(location.search).get('embed') === '1';
if (IS_EMBEDDED) {
  document.body.classList.add('embedded');
}

function notifyParentAssetsChanged() {
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'cg-assets-changed' }, '*');
  }
}

async function fetchJson(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  const method = (opts?.method || 'GET').toUpperCase();
  if (method !== 'GET' && url.startsWith('/studio/api/')) {
    notifyParentAssetsChanged();
  }
  return data;
}

async function loadServerUsage(containerEl, type, id) {
  if (!containerEl) return;
  const cleanId = String(id || '').trim();
  if (!cleanId || cleanId === '0') {
    containerEl.innerHTML = '<div class="pack-meta">此素材無有效遊戲編號，無法反查伺服端資料</div>';
    return;
  }
  containerEl.innerHTML = '<div class="pack-meta">查詢伺服端關聯中...</div>';
  try {
    const res = await fetch(`/api/asset-usage?type=${encodeURIComponent(type)}&id=${encodeURIComponent(cleanId)}`);
    if (!res.ok) throw new Error('API 不可用');
    const data = await res.json();
    if (!data.groups || data.groups.length === 0) {
      containerEl.innerHTML = '<div class="pack-meta">目前伺服端資料表無引用此編號</div>';
      return;
    }
    containerEl.innerHTML = '';
    for (const g of data.groups) {
      const grp = document.createElement('div');
      grp.className = 'usage-group';
      const title = document.createElement('div');
      title.className = 'usage-group-title';
      title.textContent = g.label;
      grp.appendChild(title);

      const chips = document.createElement('div');
      chips.className = 'usage-chips';
      for (const item of g.items.slice(0, 24)) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'usage-chip';
        btn.title = `點擊跳轉至 DaTaTools ${g.table} #${item.id}`;
        btn.innerHTML = `<span class="chip-id">#${item.id}</span><span>${String(item.name || '').replace(/</g, '&lt;')}</span>${item.extra ? `<span class="chip-extra">${String(item.extra).replace(/</g, '&lt;')}</span>` : ''}`;
        btn.addEventListener('click', () => {
          if (window.parent && window.parent !== window) {
            window.parent.postMessage({
              type: 'cg-jump-server',
              table: g.table,
              id: item.id,
              lineIndex: item.lineIndex,
            }, '*');
          } else {
            showToast(`伺服端 ${g.table} #${item.id} ${item.name}`, 'info');
          }
        });
        chips.appendChild(btn);
      }
      if (g.items.length > 24) {
        const more = document.createElement('span');
        more.className = 'pack-meta';
        more.textContent = `...另有 ${g.items.length - 24} 筆`;
        chips.appendChild(more);
      }
      grp.appendChild(chips);
      containerEl.appendChild(grp);
    }
  } catch {
    containerEl.innerHTML = '<div class="pack-meta">未連接伺服端資料表</div>';
  }
}

async function loadPalette(name) {
  if (state.palCache.has(name)) {
    state.palUint32 = state.palCache.get(name);
    drawGlobalPalStrip();
    return state.palUint32;
  }
  const res = await fetch(`/studio/api/palettes/${encodeURIComponent(name)}`);
  if (!res.ok) throw new Error('無法載入調色盤');
  const buf = new Uint8Array(await res.arrayBuffer());
  const pal = parsePalette(buf);
  state.palCache.set(name, pal);
  state.palUint32 = pal;
  drawGlobalPalStrip();
  return pal;
}

function drawGlobalPalStrip() {
  const canvas = $('#pal-strip');
  if (!canvas || !state.palUint32) return;
  const ctx = canvas.getContext('2d');
  for (let i = 0; i < 64; i++) {
    const c = state.palUint32[i * 4];
    const r = (c >>> 16) & 0xff;
    const g = (c >>> 8) & 0xff;
    const b = c & 0xff;
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(i * 2, 0, 2, 16);
  }
}

async function getSharedPalette(palIdx) {
  if (!palIdx || palIdx <= 0) return null;
  if (state.sharedPalCache.has(palIdx)) return state.sharedPalCache.get(palIdx);
  const p = fetch(`/studio/api/shared-palette/${palIdx}`)
    .then((r) => (r.ok ? r.arrayBuffer() : null))
    .then((buf) => (buf ? parseSharedPalette(new Uint8Array(buf)) : null))
    .catch(() => null);
  state.sharedPalCache.set(palIdx, p);
  const res = await p;
  state.sharedPalCache.set(palIdx, res);
  return res;
}

async function getSpritePacket(packIdx, recId) {
  const key = `${packIdx}:${recId}`;
  if (state.spriteCache.has(key)) return state.spriteCache.get(key);
  const p = fetch(`/studio/api/graphic/${packIdx}/${recId}/packet`)
    .then(async (r) => {
      if (!r.ok) return null;
      const tileId = Number(r.headers.get('X-Tile-Id') || 0);
      const buf = new Uint8Array(await r.arrayBuffer());
      const pkt = parseSpritePacket(buf);
      if (pkt) pkt.tileId = tileId;
      return pkt;
    })
    .catch(() => null);
  state.spriteCache.set(key, p);
  const res = await p;
  if (res) {
    if (state.spriteCache.size > 4000) state.spriteCache.clear();
    state.spriteCache.set(key, res);
  } else {
    state.spriteCache.delete(key);
  }
  return res;
}

function renderPacketToCanvas(canvas, pkt, palOverride = null) {
  const pal = palOverride || pkt.innerPalette || state.palUint32;
  const rgba = renderIndexedToRgba(pkt.pixels, pal);
  canvas.width = Math.max(1, pkt.w);
  canvas.height = Math.max(1, pkt.h);
  const ctx = canvas.getContext('2d');
  const img = new ImageData(rgba, canvas.width, canvas.height);
  ctx.putImageData(img, 0, 0);
}

// ---- Initialization ----
async function refreshSummary() {
  const summary = await fetchJson('/studio/api/summary');
  state.summary = summary;
  const summaryText =
    `${summary.totalGraphics.toLocaleString()} 張圖片 · ${summary.totalAnimes.toLocaleString()} 組動畫 · ${summary.palettes.length} 組調色盤`;
  $('#summary-sub').textContent = summaryText;
  const embedSub = $('#embed-status-sub');
  if (embedSub) embedSub.textContent = `客戶端素材庫：${summaryText}`;
  $('#journal-count').textContent = summary.journalCount || 0;

  // Populate global palette select
  const palSel = $('#global-palette');
  if (palSel.options.length === 0) {
    for (const name of summary.palettes) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      if (name === state.palName) opt.selected = true;
      palSel.appendChild(opt);
    }
    if (!summary.palettes.includes(state.palName) && summary.palettes.length > 0) {
      state.palName = summary.palettes[0];
    }
  }

  // Populate pack selectors in Import modal & Animation filter
  const packSelectors = ['#imp-single-pack', '#imp-batch-pack'];
  for (const selId of packSelectors) {
    const el = $(selId);
    const prev = el.value;
    el.innerHTML = '';
    for (const p of summary.packs) {
      const opt = document.createElement('option');
      opt.value = p.packIdx;
      opt.textContent = `#${p.packIdx} ${p.label} (${p.recCount.toLocaleString()})`;
      el.appendChild(opt);
    }
    if (prev !== '') el.value = prev;
  }

  const animPackSelectors = ['#anim-pack-filter', '#imp-anim-pack', '#imp-anim-json-pack'];
  for (const selId of animPackSelectors) {
    const el = $(selId);
    const prev = el.value;
    el.innerHTML = selId === '#anim-pack-filter' ? '<option value="all">全部動畫封包</option>' : '';
    for (const p of summary.animePacks) {
      const opt = document.createElement('option');
      opt.value = p.packIdx;
      opt.textContent = `#${p.packIdx} ${p.label} (${p.count})`;
      el.appendChild(opt);
    }
    if (prev !== '') el.value = prev;
  }

  renderGraphicPackSidebar();
}

function renderGraphicPackSidebar() {
  const list = $('#gfx-pack-list');
  list.innerHTML = '';
  for (const p of state.summary.packs) {
    const btn = document.createElement('button');
    btn.className = `pack-item ${p.packIdx === state.gfxPackIdx ? 'active' : ''}`;
    btn.innerHTML = `
      <div>
        <div class="pack-name">#${p.packIdx} ${p.label}</div>
        <div class="pack-meta">${p.recCount.toLocaleString()} 項 · ${formatBytes(p.dataSize)}</div>
      </div>
    `;
    btn.addEventListener('click', () => {
      state.gfxPackIdx = p.packIdx;
      state.gfxPage = 1;
      state.gfxSelectedSet.clear();
      updateBatchBar();
      renderGraphicPackSidebar();
      loadGraphicsPage();
    });
    list.appendChild(btn);
  }
}

// ---- Graphics Browser ----
let gridObserver = null;

async function loadGraphicsPage() {
  const params = new URLSearchParams({
    pack: state.gfxPackIdx,
    page: state.gfxPage,
    pageSize: state.gfxPageSize,
    q: state.gfxQuery,
    onlyTiles: state.gfxOnlyTiles ? '1' : '0',
    nonEmpty: state.gfxNonEmpty ? '1' : '0',
  });
  const data = await fetchJson(`/studio/api/graphics?${params}`);
  state.gfxItems = data.items;
  state.gfxTotal = data.total;
  state.gfxPage = data.page;
  state.gfxTotalPages = data.totalPages;

  $('#gfx-list-info').textContent =
    `封包 #${state.gfxPackIdx} · 共 ${data.total.toLocaleString()} 筆符合 · 第 ${data.page} / ${data.totalPages} 頁`;
  $('#gfx-page-input').value = data.page;
  $('#gfx-total-pages').textContent = data.totalPages;

  renderGraphicsGrid();
}

function renderGraphicsGrid() {
  const grid = $('#gfx-grid');
  if (gridObserver) gridObserver.disconnect();
  grid.innerHTML = '';

  if (state.gfxItems.length === 0) {
    grid.innerHTML = '<div class="inspector-empty">沒有符合條件的圖片素材</div>';
    return;
  }

  gridObserver = new IntersectionObserver((entries) => {
    for (const ent of entries) {
      if (!ent.isIntersecting) continue;
      const card = ent.target;
      gridObserver.unobserve(card);
      const packIdx = Number(card.dataset.pack);
      const recId = Number(card.dataset.recid);
      const canvas = card.querySelector('canvas');
      getSpritePacket(packIdx, recId).then((pkt) => {
        if (pkt) renderPacketToCanvas(canvas, pkt);
      });
    }
  }, { root: grid, rootMargin: '180px' });

  state.gfxItems.forEach((item, idx) => {
    const card = document.createElement('div');
    const isSelected = state.gfxSelectedSet.has(item.recId);
    const isActive = state.activeGraphic &&
      state.activeGraphic.rec.packIdx === item.packIdx &&
      state.activeGraphic.rec.recId === item.recId;
    card.className = `asset-card ${isSelected ? 'selected' : ''} ${isActive ? 'active' : ''}`;
    card.dataset.pack = item.packIdx;
    card.dataset.recid = item.recId;

    card.innerHTML = `
      <input type="checkbox" class="card-check" ${isSelected ? 'checked' : ''} />
      <div class="card-thumb bg-checker"><canvas></canvas></div>
      <div class="card-meta">
        <span class="card-id">#${item.recId}</span>
        <span class="card-dims">${item.w}×${item.h}</span>
      </div>
      <div class="card-badges">
        ${item.tileId ? `<span class="mini-pill">T:${item.tileId}</span>` : ''}
      </div>
    `;

    const chk = card.querySelector('.card-check');
    chk.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.shiftKey && state.gfxLastClickedIdx >= 0) {
        const a = Math.min(state.gfxLastClickedIdx, idx);
        const b = Math.max(state.gfxLastClickedIdx, idx);
        for (let k = a; k <= b; k++) {
          const rid = state.gfxItems[k].recId;
          if (chk.checked) state.gfxSelectedSet.add(rid);
          else state.gfxSelectedSet.delete(rid);
        }
        renderGraphicsGrid();
      } else {
        if (chk.checked) state.gfxSelectedSet.add(item.recId);
        else state.gfxSelectedSet.delete(item.recId);
        card.classList.toggle('selected', chk.checked);
      }
      state.gfxLastClickedIdx = idx;
      updateBatchBar();
    });

    card.addEventListener('click', () => {
      state.gfxLastClickedIdx = idx;
      inspectGraphic(item);
      $$('#gfx-grid .asset-card').forEach((c) => c.classList.remove('active'));
      card.classList.add('active');
    });

    grid.appendChild(card);
    gridObserver.observe(card);
  });
}

function updateBatchBar() {
  const n = state.gfxSelectedSet.size;
  const bar = $('#gfx-batch-bar');
  bar.classList.toggle('hidden', n === 0);
  $('#gfx-batch-count').textContent = `已選 ${n} 項`;
}

async function inspectGraphic(rec) {
  const pkt = await getSpritePacket(rec.packIdx, rec.recId);
  state.activeGraphic = { rec, pkt };

  $('#gfx-inspector-empty').classList.add('hidden');
  $('#gfx-inspector-body').classList.remove('hidden');

  $('#insp-title').textContent = `Pack #${rec.packIdx} · Rec #${rec.recId}`;
  $('#insp-sub').textContent = state.summary.packs.find((p) => p.packIdx === rec.packIdx)?.data || '';
  $('#insp-dims').textContent = `${rec.w} × ${rec.h}`;

  $('#insp-readonly-kv').innerHTML = `
    <div class="kv-item"><span>位址 Addr</span><strong>${rec.addr}</strong></div>
    <div class="kv-item"><span>資料長度</span><strong>${formatBytes(rec.len)}</strong></div>
    <div class="kv-item"><span>RD 版本</span><strong>${pkt ? `ver=${pkt.ver}` : '-'}</strong></div>
    <div class="kv-item"><span>色盤模式</span><strong>${pkt?.innerPalette ? '內嵌 255 色' : '外部 .cgp'}</strong></div>
  `;

  $('#rename-recId').value = rec.recId;
  $('#rename-tileId').value = rec.tileId;
  $('#rename-gfx-swap').checked = false;

  $('#meta-xoff').value = rec.xoff;
  $('#meta-yoff').value = rec.yoff;
  $('#meta-tileId').value = rec.tileId;
  $('#meta-flags').value = rec.flags;
  $('#meta-tileEast').value = rec.tileEast;
  $('#meta-tileSouth').value = rec.tileSouth;

  const palPanel = $('#insp-inner-pal-panel');
  if (pkt && pkt.innerPalette) {
    palPanel.classList.remove('hidden');
    const pCanvas = $('#insp-inner-pal-canvas');
    const ctx = pCanvas.getContext('2d');
    for (let i = 0; i < 256; i++) {
      const col = i % 16;
      const row = Math.floor(i / 16);
      const c = pkt.innerPalette[i];
      if (i === 0) {
        ctx.fillStyle = '#222';
      } else {
        ctx.fillStyle = `rgb(${(c >>> 16) & 0xff},${(c >>> 8) & 0xff},${c & 0xff})`;
      }
      ctx.fillRect(col * 16, row * 4, 16, 4);
    }
  } else {
    palPanel.classList.add('hidden');
  }

  drawInspectorPreview();
  loadServerUsage($('#insp-server-usage-body'), 'tile', rec.tileId);
}

function drawInspectorPreview() {
  if (!state.activeGraphic || !state.activeGraphic.pkt) return;
  const { rec, pkt } = state.activeGraphic;
  const stage = $('#insp-stage');
  const canvas = $('#insp-canvas');
  const zoomVal = $('#insp-zoom').value;
  const showAnchor = $('#insp-show-anchor').checked;
  const showTile = $('#insp-show-tile').checked;

  const zoom = zoomVal === 'auto'
    ? Math.max(1, Math.min(4, Math.floor(190 / Math.max(1, pkt.w, pkt.h))))
    : Number(zoomVal);

  const pal = pkt.innerPalette || state.palUint32;
  const rgba = renderIndexedToRgba(pkt.pixels, pal);

  // Offscreen 1:1 sprite
  const tmp = document.createElement('canvas');
  tmp.width = pkt.w;
  tmp.height = pkt.h;
  tmp.getContext('2d').putImageData(new ImageData(rgba, pkt.w, pkt.h), 0, 0);

  const pad = showAnchor || showTile ? 36 : 0;
  canvas.width = Math.max(1, pkt.w * zoom + pad * 2);
  canvas.height = Math.max(1, pkt.h * zoom + pad * 2);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(tmp, pad, pad, pkt.w * zoom, pkt.h * zoom);

  if (showAnchor) {
    const ax = pad + (-rec.xoff) * zoom;
    const ay = pad + (-rec.yoff) * zoom;
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ax, 0);
    ctx.lineTo(ax, canvas.height);
    ctx.moveTo(0, ay);
    ctx.lineTo(canvas.width, ay);
    ctx.stroke();

    ctx.fillStyle = '#22d3ee';
    ctx.beginPath();
    ctx.arc(ax, ay, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  if (showTile) {
    const ax = pad + (-rec.xoff) * zoom;
    const ay = pad + (-rec.yoff) * zoom;
    const te = Math.max(1, rec.tileEast || 1);
    const ts = Math.max(1, rec.tileSouth || 1);
    const hw = 32 * zoom;
    const hh = 23.5 * zoom;
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax + te * hw, ay - te * hh);
    ctx.lineTo(ax + (te - ts) * hw, ay - (te + ts) * hh);
    ctx.lineTo(ax - ts * hw, ay - ts * hh);
    ctx.closePath();
    ctx.stroke();
  }

  const bg = $('#insp-bg').value;
  stage.className = `preview-stage bg-${bg}`;
}

// ---- Animations Browser & Player ----
let animListObserver = null;
let animGridObserver = null;

function setAnimViewMode(mode) {
  state.animViewMode = mode;
  const isGrid = mode === 'grid';
  $('#anim-mode-grid').className = `btn btn-sm ${isGrid ? 'btn-primary' : 'btn-secondary'}`;
  $('#anim-mode-stage').className = `btn btn-sm ${!isGrid ? 'btn-primary' : 'btn-secondary'}`;
  $('#anim-grid-wrap').classList.toggle('hidden', !isGrid);
  $('#anim-stage-panel').classList.toggle('hidden', isGrid);
  $('#anim-playback-controls').classList.toggle('hidden', isGrid);
  if (isGrid) {
    $('#anim-frame-status').textContent = '滑鼠移至縮圖可預覽動畫，點擊進入播放器';
  } else if (state.activeAnime) {
    drawAnimFrame();
  } else {
    $('#anim-frame-status').textContent = '尚未選取動畫';
  }
}

async function renderAnimThumbnail(canvas, packIdx, gid, palIdx = 0) {
  if (gid == null) return;
  const [pkt, sharedPal] = await Promise.all([
    getSpritePacket(packIdx, gid),
    palIdx > 0 ? getSharedPalette(palIdx) : Promise.resolve(null),
  ]);
  if (pkt) renderPacketToCanvas(canvas, pkt, sharedPal);
}

function attachAnimHoverPreview(el, canvas, item) {
  if (!item.previewFrames || item.previewFrames.length <= 1) return;
  let timer = null;
  let active = false;
  let frameCursor = 0;

  el.addEventListener('mouseenter', async () => {
    active = true;
    const sharedPal = item.previewPalIdx > 0 ? await getSharedPalette(item.previewPalIdx) : null;
    await Promise.all(item.previewFrames.map((gid) => getSpritePacket(item.packIdx, gid)));
    if (!active) return;

    frameCursor = 0;
    const stepMs = Math.max(80, Math.min(240, item.previewMsPerFrame || 140));
    timer = setInterval(() => {
      if (!active) return;
      frameCursor = (frameCursor + 1) % item.previewFrames.length;
      const gid = item.previewFrames[frameCursor];
      const pkt = state.spriteCache.get(`${item.packIdx}:${gid}`);
      if (pkt && !(pkt instanceof Promise)) {
        renderPacketToCanvas(canvas, pkt, sharedPal);
      }
    }, stepMs);
  });

  el.addEventListener('mouseleave', () => {
    active = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (item.previewGid != null) {
      renderAnimThumbnail(canvas, item.packIdx, item.previewGid, item.previewPalIdx);
    }
  });
}

function renderAnimGalleryGrid() {
  const grid = $('#anim-grid');
  if (animGridObserver) animGridObserver.disconnect();
  grid.innerHTML = '';

  if (!state.animItems.length) {
    grid.innerHTML = '<div class="inspector-empty">沒有符合條件的動畫素材</div>';
    return;
  }

  animGridObserver = new IntersectionObserver((entries) => {
    for (const ent of entries) {
      if (!ent.isIntersecting) continue;
      const card = ent.target;
      animGridObserver.unobserve(card);
      const packIdx = Number(card.dataset.pack);
      const gid = card.dataset.gid !== '' ? Number(card.dataset.gid) : null;
      const palIdx = Number(card.dataset.pal || 0);
      const canvas = card.querySelector('canvas');
      if (gid != null) renderAnimThumbnail(canvas, packIdx, gid, palIdx);
    }
  }, { root: grid, rootMargin: '180px' });

  for (const item of state.animItems) {
    const card = document.createElement('div');
    const isActive = state.activeAnime &&
      state.activeAnime.animeId === item.animeId &&
      state.activeAnime.packIdx === item.packIdx;
    card.className = `asset-card anim-card ${isActive ? 'active' : ''}`;
    card.dataset.pack = item.packIdx;
    card.dataset.gid = item.previewGid != null ? item.previewGid : '';
    card.dataset.pal = item.previewPalIdx || 0;

    const frameCount = item.previewFrames ? item.previewFrames.length : 0;
    card.innerHTML = `
      <div class="card-thumb bg-checker">
        <canvas></canvas>
        ${frameCount > 1 ? `<span class="anim-frames-badge">▶ ${frameCount}幀</span>` : ''}
      </div>
      <div class="card-meta">
        <span class="card-id">#${item.animeId}</span>
        <span class="card-dims">Pack ${item.packIdx}</span>
      </div>
      <div class="card-badges">
        <span class="mini-pill">${item.count} blk</span>
        ${item.hasCoord ? '<span class="mini-pill pal">Coord</span>' : ''}
      </div>
    `;

    const canvas = card.querySelector('canvas');
    attachAnimHoverPreview(card, canvas, item);

    card.addEventListener('click', async () => {
      await loadAnimeDetail(item.packIdx, item.animeId, item.previewDir, item.previewAction);
      setAnimViewMode('stage');
      $$('#anim-list .anim-item, #anim-grid .anim-card').forEach((c) => {
        c.classList.toggle(
          'active',
          Number(c.dataset.pack) === item.packIdx && Number(c.dataset.animeid || item.animeId) === item.animeId
        );
      });
    });
    card.dataset.animeid = item.animeId;

    grid.appendChild(card);
    animGridObserver.observe(card);
  }
}

async function loadAnimesPage() {
  const params = new URLSearchParams({
    pack: state.animPackFilter,
    page: state.animPage,
    pageSize: state.animPageSize,
    q: state.animQuery,
  });
  const data = await fetchJson(`/studio/api/animes?${params}`);
  state.animItems = data.items;
  state.animTotal = data.total;
  state.animPage = data.page;
  state.animTotalPages = data.totalPages;

  $('#anim-list-info').textContent = `共 ${data.total.toLocaleString()} 組動畫`;
  $('#anim-page-label').textContent = `${data.page} / ${data.totalPages}`;
  $('#anim-grid-page-label').textContent = `第 ${data.page} / ${data.totalPages} 頁（共 ${data.total.toLocaleString()} 組）`;

  const list = $('#anim-list');
  if (animListObserver) animListObserver.disconnect();
  list.innerHTML = '';

  animListObserver = new IntersectionObserver((entries) => {
    for (const ent of entries) {
      if (!ent.isIntersecting) continue;
      const el = ent.target;
      animListObserver.unobserve(el);
      const packIdx = Number(el.dataset.pack);
      const gid = el.dataset.gid !== '' ? Number(el.dataset.gid) : null;
      const palIdx = Number(el.dataset.pal || 0);
      const canvas = el.querySelector('canvas');
      if (gid != null) renderAnimThumbnail(canvas, packIdx, gid, palIdx);
    }
  }, { root: list, rootMargin: '120px' });

  for (const item of data.items) {
    const el = document.createElement('div');
    const isActive = state.activeAnime &&
      state.activeAnime.animeId === item.animeId &&
      state.activeAnime.packIdx === item.packIdx;
    el.className = `anim-item ${isActive ? 'active' : ''}`;
    el.dataset.pack = item.packIdx;
    el.dataset.animeid = item.animeId;
    el.dataset.gid = item.previewGid != null ? item.previewGid : '';
    el.dataset.pal = item.previewPalIdx || 0;

    el.innerHTML = `
      <div class="anim-item-left">
        <div class="anim-item-thumb bg-checker"><canvas></canvas></div>
        <div class="anim-item-info">
          <div class="pack-name">Anime #${item.animeId}</div>
          <div class="pack-meta">Pack #${item.packIdx} · ${item.count} blocks · unk=${item.unk}</div>
        </div>
      </div>
      ${item.hasCoord ? '<span class="mini-pill">Coord</span>' : ''}
    `;

    const thumbCanvas = el.querySelector('canvas');
    attachAnimHoverPreview(el, thumbCanvas, item);

    el.addEventListener('click', async () => {
      await loadAnimeDetail(item.packIdx, item.animeId, item.previewDir, item.previewAction);
      setAnimViewMode('stage');
      $$('#anim-list .anim-item, #anim-grid .anim-card').forEach((c) => {
        c.classList.toggle(
          'active',
          Number(c.dataset.pack) === item.packIdx && Number(c.dataset.animeid) === item.animeId
        );
      });
    });
    list.appendChild(el);
    animListObserver.observe(el);
  }

  renderAnimGalleryGrid();
}

async function loadAnimeDetail(packIdx, animeId, preferredDir = null, preferredAction = null) {
  const anime = await fetchJson(`/studio/api/anime/${packIdx}/${animeId}`);
  state.activeAnime = anime;
  state.animFrameIdx = 0;
  state.animAccumMs = 0;

  if (anime.blocks.length > 0) {
    if (
      preferredDir != null &&
      preferredAction != null &&
      anime.blocks.some((b) => b.dir === preferredDir && b.action === preferredAction)
    ) {
      state.animDir = preferredDir;
      state.animAction = preferredAction;
    } else if (!anime.blocks.some((b) => b.dir === state.animDir && b.action === state.animAction)) {
      state.animDir = anime.blocks[0].dir;
      state.animAction = anime.blocks[0].action;
    }
  }

  $('#anim-inspector-empty').classList.add('hidden');
  $('#anim-inspector-body').classList.remove('hidden');
  $('#anim-insp-title').textContent = `Anime #${anime.animeId}`;
  $('#anim-insp-sub').textContent = `Pack #${anime.packIdx} · ${anime.blocks.length} blocks · unk=${anime.unk}`;
  $('#rename-anime-id').value = anime.animeId;
  $('#rename-anime-swap').checked = false;

  renderAnimControls();
  await preloadActiveAnimeBlock();
  renderAnimTimeline();
  renderAnimBlockEditor();
  drawAnimFrame();
  loadServerUsage($('#anim-server-usage-body'), 'anime', anime.animeId);
}

function getActiveAnimeBlock() {
  if (!state.activeAnime || !state.activeAnime.blocks.length) return null;
  return (
    state.activeAnime.blocks.find((b) => b.dir === state.animDir && b.action === state.animAction) ||
    state.activeAnime.blocks.find((b) => b.dir === state.animDir && b.action === 0) ||
    state.activeAnime.blocks[0]
  );
}

function renderAnimControls() {
  const anime = state.activeAnime;
  if (!anime) return;

  const availDirs = new Set(anime.blocks.map((b) => b.dir));
  const pad = $('#anim-dir-pad');
  pad.style.gridTemplateColumns = 'repeat(3, 44px)';
  pad.innerHTML = '';
  const layout = [7, 0, 1, 6, -1, 2, 5, 4, 3];
  for (const d of layout) {
    if (d === -1) {
      const center = document.createElement('div');
      center.style.display = 'grid';
      center.style.placeItems = 'center';
      center.style.fontSize = '10px';
      center.style.color = '#64748b';
      center.textContent = '方位';
      pad.appendChild(center);
      continue;
    }
    const btn = document.createElement('button');
    const avail = availDirs.has(d);
    btn.className = `dir-btn ${avail ? 'avail' : ''} ${d === state.animDir ? 'active' : ''}`;
    btn.disabled = !avail;
    btn.textContent = DIR_LABELS[d].split(' ')[0];
    btn.title = DIR_LABELS[d];
    btn.addEventListener('click', async () => {
      state.animDir = d;
      state.animFrameIdx = 0;
      renderAnimControls();
      await preloadActiveAnimeBlock();
      renderAnimTimeline();
      renderAnimBlockEditor();
      drawAnimFrame();
    });
    pad.appendChild(btn);
  }

  const availActions = [...new Set(anime.blocks.filter((b) => b.dir === state.animDir).map((b) => b.action))].sort((a, b) => a - b);
  const pills = $('#anim-action-pills');
  pills.innerHTML = '';
  for (const act of availActions) {
    const btn = document.createElement('button');
    btn.className = `act-pill avail ${act === state.animAction ? 'active' : ''}`;
    btn.textContent = `${act}:${ACTION_LABELS[act] || '動作'}`;
    btn.addEventListener('click', async () => {
      state.animAction = act;
      state.animFrameIdx = 0;
      renderAnimControls();
      await preloadActiveAnimeBlock();
      renderAnimTimeline();
      renderAnimBlockEditor();
      drawAnimFrame();
    });
    pills.appendChild(btn);
  }
}

async function preloadActiveAnimeBlock() {
  const anime = state.activeAnime;
  const blk = getActiveAnimeBlock();
  if (!anime || !blk) return;
  const tasks = [];
  if (blk.palIdx > 0) tasks.push(getSharedPalette(blk.palIdx));
  for (const f of blk.frames) {
    tasks.push(getSpritePacket(anime.packIdx, f.gid));
  }
  await Promise.all(tasks);
}

async function renderAnimTimeline() {
  const anime = state.activeAnime;
  const blk = getActiveAnimeBlock();
  const strip = $('#anim-timeline');
  strip.innerHTML = '';
  if (!anime || !blk) return;

  const sharedPal = blk.palIdx > 0 ? await getSharedPalette(blk.palIdx) : null;
  blk.frames.forEach((f, idx) => {
    const card = document.createElement('div');
    card.className = `frame-card ${idx === state.animFrameIdx ? 'active' : ''}`;
    card.innerHTML = `
      <canvas></canvas>
      <div>#${idx} <span class="frame-gid-link" title="跳至圖片素材查看">${f.gid}</span></div>
      <div class="pack-meta">${f.dx},${f.dy}${f.trigger ? ` 🔊${f.trigger}` : ''}</div>
    `;
    const c = card.querySelector('canvas');
    getSpritePacket(anime.packIdx, f.gid).then((pkt) => {
      if (pkt) renderPacketToCanvas(c, pkt, sharedPal);
    });
    card.querySelector('.frame-gid-link').addEventListener('click', (e) => {
      e.stopPropagation();
      jumpToGraphic(anime.packIdx, f.gid);
    });
    card.addEventListener('click', () => {
      state.animPlaying = false;
      $('#anim-play-btn').textContent = '播放';
      state.animFrameIdx = idx;
      drawAnimFrame();
      updateTimelineHighlight();
    });
    strip.appendChild(card);
  });
}

function updateTimelineHighlight() {
  $$('#anim-timeline .frame-card').forEach((el, idx) => {
    el.classList.toggle('active', idx === state.animFrameIdx);
  });
}

function renderAnimBlockEditor() {
  const blk = getActiveAnimeBlock();
  const list = $('#anim-frame-editor');
  list.innerHTML = '';
  if (!blk) return;

  $('#edit-blk-mstotal').value = blk.msTotal || Math.round(blk.msPerFrame * blk.frames.length);
  $('#edit-blk-palidx').value = blk.palIdx || 0;

  blk.frames.forEach((f, idx) => {
    const row = document.createElement('div');
    row.className = 'frame-edit-row';
    row.innerHTML = `
      <input type="number" class="fe-gid" value="${f.gid}" title="Graphic Rec ID" />
      <input type="number" class="fe-dx" value="${f.dx}" title="dx" />
      <input type="number" class="fe-dy" value="${f.dy}" title="dy" />
      <input type="number" class="fe-trg" value="${f.trigger || 0}" title="trigger" />
      <button type="button" class="btn btn-sm btn-ghost fe-del" title="刪除影格">✕</button>
    `;
    row.querySelector('.fe-gid').addEventListener('change', (e) => { f.gid = Number(e.target.value) >>> 0; preloadActiveAnimeBlock().then(renderAnimTimeline); });
    row.querySelector('.fe-dx').addEventListener('change', (e) => { f.dx = Number(e.target.value) | 0; });
    row.querySelector('.fe-dy').addEventListener('change', (e) => { f.dy = Number(e.target.value) | 0; });
    row.querySelector('.fe-trg').addEventListener('change', (e) => { f.trigger = Number(e.target.value) & 0xffff; });
    row.querySelector('.fe-del').addEventListener('click', () => {
      if (blk.frames.length <= 1) return showToast('至少需保留 1 個影格', 'error');
      blk.frames.splice(idx, 1);
      state.animFrameIdx = Math.min(state.animFrameIdx, blk.frames.length - 1);
      renderAnimBlockEditor();
      renderAnimTimeline();
      drawAnimFrame();
    });
    list.appendChild(row);
  });
}

function drawAnimFrame() {
  const anime = state.activeAnime;
  const blk = getActiveAnimeBlock();
  const canvas = $('#anim-canvas');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!anime || !blk || !blk.frames.length) {
    $('#anim-frame-status').textContent = '無影格資料';
    return;
  }

  const idx = ((state.animFrameIdx % blk.frames.length) + blk.frames.length) % blk.frames.length;
  const f = blk.frames[idx];
  const pkt = state.spriteCache.get(`${anime.packIdx}:${f.gid}`);
  const sharedPal = blk.palIdx > 0 ? state.sharedPalCache.get(blk.palIdx) : null;

  const anchorX = Math.floor(canvas.width / 2);
  const anchorY = Math.floor(canvas.height * 0.72);
  const zoom = state.animZoom;

  if (state.animShowAnchor) {
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(anchorX, 0);
    ctx.lineTo(anchorX, canvas.height);
    ctx.moveTo(0, anchorY);
    ctx.lineTo(canvas.width, anchorY);
    ctx.stroke();
  }

  if (pkt && !(pkt instanceof Promise)) {
    const pal = (sharedPal && !(sharedPal instanceof Promise) ? sharedPal : null) || pkt.innerPalette || state.palUint32;
    const rgba = renderIndexedToRgba(pkt.pixels, pal);
    const tmp = document.createElement('canvas');
    tmp.width = pkt.w;
    tmp.height = pkt.h;
    tmp.getContext('2d').putImageData(new ImageData(rgba, pkt.w, pkt.h), 0, 0);

    let xoff = pkt.xoff;
    let yoff = pkt.yoff;
    if (state.animUseCoord && anime.coords) {
      const c = anime.coords.find((it) => it.gid === f.gid);
      if (c) { xoff = c.xoff; yoff = c.yoff; }
    }

    const dx = anchorX + (xoff + (f.dx || 0)) * zoom;
    const dy = anchorY + (yoff + (f.dy || 0)) * zoom;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tmp, dx, dy, pkt.w * zoom, pkt.h * zoom);
  }

  $('#anim-frame-status').textContent =
    `Dir ${blk.dir} · Act ${blk.action} · Frame ${idx + 1}/${blk.frames.length} · GID ${f.gid} · ${Math.round(blk.msPerFrame)}ms/f`;
}

function animLoop(ts) {
  if (state.mode === 'animations' && state.animViewMode === 'stage' && state.animPlaying && state.activeAnime) {
    const blk = getActiveAnimeBlock();
    if (blk && blk.frames.length > 1) {
      if (!state.animLastTick) state.animLastTick = ts;
      const dt = (ts - state.animLastTick) * state.animSpeed;
      state.animLastTick = ts;
      state.animAccumMs += dt;
      const stepMs = Math.max(20, blk.msPerFrame || 120);
      if (state.animAccumMs >= stepMs) {
        const steps = Math.floor(state.animAccumMs / stepMs);
        state.animAccumMs %= stepMs;
        state.animFrameIdx = (state.animFrameIdx + steps) % blk.frames.length;
        drawAnimFrame();
        updateTimelineHighlight();
      }
    }
  } else {
    state.animLastTick = ts;
  }
  requestAnimationFrame(animLoop);
}

async function jumpToGraphic(packIdx, recId) {
  switchMode('graphics');
  state.gfxPackIdx = packIdx;
  state.gfxQuery = String(recId);
  state.gfxPage = 1;
  $('#gfx-search').value = String(recId);
  renderGraphicPackSidebar();
  await loadGraphicsPage();
  const match = state.gfxItems.find((it) => it.recId === recId);
  if (match) inspectGraphic(match);
}

async function jumpToAnime(packIdx, animeId) {
  switchMode('animations');
  setAnimViewMode('stage');
  await loadAnimeDetail(packIdx, animeId);
}

let mapsModule = null;

function switchMode(mode) {
  state.mode = mode;
  $('#tab-graphics').classList.toggle('active', mode === 'graphics');
  $('#tab-animations').classList.toggle('active', mode === 'animations');
  $('#tab-maps').classList.toggle('active', mode === 'maps');
  $('#view-graphics').classList.toggle('hidden', mode !== 'graphics');
  $('#view-animations').classList.toggle('hidden', mode !== 'animations');
  $('#view-maps').classList.toggle('hidden', mode !== 'maps');
  if (location.hash !== `#${mode}`) {
    history.replaceState(null, '', `#${mode}`);
  }
  if (mode === 'animations') {
    setAnimViewMode(state.animViewMode);
    if (state.animItems.length === 0) loadAnimesPage();
  } else if (mode === 'maps' && mapsModule) {
    mapsModule.activate().catch((err) => showToast(err.message, 'error'));
  }
}

// ---- Import Modal Logic ----
function openImportModal(tab = 'single', preset = {}) {
  $('#import-modal').classList.remove('hidden');
  switchImportTab(tab);

  if (preset.packIdx != null) {
    $('#imp-single-pack').value = preset.packIdx;
    $('#imp-batch-pack').value = preset.packIdx;
    $('#imp-anim-pack').value = preset.packIdx;
  }
  if (preset.mode) $('#imp-single-mode').value = preset.mode;
  if (preset.recId != null) $('#imp-single-recid').value = preset.recId;
  if (preset.xoff != null) $('#imp-single-xoff').value = preset.xoff;
  if (preset.yoff != null) $('#imp-single-yoff').value = preset.yoff;
  if (preset.tileId != null) $('#imp-single-tileid').value = preset.tileId;
  if (preset.tileEast != null) $('#imp-single-te').value = preset.tileEast;
  if (preset.tileSouth != null) $('#imp-single-ts').value = preset.tileSouth;
  if (preset.flags != null) $('#imp-single-flags').value = preset.flags;
}

function switchImportTab(tab) {
  $$('[data-imp-tab]').forEach((b) => b.classList.toggle('active', b.dataset.impTab === tab));
  $('#imp-pane-single').classList.toggle('hidden', tab !== 'single');
  $('#imp-pane-batch').classList.toggle('hidden', tab !== 'batch');
  $('#imp-pane-anime').classList.toggle('hidden', tab !== 'anime');
}

function decodeImageFileToRgba(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const imgData = ctx.getImageData(0, 0, img.width, img.height);
      URL.revokeObjectURL(url);
      resolve({ name: file.name, w: img.width, h: img.height, rgba: imgData.data });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`無法讀取圖片 ${file.name}`));
    };
    img.src = url;
  });
}

function encodeImageToRd(rgba, w, h, { palMode, rle, dither, alphaThreshold }) {
  let pixels, innerPaletteBgr = null, uniqueColors = null, previewPal;
  if (palMode === 'inner') {
    const q = quantizeRgbaToInnerPalette(rgba, w, h, { alphaThreshold, dither });
    pixels = q.pixels;
    innerPaletteBgr = q.innerPaletteBgr;
    uniqueColors = q.uniqueColors;
    previewPal = q.palette;
  } else {
    const q = quantizeRgbaToExternalPalette(rgba, w, h, state.palUint32, { alphaThreshold, dither });
    pixels = q.pixels;
    previewPal = state.palUint32;
  }
  const rdBytes = encodeGraphic({ w, h, pixels, innerPaletteBgr, compress: rle, unk3: 16 });
  const roundTrip = parseGraphic(rdBytes);
  const previewRgba = renderIndexedToRgba(roundTrip.pixels, roundTrip.innerPalette || previewPal);
  return { rdBytes, previewRgba, uniqueColors };
}

async function handleSingleImportFile(file) {
  if (!file) return;
  if (file.name.toLowerCase().endsWith('.rd')) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const parsed = parseGraphic(buf);
    if (!parsed) return showToast('無效的 .rd 檔案格式', 'error');
    const previewRgba = renderIndexedToRgba(parsed.pixels, parsed.innerPalette || state.palUint32);
    state.singleFileData = {
      type: 'rd',
      name: file.name,
      w: parsed.w,
      h: parsed.h,
      rawRdBytes: buf,
      encodedRdBytes: buf,
      previewRgba,
    };
    $('#imp-orig-canvas').width = parsed.w;
    $('#imp-orig-canvas').height = parsed.h;
    $('#imp-orig-canvas').getContext('2d').putImageData(new ImageData(previewRgba, parsed.w, parsed.h), 0, 0);
    $('#imp-rd-canvas').width = parsed.w;
    $('#imp-rd-canvas').height = parsed.h;
    $('#imp-rd-canvas').getContext('2d').putImageData(new ImageData(previewRgba, parsed.w, parsed.h), 0, 0);
    $('#imp-single-stats').innerHTML = `
      <div class="kv-item"><span>尺寸</span><strong>${parsed.w} × ${parsed.h}</strong></div>
      <div class="kv-item"><span>RD 大小</span><strong>${formatBytes(buf.length)}</strong></div>
    `;
    $('#btn-commit-single').disabled = false;
    return;
  }

  const decoded = await decodeImageFileToRgba(file);
  state.singleFileData = { type: 'image', ...decoded };

  // Infer Rec ID from filename if numeric and currently empty
  const numMatch = file.name.match(/(\d+)/);
  if (numMatch && !$('#imp-single-recid').value) {
    $('#imp-single-recid').value = numMatch[1];
  }
  if ($('#imp-single-xoff').value === '0' && $('#imp-single-yoff').value === '0') {
    $('#imp-single-xoff').value = -Math.floor(decoded.w / 2);
    $('#imp-single-yoff').value = -decoded.h;
  }

  updateSingleImportPreview();
}

function updateSingleImportPreview() {
  const s = state.singleFileData;
  if (!s) return;
  if (s.type === 'rd') return;

  const origC = $('#imp-orig-canvas');
  origC.width = s.w;
  origC.height = s.h;
  origC.getContext('2d').putImageData(new ImageData(s.rgba, s.w, s.h), 0, 0);

  const palMode = $('#imp-single-palmode').value;
  const rle = $('#imp-single-rle').checked;
  const dither = $('#imp-single-dither').checked;
  const alphaThreshold = Number($('#imp-single-alpha').value);

  const { rdBytes, previewRgba, uniqueColors } = encodeImageToRd(s.rgba, s.w, s.h, {
    palMode, rle, dither, alphaThreshold,
  });
  s.encodedRdBytes = rdBytes;

  const rdC = $('#imp-rd-canvas');
  rdC.width = s.w;
  rdC.height = s.h;
  rdC.getContext('2d').putImageData(new ImageData(previewRgba, s.w, s.h), 0, 0);

  $('#imp-single-stats').innerHTML = `
    <div class="kv-item"><span>尺寸</span><strong>${s.w} × ${s.h}</strong></div>
    <div class="kv-item"><span>原圖色數</span><strong>${uniqueColors ?? '-'} 色</strong></div>
    <div class="kv-item"><span>編碼大小</span><strong>${formatBytes(rdBytes.length)}</strong></div>
    <div class="kv-item"><span>格式</span><strong>${palMode === 'inner' ? 'ver=3 內嵌色盤' : 'ver=1 外部色盤'}</strong></div>
  `;
  $('#btn-commit-single').disabled = false;
}

// ---- Journal & Undo ----
async function refreshJournal() {
  const data = await fetchJson('/studio/api/journal');
  $('#journal-count').textContent = data.items.length;
  const list = $('#journal-list');
  list.innerHTML = '';
  if (data.items.length === 0) {
    list.innerHTML = '<div class="inspector-empty">尚無任何寫入異動紀錄</div>';
    return;
  }
  for (const item of data.items) {
    const el = document.createElement('div');
    el.className = 'journal-item';
    el.innerHTML = `
      <div><strong>${item.description}</strong></div>
      <div class="j-time">${new Date(item.timestamp).toLocaleString()} · ${item.infoRelPath}</div>
    `;
    list.appendChild(el);
  }
}

// ---- Wire Events ----
function bindEvents() {
  // Mode tabs
  $('#tab-graphics').addEventListener('click', () => switchMode('graphics'));
  $('#tab-animations').addEventListener('click', () => switchMode('animations'));
  $('#tab-maps').addEventListener('click', () => switchMode('maps'));

  // Global palette change
  $('#global-palette').addEventListener('change', async (e) => {
    state.palName = e.target.value;
    await loadPalette(state.palName);
    renderGraphicsGrid();
    drawInspectorPreview();
    drawAnimFrame();
    if (state.animItems.length > 0) {
      loadAnimesPage();
    }
    if (mapsModule) {
      mapsModule.onPaletteChanged();
    }
  });

  // Graphics search & filters
  $('#gfx-search-btn').addEventListener('click', () => {
    state.gfxQuery = $('#gfx-search').value.trim();
    state.gfxPage = 1;
    loadGraphicsPage();
  });
  $('#gfx-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('#gfx-search-btn').click();
  });
  $('#gfx-only-tiles').addEventListener('change', (e) => {
    state.gfxOnlyTiles = e.target.checked;
    state.gfxPage = 1;
    loadGraphicsPage();
  });
  $('#gfx-non-empty').addEventListener('change', (e) => {
    state.gfxNonEmpty = e.target.checked;
    state.gfxPage = 1;
    loadGraphicsPage();
  });
  $('#gfx-page-size').addEventListener('change', (e) => {
    state.gfxPageSize = Number(e.target.value);
    state.gfxPage = 1;
    loadGraphicsPage();
  });

  // Tile finder
  $('#tile-finder-btn').addEventListener('click', async () => {
    const tid = Number($('#tile-finder-input').value);
    if (!tid) return;
    const data = await fetchJson(`/studio/api/graphics/tile/${tid}`);
    const box = $('#tile-finder-results');
    box.innerHTML = '';
    if (!data.matches.length) {
      box.innerHTML = '<div class="pack-meta">找不到此 Tile ID</div>';
      return;
    }
    for (const m of data.matches) {
      const hit = document.createElement('div');
      hit.className = 'finder-hit';
      const isOverride = data.active && data.active.packIdx === m.packIdx && data.active.recId === m.recId;
      hit.innerHTML = `<span>Pack #${m.packIdx} · Rec #${m.recId}</span><span>${isOverride ? '生效中' : '被覆蓋'}</span>`;
      hit.addEventListener('click', () => jumpToGraphic(m.packIdx, m.recId));
      box.appendChild(hit);
    }
  });

  // Pagination
  $('#gfx-first').addEventListener('click', () => { state.gfxPage = 1; loadGraphicsPage(); });
  $('#gfx-prev').addEventListener('click', () => { if (state.gfxPage > 1) { state.gfxPage--; loadGraphicsPage(); } });
  $('#gfx-next').addEventListener('click', () => { if (state.gfxPage < state.gfxTotalPages) { state.gfxPage++; loadGraphicsPage(); } });
  $('#gfx-last').addEventListener('click', () => { state.gfxPage = state.gfxTotalPages; loadGraphicsPage(); });
  $('#gfx-page-input').addEventListener('change', (e) => {
    state.gfxPage = Math.max(1, Math.min(state.gfxTotalPages, Number(e.target.value) || 1));
    loadGraphicsPage();
  });

  // Selection & Batch Export ZIP
  $('#gfx-select-page').addEventListener('click', () => {
    for (const it of state.gfxItems) state.gfxSelectedSet.add(it.recId);
    renderGraphicsGrid();
    updateBatchBar();
  });
  const clearSel = () => {
    state.gfxSelectedSet.clear();
    renderGraphicsGrid();
    updateBatchBar();
  };
  $('#gfx-clear-select').addEventListener('click', clearSel);
  $('#btn-batch-clear').addEventListener('click', clearSel);

  $('#btn-batch-zip').addEventListener('click', async () => {
    const recIds = [...state.gfxSelectedSet];
    if (!recIds.length) return;
    try {
      const res = await fetch('/studio/api/graphics/export-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packIdx: state.gfxPackIdx,
          recIds,
          palName: state.palName,
          includeRaw: $('#batch-include-raw').checked,
        }),
      });
      if (!res.ok) throw new Error('ZIP 匯出失敗');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `cg_pack${state.gfxPackIdx}_${recIds.length}items.zip`;
      a.click();
      URL.revokeObjectURL(a.href);
      showToast(`已匯出 ${recIds.length} 張圖片 ZIP`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Inspector controls & exports
  ['#insp-zoom', '#insp-bg', '#insp-show-anchor', '#insp-show-tile'].forEach((id) => {
    $(id).addEventListener('change', drawInspectorPreview);
  });

  $('#btn-export-png').addEventListener('click', () => {
    if (!state.activeGraphic) return;
    const { packIdx, recId } = state.activeGraphic.rec;
    window.location.href = `/studio/api/graphic/${packIdx}/${recId}/png?pal=${encodeURIComponent(state.palName)}`;
  });

  $('#btn-export-rd').addEventListener('click', () => {
    if (!state.activeGraphic) return;
    const { packIdx, recId } = state.activeGraphic.rec;
    window.location.href = `/studio/api/graphic/${packIdx}/${recId}/raw`;
  });

  $('#btn-replace-gfx').addEventListener('click', () => {
    if (!state.activeGraphic) return;
    const r = state.activeGraphic.rec;
    openImportModal('single', {
      packIdx: r.packIdx,
      mode: 'replace',
      recId: r.recId,
      xoff: r.xoff,
      yoff: r.yoff,
      tileId: r.tileId,
      tileEast: r.tileEast,
      tileSouth: r.tileSouth,
      flags: r.flags,
    });
  });

  $('#gfx-add-new').addEventListener('click', () => {
    openImportModal('single', {
      packIdx: state.gfxPackIdx,
      mode: 'append',
      recId: '',
    });
  });

  $('#insp-meta-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.activeGraphic) return;
    const { packIdx, recId } = state.activeGraphic.rec;
    try {
      const res = await fetchJson('/studio/api/graphic/meta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packIdx,
          recId,
          meta: {
            xoff: Number($('#meta-xoff').value),
            yoff: Number($('#meta-yoff').value),
            tileId: Number($('#meta-tileId').value),
            flags: Number($('#meta-flags').value),
            tileEast: Number($('#meta-tileEast').value),
            tileSouth: Number($('#meta-tileSouth').value),
          },
        }),
      });
      state.spriteCache.delete(`${packIdx}:${recId}`);
      await refreshSummary();
      await loadGraphicsPage();
      inspectGraphic(res.rec);
      showToast(`已儲存 Rec #${recId} 屬性至 .bin`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Single Graphic ID Rename (Rec ID & Tile ID)
  $('#btn-rename-gfx').addEventListener('click', async () => {
    if (!state.activeGraphic) return;
    const { packIdx, recId } = state.activeGraphic.rec;
    const newRecId = Number($('#rename-recId').value);
    const newTileId = Number($('#rename-tileId').value);
    const swapIfExists = $('#rename-gfx-swap').checked;
    try {
      const res = await fetchJson('/studio/api/graphic/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packIdx, recId, newRecId, newTileId, swapIfExists }),
      });
      if (res.unchanged) {
        showToast('圖檔編號未變更', 'info');
        return;
      }
      state.spriteCache.delete(`${packIdx}:${recId}`);
      state.spriteCache.delete(`${packIdx}:${res.rec.recId}`);
      if (state.gfxSelectedSet.has(recId) && res.rec.recId !== recId) {
        state.gfxSelectedSet.delete(recId);
        state.gfxSelectedSet.add(res.rec.recId);
      }
      await refreshSummary();
      await loadGraphicsPage();
      inspectGraphic(res.rec);
      showToast(
        res.swapped
          ? `已互換並更新編號：Rec #${res.rec.recId} / Tile ${res.rec.tileId}`
          : `已更新圖檔編號：Rec #${res.rec.recId} / Tile ${res.rec.tileId}`,
        'success',
      );
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Batch Renumber Graphics Modal
  const renderRenumberPreview = () => {
    const recIds = [...state.gfxSelectedSet].sort((a, b) => a - b);
    const field = $('#renumber-field').value;
    const start = Number($('#renumber-start').value);
    const step = Math.max(1, Number($('#renumber-step').value) || 1);
    $('#renumber-summary').textContent = `封包 #${state.gfxPackIdx} · 已選取 ${recIds.length} 張圖片`;
    const box = $('#renumber-preview');
    box.innerHTML = '';
    const maxPreview = 40;
    for (let i = 0; i < Math.min(recIds.length, maxPreview); i++) {
      const oldRec = recIds[i];
      const nextVal = Number.isInteger(start) ? start + i * step : '?';
      const row = document.createElement('div');
      row.className = 'batch-row';
      row.innerHTML = `<span>Rec #${oldRec}</span><span>${field === 'recId' ? '新 Rec ID' : '新 Tile ID'}: <strong>${nextVal}</strong></span>`;
      box.appendChild(row);
    }
    if (recIds.length > maxPreview) {
      const more = document.createElement('div');
      more.className = 'batch-row';
      more.textContent = `... 其餘 ${recIds.length - maxPreview} 筆省略顯示`;
      box.appendChild(more);
    }
  };

  $('#btn-open-renumber').addEventListener('click', () => {
    if (state.gfxSelectedSet.size === 0) return;
    $('#renumber-modal').classList.remove('hidden');
    renderRenumberPreview();
  });
  $('#btn-close-renumber').addEventListener('click', () => {
    $('#renumber-modal').classList.add('hidden');
  });
  ['#renumber-field', '#renumber-start', '#renumber-step'].forEach((id) => {
    $(id).addEventListener('input', renderRenumberPreview);
  });
  $('#btn-commit-renumber').addEventListener('click', async () => {
    const recIds = [...state.gfxSelectedSet].sort((a, b) => a - b);
    if (!recIds.length) return;
    const field = $('#renumber-field').value;
    const startId = Number($('#renumber-start').value);
    const step = Number($('#renumber-step').value) || 1;
    try {
      const res = await fetchJson('/studio/api/graphics/renumber', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packIdx: state.gfxPackIdx, recIds, field, startId, step }),
      });
      state.spriteCache.clear();
      state.gfxSelectedSet.clear();
      updateBatchBar();
      $('#renumber-modal').classList.add('hidden');
      await refreshSummary();
      await loadGraphicsPage();
      if (state.activeGraphic && state.activeGraphic.rec.packIdx === state.gfxPackIdx) {
        const hit = res.mappings.find((m) => m.oldRecId === state.activeGraphic.rec.recId);
        const refreshed = state.gfxItems.find((it) => it.recId === (hit ? hit.newRecId : state.activeGraphic.rec.recId));
        if (refreshed) inspectGraphic(refreshed);
      }
      showToast(`已批次修改 ${res.updated} 筆圖片的 ${field === 'recId' ? 'Rec ID' : 'Tile ID'}`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Single Anime ID Rename
  $('#btn-rename-anime').addEventListener('click', async () => {
    if (!state.activeAnime) return;
    const { packIdx, animeId } = state.activeAnime;
    const newAnimeId = Number($('#rename-anime-id').value);
    const swapIfExists = $('#rename-anime-swap').checked;
    try {
      const res = await fetchJson('/studio/api/anime/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packIdx, animeId, newAnimeId, swapIfExists }),
      });
      if (res.unchanged) {
        showToast('動畫編號未變更', 'info');
        return;
      }
      await refreshSummary();
      await loadAnimesPage();
      await loadAnimeDetail(packIdx, res.animeId);
      showToast(
        res.swapped
          ? `已互換動畫編號：Anime #${animeId} ⇄ #${res.animeId}`
          : `已修改動畫編號：Anime #${animeId} → #${res.animeId}`,
        'success',
      );
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Animation Controls
  $('#anim-pack-filter').addEventListener('change', (e) => {
    state.animPackFilter = e.target.value;
    state.animPage = 1;
    loadAnimesPage();
  });
  $('#anim-search-btn').addEventListener('click', () => {
    state.animQuery = $('#anim-search').value.trim();
    state.animPage = 1;
    loadAnimesPage();
  });
  $('#anim-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('#anim-search-btn').click();
  });
  $('#anim-prev').addEventListener('click', () => {
    if (state.animPage > 1) { state.animPage--; loadAnimesPage(); }
  });
  $('#anim-next').addEventListener('click', () => {
    if (state.animPage < state.animTotalPages) { state.animPage++; loadAnimesPage(); }
  });
  $('#anim-grid-prev').addEventListener('click', () => {
    if (state.animPage > 1) { state.animPage--; loadAnimesPage(); }
  });
  $('#anim-grid-next').addEventListener('click', () => {
    if (state.animPage < state.animTotalPages) { state.animPage++; loadAnimesPage(); }
  });
  $('#anim-mode-grid').addEventListener('click', () => setAnimViewMode('grid'));
  $('#anim-mode-stage').addEventListener('click', () => setAnimViewMode('stage'));

  $('#anim-play-btn').addEventListener('click', () => {
    state.animPlaying = !state.animPlaying;
    $('#anim-play-btn').textContent = state.animPlaying ? '暫停' : '播放';
  });
  $('#anim-step-prev').addEventListener('click', () => {
    const blk = getActiveAnimeBlock();
    if (!blk || !blk.frames.length) return;
    state.animPlaying = false;
    $('#anim-play-btn').textContent = '播放';
    state.animFrameIdx = (state.animFrameIdx - 1 + blk.frames.length) % blk.frames.length;
    drawAnimFrame();
    updateTimelineHighlight();
  });
  $('#anim-step-next').addEventListener('click', () => {
    const blk = getActiveAnimeBlock();
    if (!blk || !blk.frames.length) return;
    state.animPlaying = false;
    $('#anim-play-btn').textContent = '播放';
    state.animFrameIdx = (state.animFrameIdx + 1) % blk.frames.length;
    drawAnimFrame();
    updateTimelineHighlight();
  });
  $('#anim-speed').addEventListener('change', (e) => { state.animSpeed = Number(e.target.value); });
  $('#anim-zoom').addEventListener('change', (e) => { state.animZoom = Number(e.target.value); drawAnimFrame(); });
  $('#anim-bg').addEventListener('change', (e) => { $('#anim-stage').className = `anim-stage bg-${e.target.value}`; });
  $('#anim-show-anchor').addEventListener('change', (e) => { state.animShowAnchor = e.target.checked; drawAnimFrame(); });
  $('#anim-use-coord').addEventListener('change', (e) => { state.animUseCoord = e.target.checked; drawAnimFrame(); });

  $('#btn-export-gif').addEventListener('click', () => {
    if (!state.activeAnime) return;
    const a = state.activeAnime;
    window.location.href = `/studio/api/anime/${a.packIdx}/${a.animeId}/gif?dir=${state.animDir}&action=${state.animAction}&pal=${encodeURIComponent(state.palName)}&useCoord=${state.animUseCoord ? 1 : 0}`;
  });
  $('#btn-export-sheet').addEventListener('click', () => {
    if (!state.activeAnime) return;
    const a = state.activeAnime;
    window.location.href = `/studio/api/anime/${a.packIdx}/${a.animeId}/spritesheet?dir=${state.animDir}&action=${state.animAction}&pal=${encodeURIComponent(state.palName)}&useCoord=${state.animUseCoord ? 1 : 0}`;
  });
  $('#btn-export-anim-zip').addEventListener('click', () => {
    if (!state.activeAnime) return;
    const a = state.activeAnime;
    window.location.href = `/studio/api/anime/${a.packIdx}/${a.animeId}/export-zip?pal=${encodeURIComponent(state.palName)}`;
  });
  $('#btn-export-anim-json').addEventListener('click', () => {
    if (!state.activeAnime) return;
    const blob = new Blob([JSON.stringify(state.activeAnime, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `anime_${state.activeAnime.animeId}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  });

  $('#btn-import-anim-seq').addEventListener('click', () => {
    openImportModal('anime', { packIdx: state.activeAnime?.packIdx ?? 0 });
    if (state.activeAnime) {
      $('#imp-anim-pack').value = state.activeAnime.packIdx;
      $('#imp-anim-mode').value = 'replace';
      $('#imp-anim-id').value = state.activeAnime.animeId;
      $('#imp-anim-dir').value = state.animDir;
      $('#imp-anim-action').value = state.animAction;
      $('#imp-anim-unk').value = String(state.activeAnime.unk ?? 1);
    }
  });

  $('#btn-add-anim-frame').addEventListener('click', () => {
    const blk = getActiveAnimeBlock();
    if (!blk) return;
    const last = blk.frames[blk.frames.length - 1] || { gid: 0, dx: 0, dy: 0, trigger: 0 };
    blk.frames.push({ ...last });
    renderAnimBlockEditor();
    renderAnimTimeline();
  });

  $('#btn-save-anim-block').addEventListener('click', async () => {
    const anime = state.activeAnime;
    const blk = getActiveAnimeBlock();
    if (!anime || !blk) return;
    blk.msTotal = Number($('#edit-blk-mstotal').value) || 400;
    blk.palIdx = Number($('#edit-blk-palidx').value) || 0;
    blk.msPerFrame = Math.max(20, blk.msTotal / Math.max(1, blk.frames.length));
    try {
      await fetchJson('/studio/api/anime/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packIdx: anime.packIdx,
          mode: 'replace',
          animeId: anime.animeId,
          unk: anime.unk,
          blocks: anime.blocks,
        }),
      });
      await refreshSummary();
      await loadAnimeDetail(anime.packIdx, anime.animeId);
      showToast(`已更新動畫 Anime #${anime.animeId} 至 .bin`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Import Modal Events
  $('#btn-open-import').addEventListener('click', () => openImportModal('single', { packIdx: state.gfxPackIdx }));
  $('#btn-close-import').addEventListener('click', () => $('#import-modal').classList.add('hidden'));
  $$('[data-imp-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchImportTab(btn.dataset.impTab));
  });

  const dropzone = $('#single-dropzone');
  const fileInput = $('#single-file-input');
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer.files[0]) handleSingleImportFile(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', (e) => {
    if (e.target.files[0]) handleSingleImportFile(e.target.files[0]);
  });

  ['#imp-single-palmode', '#imp-single-rle', '#imp-single-dither', '#imp-single-alpha'].forEach((id) => {
    $(id).addEventListener('input', updateSingleImportPreview);
  });

  $('#btn-anchor-bottom').addEventListener('click', () => {
    if (!state.singleFileData) return;
    $('#imp-single-xoff').value = -Math.floor(state.singleFileData.w / 2);
    $('#imp-single-yoff').value = -state.singleFileData.h;
  });
  $('#btn-anchor-center').addEventListener('click', () => {
    if (!state.singleFileData) return;
    $('#imp-single-xoff').value = -Math.floor(state.singleFileData.w / 2);
    $('#imp-single-yoff').value = -Math.floor(state.singleFileData.h / 2);
  });
  $('#btn-anchor-zero').addEventListener('click', () => {
    $('#imp-single-xoff').value = 0;
    $('#imp-single-yoff').value = 0;
  });

  $('#btn-commit-single').addEventListener('click', async () => {
    const s = state.singleFileData;
    if (!s || !s.encodedRdBytes) return;
    const packIdx = Number($('#imp-single-pack').value);
    const mode = $('#imp-single-mode').value;
    const recIdRaw = $('#imp-single-recid').value;
    try {
      const res = await fetchJson('/studio/api/graphic/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packIdx,
          mode,
          recId: recIdRaw !== '' ? Number(recIdRaw) : undefined,
          rdBase64: u8ToBase64(s.encodedRdBytes),
          meta: {
            xoff: Number($('#imp-single-xoff').value),
            yoff: Number($('#imp-single-yoff').value),
            tileId: Number($('#imp-single-tileid').value),
            flags: Number($('#imp-single-flags').value),
            tileEast: Number($('#imp-single-te').value),
            tileSouth: Number($('#imp-single-ts').value),
          },
        }),
      });
      state.spriteCache.delete(`${packIdx}:${res.rec.recId}`);
      $('#import-modal').classList.add('hidden');
      await refreshSummary();
      state.gfxPackIdx = packIdx;
      renderGraphicPackSidebar();
      await loadGraphicsPage();
      inspectGraphic(res.rec);
      showToast(`匯入成功！Pack #${packIdx} Rec #${res.rec.recId}`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Batch Import
  const renderBatchList = () => {
    const box = $('#batch-preview-list');
    box.innerHTML = '';
    const mode = $('#imp-batch-mode').value;
    for (const f of state.batchFiles) {
      const mf = state.batchManifestMap.get(f.name) || state.batchManifestMap.get(f.name.replace(/\.[^.]+$/, ''));
      const m = f.name.match(/(\d+)/);
      const recId = mf?.recId ?? (m ? Number(m[1]) : null);
      const row = document.createElement('div');
      row.className = 'batch-row';
      row.innerHTML = `<span>${f.name}</span><span>${mode === 'append' ? '新增至尾端' : (recId != null ? `覆蓋 Rec #${recId}` : '找不到 Rec ID')}</span>`;
      box.appendChild(row);
    }
    $('#batch-file-summary').textContent = `已選 ${state.batchFiles.length} 張圖片`;
    $('#btn-commit-batch').disabled = state.batchFiles.length === 0;
  };

  $('#batch-files-input').addEventListener('change', (e) => {
    state.batchFiles = Array.from(e.target.files || []);
    renderBatchList();
  });
  $('#imp-batch-mode').addEventListener('change', renderBatchList);
  $('#batch-manifest-input').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const arr = JSON.parse(await f.text());
      state.batchManifestMap.clear();
      if (Array.isArray(arr)) {
        for (const it of arr) {
          if (it.file) state.batchManifestMap.set(it.file, it);
          if (it.recId != null) state.batchManifestMap.set(String(it.recId), it);
        }
      }
      renderBatchList();
      showToast(`已載入 manifest (${state.batchManifestMap.size} 筆)`, 'success');
    } catch {
      showToast('manifest.json 格式錯誤', 'error');
    }
  });

  $('#btn-commit-batch').addEventListener('click', async () => {
    const packIdx = Number($('#imp-batch-pack').value);
    const mode = $('#imp-batch-mode').value;
    const palMode = $('#imp-batch-palmode').value;
    const dither = $('#imp-batch-dither').checked;
    const rle = $('#imp-batch-rle').checked;

    const pWrap = $('#batch-progress-wrap');
    const pBar = $('#batch-progress-bar');
    pWrap.classList.remove('hidden');
    pBar.style.width = '5%';

    const items = [];
    for (let i = 0; i < state.batchFiles.length; i++) {
      const f = state.batchFiles[i];
      const decoded = await decodeImageFileToRgba(f);
      const { rdBytes } = encodeImageToRd(decoded.rgba, decoded.w, decoded.h, {
        palMode, rle, dither, alphaThreshold: 128,
      });
      const mf = state.batchManifestMap.get(f.name) || state.batchManifestMap.get(f.name.replace(/\.[^.]+$/, ''));
      const m = f.name.match(/(\d+)/);
      const recId = mf?.recId ?? (m ? Number(m[1]) : undefined);
      items.push({
        mode,
        recId,
        rdBase64: u8ToBase64(rdBytes),
        meta: mf ? {
          xoff: mf.xoff, yoff: mf.yoff, tileEast: mf.tileEast, tileSouth: mf.tileSouth, flags: mf.flags, tileId: mf.tileId,
        } : {},
      });
      pBar.style.width = `${Math.round(((i + 1) / state.batchFiles.length) * 60)}%`;
    }

    try {
      const res = await fetchJson('/studio/api/graphics/import-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packIdx, mode, items }),
      });
      pBar.style.width = '100%';
      state.spriteCache.clear();
      await refreshSummary();
      await loadGraphicsPage();
      showToast(`批次匯入完成：成功 ${res.imported} 筆，失敗 ${res.failed} 筆`, res.failed ? 'error' : 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Anime Import Tabs
  $('#btn-anim-sub-seq').addEventListener('click', () => {
    $('#anim-imp-seq-pane').classList.remove('hidden');
    $('#anim-imp-json-pane').classList.add('hidden');
    $('#btn-anim-sub-seq').classList.replace('btn-secondary', 'btn-primary');
    $('#btn-anim-sub-json').classList.replace('btn-primary', 'btn-secondary');
  });
  $('#btn-anim-sub-json').addEventListener('click', () => {
    $('#anim-imp-seq-pane').classList.add('hidden');
    $('#anim-imp-json-pane').classList.remove('hidden');
    $('#btn-anim-sub-json').classList.replace('btn-secondary', 'btn-primary');
    $('#btn-anim-sub-seq').classList.replace('btn-primary', 'btn-secondary');
  });

  $('#imp-anim-files').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    state.animSeqFrames = [];
    for (const f of files) {
      state.animSeqFrames.push(await decodeImageFileToRgba(f));
    }
    $('#imp-anim-file-count').textContent = `${state.animSeqFrames.length} 張影格`;
    $('#btn-commit-anim-seq').disabled = state.animSeqFrames.length === 0;
    state.animSeqIdx = 0;

    if (state.animSeqTimer) clearInterval(state.animSeqTimer);
    if (state.animSeqFrames.length > 0) {
      const drawModalAnim = () => {
        const c = $('#imp-anim-preview-canvas');
        const ctx = c.getContext('2d');
        ctx.clearRect(0, 0, c.width, c.height);
        const f = state.animSeqFrames[state.animSeqIdx % state.animSeqFrames.length];
        const tmp = document.createElement('canvas');
        tmp.width = f.w;
        tmp.height = f.h;
        tmp.getContext('2d').putImageData(new ImageData(f.rgba, f.w, f.h), 0, 0);
        const scale = Math.min(2, (c.width - 20) / f.w, (c.height - 20) / f.h);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tmp, (c.width - f.w * scale) / 2, (c.height - f.h * scale) / 2, f.w * scale, f.h * scale);
        state.animSeqIdx++;
      };
      drawModalAnim();
      state.animSeqTimer = setInterval(drawModalAnim, 150);
    }
  });

  $('#btn-commit-anim-seq').addEventListener('click', async () => {
    if (!state.animSeqFrames.length) return;
    const packIdx = Number($('#imp-anim-pack').value);
    const mode = $('#imp-anim-mode').value;
    const animeId = Number($('#imp-anim-id').value) || 0;
    const dir = Number($('#imp-anim-dir').value) || 0;
    const action = Number($('#imp-anim-action').value) || 0;
    const msTotal = Number($('#imp-anim-mstotal').value) || 600;
    const unk = Number($('#imp-anim-unk').value);
    const anchor = $('#imp-anim-anchor').value;

    const newSprites = [];
    const frames = [];
    state.animSeqFrames.forEach((f, idx) => {
      const { rdBytes } = encodeImageToRd(f.rgba, f.w, f.h, {
        palMode: 'inner', rle: true, dither: false, alphaThreshold: 128,
      });
      newSprites.push({
        rdBase64: u8ToBase64(rdBytes),
        meta: {
          xoff: -Math.floor(f.w / 2),
          yoff: anchor === 'bottom' ? -f.h : -Math.floor(f.h / 2),
          tileEast: 1,
          tileSouth: 1,
        },
      });
      frames.push({ newSpriteIdx: idx, dx: 0, dy: 0, trigger: 0 });
    });

    try {
      const res = await fetchJson('/studio/api/anime/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packIdx,
          mode,
          animeId,
          unk,
          blocks: [{ dir, action, msTotal, palIdx: 0, frames }],
          newSprites,
        }),
      });
      $('#import-modal').classList.add('hidden');
      await refreshSummary();
      switchMode('animations');
      await loadAnimesPage();
      await loadAnimeDetail(res.packIdx, res.animeId);
      showToast(`動畫匯入成功！Anime #${res.animeId} (${newSprites.length} 張新精靈圖)`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('#imp-anim-json-file').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const txt = await f.text();
    $('#imp-anim-json-text').value = txt;
    try {
      const parsed = JSON.parse(txt);
      if (parsed.animeId) $('#imp-anim-json-id').value = parsed.animeId;
      if (parsed.packIdx != null) $('#imp-anim-json-pack').value = parsed.packIdx;
    } catch {}
  });

  $('#btn-commit-anim-json').addEventListener('click', async () => {
    try {
      const parsed = JSON.parse($('#imp-anim-json-text').value);
      const packIdx = Number($('#imp-anim-json-pack').value);
      const mode = $('#imp-anim-json-mode').value;
      const animeId = Number($('#imp-anim-json-id').value) || parsed.animeId || 0;
      const res = await fetchJson('/studio/api/anime/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packIdx,
          mode,
          animeId,
          unk: parsed.unk ?? 1,
          blocks: parsed.blocks,
        }),
      });
      $('#import-modal').classList.add('hidden');
      await refreshSummary();
      switchMode('animations');
      await loadAnimesPage();
      await loadAnimeDetail(res.packIdx, res.animeId);
      showToast(`已匯入 anime.json 至 Anime #${res.animeId}`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Journal Drawer
  $('#btn-open-journal').addEventListener('click', async () => {
    $('#journal-drawer').classList.remove('hidden');
    await refreshJournal();
  });
  $('#btn-close-journal').addEventListener('click', () => {
    $('#journal-drawer').classList.add('hidden');
  });
  $('#btn-undo-last').addEventListener('click', async () => {
    try {
      const res = await fetchJson('/studio/api/journal/undo', { method: 'POST' });
      state.spriteCache.clear();
      await refreshSummary();
      await refreshJournal();
      await loadGraphicsPage();
      if (state.mode === 'animations') await loadAnimesPage();
      showToast(`已復原：${res.undone.description}`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

async function boot() {
  mapsModule = initMapsModule({
    $,
    fetchJson,
    showToast,
    state,
    loadPalette,
    getSharedPalette,
    getSpritePacket,
    renderPacketToCanvas,
    jumpToGraphic,
    jumpToAnime,
    loadServerUsage,
  });
  bindEvents();
  await refreshSummary();
  await loadPalette(state.palName);
  await loadGraphicsPage();
  const initialHash = location.hash.replace('#', '');
  if (initialHash === 'maps' || initialHash === 'animations' || initialHash === 'graphics') {
    switchMode(initialHash);
  }
  requestAnimationFrame(animLoop);

  // Bidirectional postMessage bridge with parent DaTaTools Web shell
  window.addEventListener('message', async (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    try {
      if (msg.type === 'cg-studio-mode') {
        if (msg.mode === 'graphics' || msg.mode === 'animations' || msg.mode === 'maps') {
          switchMode(msg.mode);
        }
      } else if (msg.type === 'cg-studio-jump-anime') {
        const aid = Number(msg.animeId);
        if (!Number.isFinite(aid) || aid <= 0) return;
        try {
          const anime = await fetchJson(`/studio/api/anime/by-id/${aid}`);
          await jumpToAnime(anime.packIdx, anime.animeId);
        } catch {
          // Fallback: maybe it's a tileId
          const tData = await fetchJson(`/studio/api/graphics/tile/${aid}`).catch(() => null);
          const hit = tData?.active || tData?.matches?.[0];
          if (hit) await jumpToGraphic(hit.packIdx, hit.recId);
          else showToast(`找不到動畫編號 #${aid}`, 'error');
        }
      } else if (msg.type === 'cg-studio-jump-tile') {
        const tid = Number(msg.tileId);
        if (!Number.isFinite(tid) || tid <= 0) return;
        const tData = await fetchJson(`/studio/api/graphics/tile/${tid}`).catch(() => null);
        const hit = tData?.active || tData?.matches?.[0];
        if (hit) {
          await jumpToGraphic(hit.packIdx, hit.recId);
        } else {
          // Fallback: maybe it's an animeId
          const anime = await fetchJson(`/studio/api/anime/by-id/${tid}`).catch(() => null);
          if (anime) await jumpToAnime(anime.packIdx, anime.animeId);
          else showToast(`找不到圖檔編號 #${tid}`, 'error');
        }
      } else if (msg.type === 'cg-studio-open-map') {
        switchMode('maps');
        if (mapsModule) {
          await mapsModule.activate();
          await mapsModule.openMapByIdOrName(msg.filename, msg.mapId);
        }
      } else if (msg.type === 'cg-studio-reload') {
        state.spriteCache.clear();
        state.sharedPalCache.clear();
        await refreshSummary();
        if (state.mode === 'graphics') await loadGraphicsPage();
        else if (state.mode === 'animations') await loadAnimesPage();
      }
    } catch (err) {
      showToast(err?.message || '跨工具跳轉失敗', 'error');
    }
  });

  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'cg-studio-ready' }, '*');
  }
}

boot().catch((err) => {
  showToast(`初始化失敗：${err.message}`, 'error');
});
