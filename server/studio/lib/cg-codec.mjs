// CrossGate .bin codec (pure Uint8Array / DataView ESM, works in Node.js and Browser)

export const PAL_HEAD = [
  0x000000, 0x800000, 0x008000, 0x808000, 0x000080, 0x800080, 0x008080, 0xc0c0c0,
  0xc0dcc0, 0xa6caf0, 0xde0000, 0xff5f00, 0xffffa0, 0x005fd2, 0x50d2ff, 0x28e128,
];

export const PAL_TAIL = [
  0xf5c396, 0xe1a05f, 0xc37d46, 0x9b551e, 0x464137, 0x28231e, 0xfffbf0, 0xa0a0a4,
  0x808080, 0xff0000, 0x00ff00, 0xffff00, 0x0000ff, 0xff00ff, 0x00ffff, 0xffffff,
];

export const GRAPHIC_SETS = [
  { packIdx: 0, label: 'Base (Graphic_66)', info: 'GraphicInfo_66.bin', data: 'Graphic_66.bin' },
  { packIdx: 1, label: 'EX (GraphicEx_5)', info: 'GraphicInfoEx_5.bin', data: 'GraphicEx_5.bin' },
  { packIdx: 2, label: 'V3 (GraphicV3_19)', info: 'GraphicInfoV3_19.bin', data: 'GraphicV3_19.bin' },
  { packIdx: 3, label: 'PUK2 (Graphic_PUK2_2)', info: 'Puk2/GraphicInfo_PUK2_2.bin', data: 'Puk2/Graphic_PUK2_2.bin' },
  { packIdx: 4, label: 'PUK3 (Graphic_PUK3_1)', info: 'Puk3/Graphicinfo_PUK3_1.bin', data: 'Puk3/Graphic_PUK3_1.bin' },
  { packIdx: 5, label: 'Joy 125 (Graphic_Joy_125)', info: 'GraphicInfo_Joy_125.bin', data: 'Graphic_Joy_125.bin' },
  { packIdx: 6, label: 'Joy EX 81 (Graphic_Joy_EX_81)', info: 'GraphicInfo_Joy_EX_81.bin', data: 'Graphic_Joy_EX_81.bin' },
  { packIdx: 7, label: 'Joy CH1 (Graphic_Joy_CH1)', info: 'GraphicInfo_Joy_CH1.bin', data: 'Graphic_Joy_CH1.bin' },
];

export const ANIME_SETS = [
  { packIdx: 0, label: 'Base (Anime_4)', info: 'AnimeInfo_4.bin', data: 'Anime_4.bin' },
  { packIdx: 1, label: 'EX (AnimeEx_1)', info: 'AnimeInfoEx_1.Bin', data: 'AnimeEx_1.Bin' },
  { packIdx: 2, label: 'V3 (AnimeV3_8)', info: 'AnimeInfoV3_8.bin', data: 'AnimeV3_8.bin' },
  { packIdx: 3, label: 'PUK2 (Anime_PUK2_4)', info: 'Puk2/AnimeInfo_PUK2_4.bin', data: 'Puk2/Anime_PUK2_4.bin' },
  { packIdx: 4, label: 'PUK3 (Anime_PUK3_2)', info: 'Puk3/Animeinfo_PUK3_2.bin', data: 'Puk3/Anime_PUK3_2.bin' },
  { packIdx: 5, label: 'Joy 91 (Anime_Joy_91)', info: 'AnimeInfo_Joy_91.bin', data: 'Anime_Joy_91.bin' },
  { packIdx: 6, label: 'Joy EX 78 (Anime_Joy_EX_78)', info: 'AnimeInfo_Joy_EX_78.bin', data: 'Anime_Joy_EX_78.bin' },
  { packIdx: 7, label: 'Joy CH1 (Anime_Joy_CH1)', info: 'AnimeInfo_Joy_CH1.Bin', data: 'Anime_Joy_CH1.bin' },
];

export const COORDINATE_SETS = [
  { info: 'coordinateinfov3_11.bin', data: 'coordinatev3_11.bin' },
  { info: 'Puk2/coordinateinfo_puk2_1.bin', data: 'Puk2/coordinate_puk2_1.bin' },
  { info: 'Puk3/coordinateinfo_puk3_1.bin', data: 'Puk3/coordinate_puk3_1.bin' },
];

/**
 * Decode a .cgp palette (224 BGR entries mapped to indices 16..239) into Uint32Array(256) 0xAARRGGBB.
 */
export function parsePalette(u8) {
  const pal = new Uint32Array(256);
  for (let i = 0; i < 16; i++) pal[i] = 0xff000000 | PAL_HEAD[i];
  pal[0] = 0x00000000;
  if (u8) {
    for (let i = 0; i < 224 && i * 3 + 2 < u8.length; i++) {
      const b = u8[i * 3];
      const g = u8[i * 3 + 1];
      const r = u8[i * 3 + 2];
      pal[16 + i] = 0xff000000 | (r << 16) | (g << 8) | b;
    }
  }
  for (let i = 0; i < 16; i++) pal[240 + i] = 0xff000000 | PAL_TAIL[i];
  return pal;
}

/**
 * Decode a 768-byte shared BGR palette into Uint32Array(256) 0xAARRGGBB (index 0 transparent).
 */
export function parseSharedPalette(u8) {
  if (!u8 || u8.length < 6) return null;
  const pal = new Uint32Array(256);
  pal[0] = 0x00000000;
  const count = Math.min(256, Math.floor(u8.length / 3));
  for (let i = 1; i < count; i++) {
    const b = u8[i * 3];
    const g = u8[i * 3 + 1];
    const r = u8[i * 3 + 2];
    pal[i] = 0xff000000 | (r << 16) | (g << 8) | b;
  }
  return pal;
}

/**
 * JSS run-length decoder matching cg-plain.exe.
 */
export function rleDecode(data, total) {
  const out = new Uint8Array(total);
  let p = 0;
  let idx = 0;
  const next = () => (p < data.length ? data[p++] : 0);
  while (p < data.length && idx < total) {
    const head = data[p++];
    let repeat;
    if (head & 0x80) {
      const col = (head & 0x40) ? 0 : next();
      if (head & 0x20) {
        repeat = ((head & 0x0f) << 16) | (next() << 8) | next();
      } else if (head & 0x10) {
        repeat = ((head & 0x0f) << 8) | next();
      } else {
        repeat = head & 0x0f;
      }
      const end = Math.min(total, idx + repeat);
      out.fill(col, idx, end);
      idx = end;
    } else {
      if (head & 0x10) {
        repeat = ((head & 0x0f) << 8) | next();
      } else {
        repeat = head & 0x0f;
      }
      const end = Math.min(total, idx + repeat);
      while (idx < end) out[idx++] = next();
    }
  }
  return out;
}

/**
 * JSS run-length encoder (exact inverse of rleDecode).
 * Non-zero colored runs place the color byte BEFORE extended length bytes.
 */
export function rleEncode(src) {
  const n = src.length;
  if (n === 0) return new Uint8Array(0);
  const out = [];
  const literals = [];

  const flushLiterals = () => {
    let off = 0;
    while (off < literals.length) {
      const chunk = Math.min(4095, literals.length - off);
      if (chunk <= 15) {
        out.push(chunk);
      } else {
        out.push(0x10 | (chunk >> 8), chunk & 0xff);
      }
      for (let k = 0; k < chunk; k++) {
        out.push(literals[off + k]);
      }
      off += chunk;
    }
    literals.length = 0;
  };

  const emitRun = (col, count) => {
    let rem = count;
    while (rem > 0) {
      const chunk = Math.min(1048575, rem);
      if (col === 0) {
        if (chunk <= 15) {
          out.push(0xc0 | chunk);
        } else if (chunk <= 4095) {
          out.push(0xd0 | (chunk >> 8), chunk & 0xff);
        } else {
          out.push(0xe0 | (chunk >> 16), (chunk >> 8) & 0xff, chunk & 0xff);
        }
      } else {
        if (chunk <= 15) {
          out.push(0x80 | chunk, col);
        } else if (chunk <= 4095) {
          out.push(0x90 | (chunk >> 8), col, chunk & 0xff);
        } else {
          out.push(0xa0 | (chunk >> 16), col, (chunk >> 8) & 0xff, chunk & 0xff);
        }
      }
      rem -= chunk;
    }
  };

  let i = 0;
  while (i < n) {
    const val = src[i];
    let runLen = 1;
    while (i + runLen < n && src[i + runLen] === val && runLen < 1048575) {
      runLen++;
    }

    // Zero runs are always cheaper as RLE (1 byte for <=15, 2 bytes for <=4095).
    // Non-zero runs are cheaper as RLE when runLen >= 3 (or runLen === 2 when no pending literals).
    if (val === 0 || runLen >= 3 || (runLen === 2 && literals.length === 0)) {
      flushLiterals();
      emitRun(val, runLen);
      i += runLen;
    } else {
      literals.push(val);
      i++;
    }
  }
  flushLiterals();
  return new Uint8Array(out);
}

/**
 * Parse an "RD" graphic payload into top-down pixels and optional inner palette.
 */
export function parseGraphic(u8) {
  if (!u8 || u8.length < 16 || u8[0] !== 0x52 || u8[1] !== 0x44) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const ver = u8[2];
  const unk3 = u8[3];
  const w = dv.getUint32(4, true);
  const h = dv.getUint32(8, true);
  const len = dv.getUint32(12, true);
  const hasInnerPal = (ver & 2) !== 0;
  const headLen = hasInnerPal ? 20 : 16;
  if (u8.length < headLen || w === 0 || h === 0 || w * h > 16777216) return null;
  const innerPalLen = hasInnerPal ? dv.getUint32(16, true) : 0;
  const pixelBytes = w * h;
  const total = pixelBytes + innerPalLen;
  const bodyEnd = len > headLen ? Math.min(u8.length, len) : u8.length;
  const body = u8.subarray(headLen, bodyEnd);
  const out = (ver & 1) ? rleDecode(body, total) : body.subarray(0, total);

  // "RD" bitmaps are stored bottom-up
  const pixels = new Uint8Array(pixelBytes);
  const availRows = Math.min(h, Math.floor(out.length / Math.max(1, w)));
  for (let y = 0; y < availRows; y++) {
    pixels.set(out.subarray(y * w, (y + 1) * w), (h - 1 - y) * w);
  }

  let innerPalette = null;
  let innerPaletteBgr = null;
  if (hasInnerPal && innerPalLen > 0 && out.length >= pixelBytes + 3) {
    innerPalette = new Uint32Array(256);
    innerPalette[0] = 0x00000000;
    const palBytes = out.subarray(pixelBytes, Math.min(out.length, total));
    innerPaletteBgr = new Uint8Array(palBytes.length);
    innerPaletteBgr.set(palBytes);
    const count = Math.min(256, Math.floor(palBytes.length / 3));
    for (let i = 1; i < count; i++) {
      const b = palBytes[i * 3];
      const g = palBytes[i * 3 + 1];
      const r = palBytes[i * 3 + 2];
      innerPalette[i] = 0xff000000 | (r << 16) | (g << 8) | b;
    }
  }

  return { w, h, ver, unk3, len, innerPalLen, pixels, innerPalette, innerPaletteBgr };
}

/**
 * Encode top-down indexed pixels (+ optional BGR inner palette) into an "RD" payload.
 */
export function encodeGraphic({ w, h, pixels, innerPaletteBgr = null, compress = true, unk3 = 16 }) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    throw new Error(`Invalid dimensions: ${w}x${h}`);
  }
  const pixelBytes = w * h;
  if (!pixels || pixels.length < pixelBytes) {
    throw new Error(`Pixel buffer too small: expected ${pixelBytes}, got ${pixels ? pixels.length : 0}`);
  }

  const hasInnerPal = Boolean(innerPaletteBgr && innerPaletteBgr.length > 0);
  const innerPalLen = hasInnerPal ? innerPaletteBgr.length : 0;
  const rawStream = new Uint8Array(pixelBytes + innerPalLen);

  // Flip rows bottom-up for RD storage
  for (let y = 0; y < h; y++) {
    const srcRow = (h - 1 - y) * w;
    rawStream.set(pixels.subarray(srcRow, srcRow + w), y * w);
  }
  if (hasInnerPal) {
    rawStream.set(innerPaletteBgr, pixelBytes);
  }

  const body = compress ? rleEncode(rawStream) : rawStream;
  const headLen = hasInnerPal ? 20 : 16;
  const totalLen = headLen + body.length;
  const ver = (compress ? 1 : 0) | (hasInnerPal ? 2 : 0);

  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  out[0] = 0x52; // 'R'
  out[1] = 0x44; // 'D'
  out[2] = ver;
  out[3] = unk3 & 0xff;
  dv.setUint32(4, w >>> 0, true);
  dv.setUint32(8, h >>> 0, true);
  dv.setUint32(12, totalLen >>> 0, true);
  if (hasInnerPal) {
    dv.setUint32(16, innerPalLen >>> 0, true);
  }
  out.set(body, headLen);
  return out;
}

/**
 * Convert indexed pixels + 0xAARRGGBB palette into Uint8ClampedArray RGBA bytes.
 */
export function renderIndexedToRgba(pixels, palette) {
  const rgba = new Uint8ClampedArray(pixels.length * 4);
  for (let i = 0; i < pixels.length; i++) {
    const c = palette[pixels[i]] >>> 0;
    const o = i * 4;
    rgba[o] = (c >>> 16) & 0xff;
    rgba[o + 1] = (c >>> 8) & 0xff;
    rgba[o + 2] = c & 0xff;
    rgba[o + 3] = (c >>> 24) & 0xff;
  }
  return rgba;
}

/**
 * Parse a 28-byte packet header + RD payload returned by /api/graphic/:pack/:recId/packet.
 */
export function parseSpritePacket(u8) {
  if (!u8 || u8.length < 44) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const meta = {
    packIdx: dv.getUint32(0, true),
    recId: dv.getUint32(4, true),
    xoff: dv.getInt32(8, true),
    yoff: dv.getInt32(12, true),
    w: dv.getInt32(16, true),
    h: dv.getInt32(20, true),
    tileEast: u8[24],
    tileSouth: u8[25],
    flags: dv.getUint16(26, true),
    tileId: dv.byteLength >= 32 ? 0 : 0, // tileId sent via headers or metadata JSON if needed
  };
  const g = parseGraphic(u8.subarray(28));
  if (!g) return null;
  return { ...meta, ...g };
}

/**
 * Parse a 40-byte GraphicInfo record at byte offset.
 */
export function parseGraphicInfoAt(u8, off) {
  const dv = new DataView(u8.buffer, u8.byteOffset + off, 40);
  return {
    recId: dv.getUint32(0, true),
    addr: dv.getUint32(4, true),
    len: dv.getUint32(8, true),
    xoff: dv.getInt32(12, true),
    yoff: dv.getInt32(16, true),
    w: dv.getInt32(20, true),
    h: dv.getInt32(24, true),
    tileEast: u8[off + 28],
    tileSouth: u8[off + 29],
    flags: dv.getUint16(30, true),
    reserved: dv.getUint32(32, true),
    tileId: dv.getUint32(36, true),
  };
}

/**
 * Encode a 40-byte GraphicInfo record.
 */
export function encodeGraphicInfoRecord(rec) {
  const buf = new Uint8Array(40);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, (rec.recId ?? 0) >>> 0, true);
  dv.setUint32(4, (rec.addr ?? 0) >>> 0, true);
  dv.setUint32(8, (rec.len ?? 0) >>> 0, true);
  dv.setInt32(12, (rec.xoff ?? 0) | 0, true);
  dv.setInt32(16, (rec.yoff ?? 0) | 0, true);
  dv.setInt32(20, (rec.w ?? 0) | 0, true);
  dv.setInt32(24, (rec.h ?? 0) | 0, true);
  buf[28] = (rec.tileEast ?? 1) & 0xff;
  buf[29] = (rec.tileSouth ?? 1) & 0xff;
  dv.setUint16(30, (rec.flags ?? 0) & 0xffff, true);
  dv.setUint32(32, (rec.reserved ?? 0) >>> 0, true);
  dv.setUint32(36, (rec.tileId ?? 0) >>> 0, true);
  return buf;
}

/**
 * Parse Anime_*.bin block sequence.
 */
export function parseAnimeBlocks(u8, count, unk = 0) {
  if (!u8 || !u8.length || !count) return [];
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const hdrLen = unk === 1 ? 20 : 12;
  const blocks = [];
  let o = 0;
  for (let i = 0; i < count && o + hdrLen <= u8.length; i++) {
    const dir = dv.getUint16(o, true);
    const action = dv.getUint16(o + 2, true);
    const msTotal = dv.getUint32(o + 4, true);
    const fc = dv.getUint32(o + 8, true);
    const extra0 = unk === 1 ? dv.getUint32(o + 12, true) : 0;
    const extra1 = unk === 1 ? dv.getUint32(o + 16, true) : 0;
    const palIdx = unk === 1 ? (extra0 & 0xffff) : 0;
    o += hdrLen;
    if (fc > 4096 || o + fc * 10 > u8.length) break;
    const frames = [];
    for (let f = 0; f < fc; f++, o += 10) {
      frames.push({
        gid: dv.getUint32(o, true),
        dx: dv.getInt16(o + 4, true),
        dy: dv.getInt16(o + 6, true),
        trigger: dv.getUint16(o + 8, true),
      });
    }
    const msPerFrame = fc > 0 ? Math.max(20, msTotal / fc) : 1000;
    blocks.push({ dir, action, msTotal, msPerFrame, palIdx, extra0, extra1, frames });
  }
  return blocks;
}

/**
 * Encode Anime_*.bin blocks back into binary bytes.
 */
export function encodeAnimeBlocks(blocks, unk = 0) {
  const hdrLen = unk === 1 ? 20 : 12;
  let totalBytes = 0;
  for (const blk of blocks) {
    const fc = Array.isArray(blk.frames) ? blk.frames.length : 0;
    totalBytes += hdrLen + fc * 10;
  }
  const out = new Uint8Array(totalBytes);
  const dv = new DataView(out.buffer);
  let o = 0;
  for (const blk of blocks) {
    const frames = Array.isArray(blk.frames) ? blk.frames : [];
    const fc = frames.length;
    const msTotal = blk.msTotal != null
      ? (blk.msTotal >>> 0)
      : Math.max(20, Math.round((blk.msPerFrame || 120) * Math.max(1, fc))) >>> 0;
    dv.setUint16(o, (blk.dir ?? 0) & 0xffff, true);
    dv.setUint16(o + 2, (blk.action ?? 0) & 0xffff, true);
    dv.setUint32(o + 4, msTotal, true);
    dv.setUint32(o + 8, fc >>> 0, true);
    if (unk === 1) {
      const palIdx = (blk.palIdx ?? 0) & 0xffff;
      const extra0 = blk.extra0 != null ? ((blk.extra0 & 0xffff0000) | palIdx) >>> 0 : palIdx;
      const extra1 = (blk.extra1 ?? 0) >>> 0;
      dv.setUint32(o + 12, extra0, true);
      dv.setUint32(o + 16, extra1, true);
    }
    o += hdrLen;
    for (const f of frames) {
      dv.setUint32(o, (f.gid ?? 0) >>> 0, true);
      dv.setInt16(o + 4, (f.dx ?? 0) | 0, true);
      dv.setInt16(o + 6, (f.dy ?? 0) | 0, true);
      dv.setUint16(o + 8, (f.trigger ?? 0) & 0xffff, true);
      o += 10;
    }
  }
  return out;
}

/**
 * LZO1X decompressor for data/CGLoadSpr.dbf shared palette table.
 */
export function lzo1xDecompress(src, expectedLen = 8192) {
  const out = new Uint8Array(Math.max(1024, expectedLen * 2));
  let op = 0;
  let ip = 0;
  const n = src.length;
  const pushLiteral = (count) => {
    for (let i = 0; i < count && ip < n; i++) out[op++] = src[ip++];
  };
  const copyMatch = (mPos, mLen) => {
    for (let i = 0; i < mLen; i++) out[op++] = out[mPos++];
  };

  let firstLiteralRun = false;
  let t = src[ip];
  if (t > 17) {
    ip++;
    t -= 17;
    pushLiteral(t);
    if (t < 4) {
      t = src[ip++];
    } else {
      firstLiteralRun = true;
    }
  }

  while (ip < n) {
    if (firstLiteralRun) {
      firstLiteralRun = false;
      t = src[ip++];
      if (t < 16) {
        const mPos = op - 0x801 - (t >> 2) - (src[ip++] << 2);
        copyMatch(mPos, 3);
        t = src[ip - 2] & 3;
        if (t === 0) continue;
        pushLiteral(t);
        t = src[ip++];
      }
    } else {
      t = src[ip++];
      if (t < 16) {
        if (t === 0) {
          while (src[ip] === 0) { t += 255; ip++; }
          t += 15 + src[ip++];
        }
        pushLiteral(t + 3);
        t = src[ip++];
        if (t < 16) {
          const mPos = op - 0x801 - (t >> 2) - (src[ip++] << 2);
          copyMatch(mPos, 3);
          t = src[ip - 2] & 3;
          if (t === 0) continue;
          pushLiteral(t);
          t = src[ip++];
        }
      }
    }

    for (;;) {
      if (t >= 64) {
        const mPos = op - 1 - ((t >> 2) & 7) - (src[ip++] << 3);
        copyMatch(mPos, (t >> 5) + 1);
      } else if (t >= 32) {
        t &= 31;
        if (t === 0) {
          while (src[ip] === 0) { t += 255; ip++; }
          t += 31 + src[ip++];
        }
        const mPos = op - 1 - (src[ip] >> 2) - (src[ip + 1] << 6);
        ip += 2;
        copyMatch(mPos, t + 2);
      } else if (t >= 16) {
        let mPos = op - ((t & 8) << 11);
        t &= 7;
        if (t === 0) {
          while (src[ip] === 0) { t += 255; ip++; }
          t += 7 + src[ip++];
        }
        mPos -= (src[ip] >> 2) + (src[ip + 1] << 6);
        ip += 2;
        if (mPos === op) return out.subarray(0, op);
        copyMatch(mPos - 0x4000, t + 2);
      } else {
        const mPos = op - 1 - (t >> 2) - (src[ip++] << 2);
        copyMatch(mPos, 2);
      }
      t = src[ip - 2] & 3;
      if (t === 0) break;
      pushLiteral(t);
      t = src[ip++];
    }
  }
  return out.subarray(0, op);
}
