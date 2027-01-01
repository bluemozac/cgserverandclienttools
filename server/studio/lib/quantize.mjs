// Pure ESM 8-bit palette quantization (Median-Cut + optional Floyd-Steinberg dithering)
// Works identically in Node.js and browser ES modules.

function colorDistSq(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return dr * dr + dg * dg + db * db;
}

function findNearestIndex(r, g, b, palRgb, palLen) {
  let bestIdx = 1;
  let bestDist = Infinity;
  for (let i = 1; i < palLen; i++) {
    const o = i * 3;
    const d = colorDistSq(r, g, b, palRgb[o], palRgb[o + 1], palRgb[o + 2]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
      if (d === 0) break;
    }
  }
  return bestIdx;
}

function mapPixelsWithPalette(rgba, w, h, palRgb, palLen, alphaThreshold, dither) {
  const n = w * h;
  const pixels = new Uint8Array(n);
  const nearestCache = new Map();

  const lookup = (r, g, b) => {
    const key = (r << 16) | (g << 8) | b;
    let idx = nearestCache.get(key);
    if (idx === undefined) {
      idx = findNearestIndex(r, g, b, palRgb, palLen);
      if (nearestCache.size < 65536) nearestCache.set(key, idx);
    }
    return idx;
  };

  if (!dither) {
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      if (rgba[o + 3] < alphaThreshold) {
        pixels[i] = 0;
      } else {
        pixels[i] = lookup(rgba[o], rgba[o + 1], rgba[o + 2]);
      }
    }
    return pixels;
  }

  // Floyd-Steinberg dithering on opaque pixels only (never diffuses into transparent pixels)
  const buf = new Float32Array(n * 3);
  const opaque = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (rgba[o + 3] >= alphaThreshold) {
      opaque[i] = 1;
      buf[i * 3] = rgba[o];
      buf[i * 3 + 1] = rgba[o + 1];
      buf[i * 3 + 2] = rgba[o + 2];
    }
  }

  const clampByte = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
  const addErr = (nx, ny, er, eg, eb, weight) => {
    if (nx < 0 || nx >= w || ny < 0 || ny >= h) return;
    const ni = ny * w + nx;
    if (!opaque[ni]) return;
    const bo = ni * 3;
    buf[bo] += er * weight;
    buf[bo + 1] += eg * weight;
    buf[bo + 2] += eb * weight;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!opaque[i]) {
        pixels[i] = 0;
        continue;
      }
      const bo = i * 3;
      const r = clampByte(buf[bo]);
      const g = clampByte(buf[bo + 1]);
      const b = clampByte(buf[bo + 2]);
      const idx = lookup(r, g, b);
      pixels[i] = idx;

      const po = idx * 3;
      const er = r - palRgb[po];
      const eg = g - palRgb[po + 1];
      const eb = b - palRgb[po + 2];
      addErr(x + 1, y, er, eg, eb, 7 / 16);
      addErr(x - 1, y + 1, er, eg, eb, 3 / 16);
      addErr(x, y + 1, er, eg, eb, 5 / 16);
      addErr(x + 1, y + 1, er, eg, eb, 1 / 16);
    }
  }
  return pixels;
}

/**
 * Median-Cut quantization of RGBA pixels into up to 255 opaque colors (index 0 reserved for transparency).
 */
export function quantizeRgbaToInnerPalette(rgba, w, h, options = {}) {
  const alphaThreshold = options.alphaThreshold ?? 128;
  const dither = Boolean(options.dither);
  const n = w * h;

  // Histogram of unique opaque RGB colors
  const colorCounts = new Map();
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (rgba[o + 3] < alphaThreshold) continue;
    const rgb = (rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2];
    colorCounts.set(rgb, (colorCounts.get(rgb) || 0) + 1);
  }

  const uniqueColors = colorCounts.size;
  const palRgb = new Uint8Array(256 * 3); // index 0 = 0,0,0
  const innerPaletteBgr = new Uint8Array(256 * 3);
  const palette = new Uint32Array(256);
  palette[0] = 0x00000000;

  if (uniqueColors === 0) {
    return {
      pixels: new Uint8Array(n),
      innerPaletteBgr,
      palette,
      uniqueColors: 0,
    };
  }

  let palCount = 1;
  if (uniqueColors <= 255) {
    for (const rgb of colorCounts.keys()) {
      const r = (rgb >>> 16) & 0xff;
      const g = (rgb >>> 8) & 0xff;
      const b = rgb & 0xff;
      const po = palCount * 3;
      palRgb[po] = r;
      palRgb[po + 1] = g;
      palRgb[po + 2] = b;
      innerPaletteBgr[po] = b;
      innerPaletteBgr[po + 1] = g;
      innerPaletteBgr[po + 2] = r;
      palette[palCount] = 0xff000000 | (r << 16) | (g << 8) | b;
      palCount++;
    }
  } else {
    // Build weighted color entries for Median-Cut
    const entries = [];
    for (const [rgb, count] of colorCounts) {
      entries.push({
        r: (rgb >>> 16) & 0xff,
        g: (rgb >>> 8) & 0xff,
        b: rgb & 0xff,
        count,
      });
    }

    const computeBounds = (items) => {
      let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
      let totalWeight = 0;
      for (const it of items) {
        if (it.r < minR) minR = it.r;
        if (it.r > maxR) maxR = it.r;
        if (it.g < minG) minG = it.g;
        if (it.g > maxG) maxG = it.g;
        if (it.b < minB) minB = it.b;
        if (it.b > maxB) maxB = it.b;
        totalWeight += it.count;
      }
      const rSpan = maxR - minR;
      const gSpan = maxG - minG;
      const bSpan = maxB - minB;
      const maxSpan = Math.max(rSpan, gSpan, bSpan);
      const axis = maxSpan === gSpan ? 'g' : maxSpan === rSpan ? 'r' : 'b';
      return { items, maxSpan, axis, totalWeight };
    };

    const buckets = [computeBounds(entries)];
    while (buckets.length < 255) {
      let bestIdx = -1;
      let bestScore = -1;
      for (let i = 0; i < buckets.length; i++) {
        const b = buckets[i];
        if (b.items.length < 2 || b.maxSpan === 0) continue;
        const score = b.maxSpan * Math.log2(b.totalWeight + 1);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) break;

      const target = buckets.splice(bestIdx, 1)[0];
      const axis = target.axis;
      target.items.sort((a, b) => a[axis] - b[axis]);

      // Split near weighted median
      let halfWeight = target.totalWeight / 2;
      let acc = 0;
      let split = 1;
      for (let i = 0; i < target.items.length - 1; i++) {
        acc += target.items[i].count;
        if (acc >= halfWeight) {
          split = i + 1;
          break;
        }
      }
      buckets.push(computeBounds(target.items.slice(0, split)));
      buckets.push(computeBounds(target.items.slice(split)));
    }

    for (const b of buckets) {
      let sr = 0, sg = 0, sb = 0, sw = 0;
      for (const it of b.items) {
        sr += it.r * it.count;
        sg += it.g * it.count;
        sb += it.b * it.count;
        sw += it.count;
      }
      const r = Math.round(sr / sw);
      const g = Math.round(sg / sw);
      const bl = Math.round(sb / sw);
      const po = palCount * 3;
      palRgb[po] = r;
      palRgb[po + 1] = g;
      palRgb[po + 2] = bl;
      innerPaletteBgr[po] = bl;
      innerPaletteBgr[po + 1] = g;
      innerPaletteBgr[po + 2] = r;
      palette[palCount] = 0xff000000 | (r << 16) | (g << 8) | bl;
      palCount++;
    }
  }

  const pixels = mapPixelsWithPalette(rgba, w, h, palRgb, palCount, alphaThreshold, dither);
  return {
    pixels,
    innerPaletteBgr,
    palette,
    uniqueColors,
  };
}

/**
 * Quantize RGBA pixels onto an existing 256-entry 0xAARRGGBB palette (index 0 transparent).
 */
export function quantizeRgbaToExternalPalette(rgba, w, h, palette, options = {}) {
  const alphaThreshold = options.alphaThreshold ?? 128;
  const dither = Boolean(options.dither);
  const palRgb = new Uint8Array(256 * 3);
  for (let i = 1; i < 256; i++) {
    const c = palette[i] >>> 0;
    palRgb[i * 3] = (c >>> 16) & 0xff;
    palRgb[i * 3 + 1] = (c >>> 8) & 0xff;
    palRgb[i * 3 + 2] = c & 0xff;
  }
  const pixels = mapPixelsWithPalette(rgba, w, h, palRgb, 256, alphaThreshold, dither);
  return { pixels };
}
