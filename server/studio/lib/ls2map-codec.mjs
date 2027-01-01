// CrossGate Server LS2MAP / Client .dat / Cutdat codec
// Pure ESM (Uint8Array / DataView / TextDecoder) — works in both Node.js and Browser.

export const LS2MAP_MAGIC = 'LS2MAP';
export const CLIENT_MAP_MAGIC = 'MAP';
export const MAX_MAP_DIM = 2048;
export const WARP_TILE_FLAGS = new Set([3, 6, 7, 8, 9, 10, 11, 13]);

const _decCache = new Map();
function getDecoder(enc) {
  if (!_decCache.has(enc)) {
    _decCache.set(enc, new TextDecoder(enc));
  }
  return _decCache.get(enc);
}

const _encTableCache = new Map();
function getReverseEncodeMap(enc) {
  const key = enc === 'gbk' ? 'gbk' : 'big5';
  if (_encTableCache.has(key)) return _encTableCache.get(key);
  const dec = getDecoder(key);
  const map = new Map();
  const pair = new Uint8Array(2);
  for (let hi = 0x81; hi <= 0xfe; hi++) {
    for (let lo = 0x40; lo <= 0xfe; lo++) {
      if (lo === 0x7f) continue;
      if (key === 'big5' && lo > 0x7e && lo < 0xa1) continue;
      pair[0] = hi;
      pair[1] = lo;
      const ch = dec.decode(pair);
      if (ch.length === 1 && ch !== '\ufffd' && !map.has(ch)) {
        map.set(ch, (hi << 8) | lo);
      }
    }
  }
  _encTableCache.set(key, map);
  return map;
}

function extractNameSlice(bytes32) {
  const zeroIdx = bytes32.indexOf(0);
  const raw = zeroIdx >= 0 ? bytes32.subarray(0, zeroIdx) : bytes32;
  let end = raw.length;
  while (end > 0 && raw[end - 1] === 0x20) end--;
  return raw.subarray(0, end);
}

function scoreDecodedCjk(str, rawBytes, enc) {
  let score = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code === 0xfffd) score -= 50;
    else if (code === 0xff1f) score += 2; // full-width question mark
    else if (code >= 0x4e00 && code <= 0x9fff) score += 2;
  }
  // In Big5, 0xC940..0xF9FE are rare Level-2 characters; common Traditional names stay in 0xA440..0xC67E.
  if (enc === 'big5') {
    for (let i = 0; i < rawBytes.length; i++) {
      const b = rawBytes[i];
      if (b >= 0x81 && i + 1 < rawBytes.length) {
        if (b >= 0xc9 && b <= 0xf9) score -= 2;
        i++;
      }
    }
  }
  // Slight tie-breaker for Big5 (original CrossGate TW/JP->TW server encoding)
  if (enc === 'big5') score += 0.5;
  return score;
}

export function decodeMapNameBytes(bytes32, encoding = 'auto') {
  const slice = extractNameSlice(bytes32);
  let text = '';
  let encodingUsed = 'big5';

  if (slice.length === 0) {
    text = '';
    encodingUsed = encoding === 'gbk' ? 'gbk' : 'big5';
  } else if (encoding === 'big5' || encoding === 'gbk') {
    text = getDecoder(encoding).decode(slice);
    encodingUsed = encoding;
  } else {
    const big5Text = getDecoder('big5').decode(slice);
    const gbkText = getDecoder('gbk').decode(slice);
    const sBig5 = scoreDecodedCjk(big5Text, slice, 'big5');
    const sGbk = scoreDecodedCjk(gbkText, slice, 'gbk');
    if (sGbk > sBig5) {
      text = gbkText;
      encodingUsed = 'gbk';
    } else {
      text = big5Text;
      encodingUsed = 'big5';
    }
  }

  let displayName = text;
  let paletteHint = null;
  const pipeIdx = text.lastIndexOf('|');
  if (pipeIdx >= 0) {
    const suffix = text.slice(pipeIdx + 1).trim();
    if (/^\d+$/.test(suffix)) {
      const n = Number(suffix);
      if (n >= 0 && n <= 15) paletteHint = n;
    }
    displayName = text.slice(0, pipeIdx);
  }

  return {
    name: text,
    displayName,
    paletteHint,
    encodingUsed,
  };
}

export function encodeMapNameBytes(name, encoding = 'big5', maxBytes = 32) {
  const str = String(name ?? '');
  const enc = encoding === 'gbk' ? 'gbk' : 'big5';
  const rev = getReverseEncodeMap(enc);
  const bytes = [];

  for (const ch of str) {
    const code = ch.codePointAt(0);
    if (code < 0x80) {
      bytes.push(code);
    } else {
      let word = rev.get(ch);
      if (word === undefined) {
        const alt = getReverseEncodeMap(enc === 'big5' ? 'gbk' : 'big5').get(ch);
        if (alt === undefined) {
          throw new Error(`字元 "${ch}" 無法以 ${enc.toUpperCase()} 編碼`);
        }
        throw new Error(`字元 "${ch}" 不在 ${enc.toUpperCase()} 字集內，請切換編碼格式後再試`);
      }
      bytes.push((word >> 8) & 0xff, word & 0xff);
    }
  }

  if (bytes.length > maxBytes) {
    throw new Error(`地圖名稱編碼後為 ${bytes.length} bytes，超過上限 ${maxBytes} bytes`);
  }
  const out = new Uint8Array(maxBytes);
  out.set(bytes, 0);
  return out;
}

export function parseLs2MapHeader(u8, totalSize = u8?.length ?? 0, { encoding = 'auto' } = {}) {
  if (!u8 || u8.length < 6) {
    return { ok: false, kind: 'aux', error: '檔案長度不足' };
  }
  // Check "LS2MAP"
  if (
    u8[0] !== 0x4c || u8[1] !== 0x53 || u8[2] !== 0x32 ||
    u8[3] !== 0x4d || u8[4] !== 0x41 || u8[5] !== 0x50
  ) {
    return { ok: false, kind: 'aux', error: '非 LS2MAP 標頭' };
  }
  if (u8.length < 44) {
    return { ok: false, kind: 'corrupted', error: `標頭過短 (${u8.length} bytes)` };
  }

  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const mapIdRaw = dv.getUint16(6, false);
  const rawNameBytes = new Uint8Array(32);
  rawNameBytes.set(u8.subarray(8, 40));
  const nameInfo = decodeMapNameBytes(rawNameBytes, encoding);
  const w = dv.getUint16(40, false);
  const h = dv.getUint16(42, false);

  if (w === 0 || h === 0 || w > MAX_MAP_DIM || h > MAX_MAP_DIM) {
    return {
      ok: false,
      kind: 'corrupted',
      mapId: mapIdRaw,
      ...nameInfo,
      w,
      h,
      error: `地圖尺寸異常 (${w}x${h})`,
    };
  }

  const cells = w * h;
  if (mapIdRaw === 0xffff && u8.length >= 60 && totalSize === 60 + cells * 6) {
    const extraLen = dv.getUint32(44, false);
    const mapId = dv.getUint32(48, false);
    const bgGid = dv.getUint32(52, false);
    const param56 = dv.getUint16(56, false);
    const reserved58 = dv.getUint16(58, false);
    return {
      ok: true,
      kind: 'extended60',
      headerSize: 60,
      layers: 3,
      mapId,
      mapIdRaw,
      extraLen,
      bgGid,
      param56,
      reserved58,
      w,
      h,
      rawNameBytes,
      ...nameInfo,
    };
  }

  if (totalSize === 44 + cells * 4) {
    return {
      ok: true,
      kind: 'classic44',
      headerSize: 44,
      layers: 2,
      mapId: mapIdRaw,
      mapIdRaw,
      extraLen: 0,
      bgGid: 0,
      param56: 0,
      reserved58: 0,
      w,
      h,
      rawNameBytes,
      ...nameInfo,
    };
  }

  return {
    ok: false,
    kind: 'corrupted',
    mapId: mapIdRaw,
    ...nameInfo,
    w,
    h,
    error: `檔案大小不符 (${totalSize} bytes，預期 classic44=${44 + cells * 4} 或 extended60=${60 + cells * 6})`,
  };
}

export function parseLs2Map(u8, { encoding = 'auto' } = {}) {
  const hdr = parseLs2MapHeader(u8, u8.length, { encoding });
  if (!hdr.ok) {
    throw new Error(hdr.error || '無法解析 LS2MAP');
  }

  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const cells = hdr.w * hdr.h;
  const off0 = hdr.headerSize;
  const off1 = off0 + cells * 2;
  const off2 = off1 + cells * 2;

  const ground = new Uint16Array(cells);
  const object = new Uint16Array(cells);
  for (let i = 0; i < cells; i++) {
    ground[i] = dv.getUint16(off0 + i * 2, false);
    object[i] = dv.getUint16(off1 + i * 2, false);
  }

  let flags = null;
  if (hdr.layers === 3) {
    flags = new Uint16Array(cells);
    for (let i = 0; i < cells; i++) {
      flags[i] = dv.getUint16(off2 + i * 2, false);
    }
  }

  return {
    ...hdr,
    ground,
    object,
    flags,
    rawHeaderBytes: new Uint8Array(u8.subarray(0, hdr.headerSize)),
  };
}

export function encodeLs2Map(mapObj) {
  const kind = mapObj.kind === 'extended60' ? 'extended60' : 'classic44';
  const w = Number(mapObj.w);
  const h = Number(mapObj.h);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > MAX_MAP_DIM || h > MAX_MAP_DIM) {
    throw new Error(`無效的地圖尺寸: ${w}x${h}`);
  }
  const cells = w * h;
  const ground = mapObj.ground;
  const object = mapObj.object;
  if (!ground || ground.length !== cells) {
    throw new Error(`ground 圖層長度不符 (${ground?.length} !== ${cells})`);
  }
  if (!object || object.length !== cells) {
    throw new Error(`object 圖層長度不符 (${object?.length} !== ${cells})`);
  }

  const headerSize = kind === 'extended60' ? 60 : 44;
  const layers = kind === 'extended60' ? 3 : 2;
  const flags = kind === 'extended60'
    ? (mapObj.flags && mapObj.flags.length === cells ? mapObj.flags : new Uint16Array(cells))
    : null;

  const out = new Uint8Array(headerSize + cells * layers * 2);
  const dv = new DataView(out.buffer);

  // "LS2MAP"
  out[0] = 0x4c; out[1] = 0x53; out[2] = 0x32;
  out[3] = 0x4d; out[4] = 0x41; out[5] = 0x50;

  const mapId = Number(mapObj.mapId ?? 0) >>> 0;
  if (kind === 'extended60') {
    dv.setUint16(6, 0xffff, false);
  } else {
    if (mapId > 0xfffe) {
      throw new Error(`經典 44B 格式的 Map ID 上限為 65534 (${mapId} 超過限制)，請改用擴展 60B 格式`);
    }
    dv.setUint16(6, mapId & 0xffff, false);
  }

  // Name bytes: preserve rawNameBytes if name wasn't changed
  let nameBytes = null;
  if (mapObj.rawNameBytes && mapObj.rawNameBytes.length === 32 && !mapObj.nameChanged) {
    nameBytes = mapObj.rawNameBytes;
  } else {
    nameBytes = encodeMapNameBytes(mapObj.name ?? '', mapObj.encoding || 'big5', 32);
  }
  out.set(nameBytes, 8);

  dv.setUint16(40, w, false);
  dv.setUint16(42, h, false);

  if (kind === 'extended60') {
    dv.setUint32(44, Number(mapObj.extraLen || 16) >>> 0, false);
    dv.setUint32(48, mapId, false);
    dv.setUint32(52, Number(mapObj.bgGid || 0) >>> 0, false);
    dv.setUint16(56, Number(mapObj.param56 || 0) & 0xffff, false);
    dv.setUint16(58, Number(mapObj.reserved58 || 0) & 0xffff, false);
  }

  const off0 = headerSize;
  const off1 = off0 + cells * 2;
  const off2 = off1 + cells * 2;
  for (let i = 0; i < cells; i++) {
    dv.setUint16(off0 + i * 2, ground[i] & 0xffff, false);
    dv.setUint16(off1 + i * 2, object[i] & 0xffff, false);
    if (flags) {
      dv.setUint16(off2 + i * 2, flags[i] & 0xffff, false);
    }
  }
  return out;
}

export function mapCellToTileId(rawVal) {
  if (rawVal <= 0) return 0;
  return rawVal < 20000 ? rawVal : rawVal + 200000;
}

export function parseCutDat(u8) {
  if (!u8 || u8.length < 12) return null;
  if (u8[0] !== 0x43 || u8[1] !== 0x55 || u8[2] !== 0x54 || u8[3] !== 0x20) return null; // "CUT "
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const groundCount = dv.getInt16(6, true);
  const objCount = dv.getInt16(8, true);
  const animCount = dv.getInt16(10, true);
  const count = Math.min(Math.max(0, groundCount + objCount + animCount), Math.floor((u8.length - 12) / 18));
  const entries = new Array(count);
  for (let i = 0; i < count; i++) {
    const o = 12 + i * 18;
    entries[i] = {
      index: i,
      cellValue: 1000 + i,
      gid: dv.getUint32(o, true),
      type: dv.getInt16(o + 4, true),
      srcX: dv.getInt16(o + 6, true),
      srcY: dv.getInt16(o + 8, true),
      srcW: dv.getInt16(o + 10, true),
      srcH: dv.getInt16(o + 12, true),
      offX: dv.getInt16(o + 14, true),
      offY: dv.getInt16(o + 16, true),
    };
  }
  return { groundCount, objCount, animCount, entries };
}

export function computeCutSliceRect(entry, spr) {
  if (!entry || !spr || !spr.w || !spr.h) return null;
  let sx = (entry.srcX - 320) - (spr.xoff || 0);
  let sy = (entry.srcY - 240) - (spr.yoff || 0);
  let sw = entry.srcW;
  let sh = entry.srcH;
  let dxRel = -entry.offX;
  let dyRel = -entry.offY;
  if (sx < 0) { dxRel -= sx; sw += sx; sx = 0; }
  if (sy < 0) { dyRel -= sy; sh += sy; sy = 0; }
  if (sx + sw > spr.w) sw = spr.w - sx;
  if (sy + sh > spr.h) sh = spr.h - sy;
  if (sw <= 0 || sh <= 0) return null;
  return { sx, sy, sw, sh, dxRel, dyRel };
}

export function parseClientMapDat(u8) {
  if (!u8 || u8.length < 20) throw new Error('無效的客戶端 .dat 地圖檔');
  if (u8[0] !== 0x4d || u8[1] !== 0x41 || u8[2] !== 0x50) {
    throw new Error('非客戶端 MAP 標頭');
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const version = u8[3];
  const w = dv.getUint32(12, true);
  const h = dv.getUint32(16, true);
  if (w < 1 || h < 1 || w > MAX_MAP_DIM || h > MAX_MAP_DIM) {
    throw new Error(`客戶端地圖尺寸異常 (${w}x${h})`);
  }
  const cells = w * h;
  if (u8.length < 20 + cells * 6) {
    throw new Error(`客戶端地圖檔案不完整 (${u8.length} < ${20 + cells * 6})`);
  }
  const ground = new Uint16Array(cells);
  const object = new Uint16Array(cells);
  const flags = new Uint16Array(cells);
  const o0 = 20;
  const o1 = o0 + cells * 2;
  const o2 = o1 + cells * 2;
  for (let i = 0; i < cells; i++) {
    ground[i] = dv.getUint16(o0 + i * 2, true);
    object[i] = dv.getUint16(o1 + i * 2, true);
    flags[i] = dv.getUint16(o2 + i * 2, true);
  }
  return {
    kind: 'classic44',
    version,
    w,
    h,
    ground,
    object,
    flags,
  };
}

export function encodeClientMapDat(mapObj) {
  const w = Number(mapObj.w);
  const h = Number(mapObj.h);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > MAX_MAP_DIM || h > MAX_MAP_DIM) {
    throw new Error(`無效的地圖尺寸: ${w}x${h}`);
  }
  const cells = w * h;
  const out = new Uint8Array(20 + cells * 6);
  const dv = new DataView(out.buffer);
  out[0] = 0x4d; out[1] = 0x41; out[2] = 0x50; out[3] = 0x01;
  dv.setUint32(12, w, true);
  dv.setUint32(16, h, true);
  const o0 = 20;
  const o1 = o0 + cells * 2;
  const o2 = o1 + cells * 2;
  for (let i = 0; i < cells; i++) {
    dv.setUint16(o0 + i * 2, mapObj.ground[i] & 0xffff, true);
    dv.setUint16(o1 + i * 2, mapObj.object[i] & 0xffff, true);
    dv.setUint16(o2 + i * 2, mapObj.flags ? (mapObj.flags[i] & 0xffff) : 0, true);
  }
  return out;
}

export function mapToJson(mapObj) {
  return {
    format: 'cg-ls2map-json-v1',
    kind: mapObj.kind || 'classic44',
    mapId: Number(mapObj.mapId || 0),
    name: mapObj.name || '',
    encoding: mapObj.encodingUsed || mapObj.encoding || 'big5',
    w: Number(mapObj.w),
    h: Number(mapObj.h),
    bgGid: Number(mapObj.bgGid || 0),
    param56: Number(mapObj.param56 || 0),
    ground: Array.from(mapObj.ground),
    object: Array.from(mapObj.object),
    flags: mapObj.flags ? Array.from(mapObj.flags) : null,
  };
}

function expandJsonLayer(layer, cells, label) {
  if (!Array.isArray(layer)) {
    throw new Error(`JSON 缺少 ${label} 陣列`);
  }
  // Plain array
  if (layer.length === cells && typeof layer[0] !== 'object') {
    const arr = new Uint16Array(cells);
    for (let i = 0; i < cells; i++) arr[i] = Number(layer[i] || 0) & 0xffff;
    return arr;
  }
  // Optional RLE tuples: [[value, count], ...]
  if (layer.length > 0 && Array.isArray(layer[0])) {
    const arr = new Uint16Array(cells);
    let idx = 0;
    for (const pair of layer) {
      const val = Number(pair[0] || 0) & 0xffff;
      const cnt = Number(pair[1] || 0);
      const end = Math.min(cells, idx + cnt);
      arr.fill(val, idx, end);
      idx = end;
    }
    if (idx !== cells) {
      throw new Error(`${label} RLE 長度不符 (${idx} !== ${cells})`);
    }
    return arr;
  }
  throw new Error(`${label} 長度不符 (${layer.length} !== ${cells})`);
}

export function jsonToMap(json) {
  if (!json || typeof json !== 'object') throw new Error('無效的 JSON 地圖資料');
  const w = Number(json.w);
  const h = Number(json.h);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > MAX_MAP_DIM || h > MAX_MAP_DIM) {
    throw new Error(`JSON 地圖尺寸無效: ${w}x${h}`);
  }
  const cells = w * h;
  const kind = json.kind === 'extended60' ? 'extended60' : 'classic44';
  const ground = expandJsonLayer(json.ground, cells, 'ground');
  const object = expandJsonLayer(json.object, cells, 'object');
  let flags = null;
  if (kind === 'extended60') {
    flags = json.flags ? expandJsonLayer(json.flags, cells, 'flags') : new Uint16Array(cells);
  }
  return {
    kind,
    mapId: Number(json.mapId || 0) >>> 0,
    name: String(json.name ?? ''),
    encoding: json.encoding === 'gbk' ? 'gbk' : 'big5',
    w,
    h,
    bgGid: Number(json.bgGid || 0) >>> 0,
    param56: Number(json.param56 || 0) & 0xffff,
    reserved58: 0,
    extraLen: kind === 'extended60' ? 16 : 0,
    ground,
    object,
    flags,
  };
}

export function resizeMap(mapObj, newW, newH, { offsetX = 0, offsetY = 0, fillGround = 0, fillObject = 0, fillFlags = 0 } = {}) {
  const nw = Number(newW);
  const nh = Number(newH);
  if (!Number.isInteger(nw) || !Number.isInteger(nh) || nw < 1 || nh < 1 || nw > MAX_MAP_DIM || nh > MAX_MAP_DIM) {
    throw new Error(`無效的新地圖尺寸: ${nw}x${nh}`);
  }
  const ox = Math.trunc(Number(offsetX || 0));
  const oy = Math.trunc(Number(offsetY || 0));
  const nCells = nw * nh;
  const ground = new Uint16Array(nCells);
  const object = new Uint16Array(nCells);
  if (fillGround) ground.fill(fillGround & 0xffff);
  if (fillObject) object.fill(fillObject & 0xffff);
  const flags = mapObj.kind === 'extended60' || mapObj.flags ? new Uint16Array(nCells) : null;
  if (flags && fillFlags) flags.fill(fillFlags & 0xffff);

  const oldW = mapObj.w;
  const oldH = mapObj.h;
  for (let y = 0; y < oldH; y++) {
    const dy = y + oy;
    if (dy < 0 || dy >= nh) continue;
    for (let x = 0; x < oldW; x++) {
      const dx = x + ox;
      if (dx < 0 || dx >= nw) continue;
      const srcIdx = y * oldW + x;
      const dstIdx = dy * nw + dx;
      ground[dstIdx] = mapObj.ground[srcIdx];
      object[dstIdx] = mapObj.object[srcIdx];
      if (flags && mapObj.flags) {
        flags[dstIdx] = mapObj.flags[srcIdx];
      }
    }
  }

  return {
    ...mapObj,
    w: nw,
    h: nh,
    ground,
    object,
    flags,
  };
}

export function u16ArrayToBase64(u16) {
  if (!u16) return null;
  const bytes = new Uint8Array(u16.buffer, u16.byteOffset, u16.byteLength);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToU16Array(b64) {
  if (!b64) return null;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Uint16Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 2));
}
