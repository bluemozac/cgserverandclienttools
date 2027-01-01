import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
/* ======================== PURE JS PNG ENCODER (RGBA -> PNG) ======================== */
const CRC_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        tbl[n] = c >>> 0;
    }
    return tbl;
})();
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
}
export function encodeRGBAtoPNG(width, height, rgba) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    const stride = width * 4;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        raw[y * (stride + 1)] = 0; // filter None
        raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    }
    const idat = zlib.deflateSync(raw, { level: 6 });
    return Buffer.concat([
        sig,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}
/* ======================== CROSSGATE PALETTE & RD RLE DECODER ======================== */
function buildDefaultPalette() {
    const pal = new Uint8Array(256 * 3);
    // Indices 0..15: 0 is transparent, 1 is dark shadow/black in newer CG sprites
    const sys16 = [
        [0, 0, 0], [16, 16, 16], [0, 128, 0], [128, 128, 0],
        [0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192],
        [192, 220, 192], [166, 202, 240], [222, 0, 0], [255, 95, 0],
        [255, 255, 160], [210, 95, 0], [255, 210, 80], [40, 225, 40],
    ];
    for (let i = 0; i < 16; i++) {
        pal[i * 3] = sys16[i][0];
        pal[i * 3 + 1] = sys16[i][1];
        pal[i * 3 + 2] = sys16[i][2];
    }
    for (let i = 16; i < 256; i++) {
        pal[i * 3] = i;
        pal[i * 3 + 1] = i;
        pal[i * 3 + 2] = i;
    }
    return pal;
}
function loadPaletteFile(cgpPath) {
    const pal = buildDefaultPalette();
    try {
        const buf = fs.readFileSync(cgpPath);
        if (buf.length === 768) {
            for (let i = 0; i < 256; i++) {
                pal[i * 3] = buf[i * 3 + 2];
                pal[i * 3 + 1] = buf[i * 3 + 1];
                pal[i * 3 + 2] = buf[i * 3];
            }
        }
        else if (buf.length >= 708) {
            for (let i = 0; i < 236; i++) {
                const idx = i + 16;
                pal[idx * 3] = buf[i * 3 + 2];
                pal[idx * 3 + 1] = buf[i * 3 + 1];
                pal[idx * 3 + 2] = buf[i * 3];
            }
        }
    }
    catch {
        // fallback
    }
    return pal;
}
function decodeRleIndices(data, pixelCount) {
    const out = new Uint8Array(pixelCount);
    let src = 0;
    let dst = 0;
    while (src < data.length && dst < pixelCount) {
        const head = data[src++];
        const high = head & 0xf0;
        const low = head & 0x0f;
        if (head < 0x10) {
            const len = low;
            for (let i = 0; i < len && src < data.length && dst < pixelCount; i++) {
                out[dst++] = data[src++];
            }
        }
        else if (head < 0x20) {
            if (src >= data.length)
                break;
            const len = (low << 8) | data[src++];
            for (let i = 0; i < len && src < data.length && dst < pixelCount; i++) {
                out[dst++] = data[src++];
            }
        }
        else if (head < 0x30) {
            if (src + 1 >= data.length)
                break;
            const len = (low << 16) | (data[src++] << 8) | data[src++];
            for (let i = 0; i < len && src < data.length && dst < pixelCount; i++) {
                out[dst++] = data[src++];
            }
        }
        else if (high === 0x80) {
            if (src >= data.length)
                break;
            const color = data[src++];
            for (let i = 0; i < low && dst < pixelCount; i++)
                out[dst++] = color;
        }
        else if (high === 0x90) {
            if (src + 1 >= data.length)
                break;
            const color = data[src++];
            const len = (low << 8) | data[src++];
            for (let i = 0; i < len && dst < pixelCount; i++)
                out[dst++] = color;
        }
        else if (high === 0xa0) {
            if (src + 2 >= data.length)
                break;
            const color = data[src++];
            const len = (low << 16) | (data[src++] << 8) | data[src++];
            for (let i = 0; i < len && dst < pixelCount; i++)
                out[dst++] = color;
        }
        else if (high === 0xc0) {
            dst = Math.min(pixelCount, dst + low);
        }
        else if (high === 0xd0) {
            if (src >= data.length)
                break;
            const len = (low << 8) | data[src++];
            dst = Math.min(pixelCount, dst + len);
        }
        else if (high === 0xe0) {
            if (src + 1 >= data.length)
                break;
            const len = (low << 16) | (data[src++] << 8) | data[src++];
            dst = Math.min(pixelCount, dst + len);
        }
        else {
            break;
        }
    }
    return out;
}
function getPackKey(filePath, prefix) {
    const dir = path.dirname(filePath).toLowerCase();
    const base = path.basename(filePath);
    const re = new RegExp(`^${prefix}`, 'i');
    const stripped = base
        .replace(re, '')
        .replace(/\.bin$/i, '')
        .replace(/_\d+$/, '')
        .toLowerCase();
    return `${dir}::${stripped}`;
}
function getPackPriority(filePath) {
    const lower = path.basename(filePath).toLowerCase();
    if (/^graphicinfo_\d+\.bin$/.test(lower))
        return 1; // CG1 Base first
    if (/^graphicinfoex_\d+\.bin$/.test(lower))
        return 2;
    if (lower.includes('puk2'))
        return 3;
    if (lower.includes('puk3'))
        return 4;
    if (lower.includes('v3'))
        return 5;
    if (lower.includes('joy_ch1'))
        return 7;
    if (lower.includes('joy_ex'))
        return 8;
    if (lower.includes('joy'))
        return 6;
    return 9;
}
export class CgBinArchiveIndex {
    /** Global static graphic / item icon index keyed strictly by GraphicInfo.mapId (offset 36) */
    mapGraphics = new Map();
    /** Global monster/NPC animation index keyed by AnimeInfo.animeId -> resolved GraphicRecord from its OWN paired archive */
    animeGraphics = new Map();
    totalGraphicsCount = 0;
    palette = buildDefaultPalette();
    pngCache = new Map();
    constructor(rootDir) {
        this.scanDirectory(rootDir);
    }
    scanDirectory(rootDir) {
        if (!fs.existsSync(rootDir))
            return;
        const allFiles = [];
        const walk = (d, depth = 0) => {
            if (depth > 3)
                return;
            for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
                const full = path.join(d, ent.name);
                if (ent.isDirectory()) {
                    // Skip unrelated large folders like bgm/se/cg-asset-studio
                    const low = ent.name.toLowerCase();
                    if (low === 'bgm' || low === 'se' || low === 'cg-asset-studio')
                        continue;
                    walk(full, depth + 1);
                }
                else {
                    allFiles.push(full);
                }
            }
        };
        try {
            walk(rootDir);
        }
        catch {
            return;
        }
        // 1. Load palette (prefer palet_00.cgp)
        const palFile = allFiles.find((f) => /palet_00\.cgp$/i.test(f)) ||
            allFiles.find((f) => /\.cgp$/i.test(f));
        if (palFile) {
            this.palette = loadPaletteFile(palFile);
        }
        // 2. Build isolated ArchivePacks for every GraphicInfo*.bin + Graphic*.bin pair (sorted by priority)
        const packs = new Map();
        const infoFiles = allFiles
            .filter((f) => /^graphicinfo[^\\/]*\.bin$/i.test(path.basename(f)))
            .sort((a, b) => getPackPriority(a) - getPackPriority(b));
        for (const infoPath of infoFiles) {
            const dir = path.dirname(infoPath);
            const base = path.basename(infoPath);
            const expectedData = base.replace(/^graphicinfo/i, 'Graphic');
            // Case-insensitive match in same directory
            const dataPath = allFiles.find((f) => path.dirname(f).toLowerCase() === dir.toLowerCase() && path.basename(f).toLowerCase() === expectedData.toLowerCase());
            if (!dataPath)
                continue;
            const packKey = getPackKey(infoPath, 'GraphicInfo');
            const localById = new Map();
            try {
                const buf = fs.readFileSync(infoPath);
                const recSize = 40;
                const count = Math.floor(buf.length / recSize);
                for (let i = 0; i < count; i++) {
                    const off = i * recSize;
                    const id = buf.readUInt32LE(off);
                    const addr = buf.readUInt32LE(off + 4);
                    const size = buf.readUInt32LE(off + 8);
                    const width = buf.readUInt32LE(off + 20);
                    const height = buf.readUInt32LE(off + 24);
                    const mapId = buf.readUInt32LE(off + 36);
                    if (width === 0 || height === 0 || width > 2048 || height > 2048 || size === 0)
                        continue;
                    const rec = { graphicPath: dataPath, addr, size, width, height };
                    localById.set(id, rec);
                    // Also index by positional index if id differs
                    if (!localById.has(i))
                        localById.set(i, rec);
                    this.totalGraphicsCount++;
                    // Register into global mapId index (used by ItemSet / Map tiles / Static objects).
                    // Earlier-priority packs (CG1 Base -> Ex -> PUK2 -> ...) take precedence so expansions don't clobber base item icons.
                    if (mapId > 0 && !this.mapGraphics.has(mapId)) {
                        this.mapGraphics.set(mapId, rec);
                    }
                }
            }
            catch {
                // skip
            }
            packs.set(packKey, {
                packKey,
                priority: getPackPriority(infoPath),
                graphicDataPath: dataPath,
                localById,
            });
        }
        // 3. Pair every AnimeInfo*.bin + Anime*.bin STRICTLY with its matching ArchivePack!
        const animeInfoFiles = allFiles
            .filter((f) => /^animeinfo[^\\/]*\.bin$/i.test(path.basename(f)))
            .sort((a, b) => getPackPriority(a.replace(/animeinfo/i, 'graphicinfo')) - getPackPriority(b.replace(/animeinfo/i, 'graphicinfo')));
        for (const aInfoPath of animeInfoFiles) {
            const dir = path.dirname(aInfoPath);
            const base = path.basename(aInfoPath);
            const expectedAnimeData = base.replace(/^animeinfo/i, 'Anime');
            const aDataPath = allFiles.find((f) => path.dirname(f).toLowerCase() === dir.toLowerCase() && path.basename(f).toLowerCase() === expectedAnimeData.toLowerCase());
            if (!aDataPath)
                continue;
            const packKey = getPackKey(aInfoPath, 'AnimeInfo');
            const pack = packs.get(packKey);
            if (!pack)
                continue;
            try {
                const infoBuf = fs.readFileSync(aInfoPath);
                const dataBuf = fs.readFileSync(aDataPath);
                const recSize = 12;
                const count = Math.floor(infoBuf.length / recSize);
                for (let i = 0; i < count; i++) {
                    const off = i * recSize;
                    const animeId = infoBuf.readUInt32LE(off);
                    const addr = infoBuf.readUInt32LE(off + 4);
                    const dirCount = infoBuf.readUInt16LE(off + 8);
                    const verFlag = infoBuf.readUInt16LE(off + 10);
                    if (dirCount === 0 || addr + 20 > dataBuf.length)
                        continue;
                    // Auto-detect 20-byte header (PUK2 / PUK3 / V3 / Joy: verFlag===1 or 0xFFFFFFFF at +16) vs 12-byte header (Base / Ex)
                    const has20Hdr = verFlag === 1 ||
                        (addr + 20 <= dataBuf.length && dataBuf.readUInt32LE(addr + 16) === 0xffffffff);
                    const hdrSize = has20Hdr ? 20 : 12;
                    let p = addr;
                    let pickedGraphicIdx = -1;
                    let pickedScore = -1;
                    for (let d = 0; d < Math.min(dirCount, 128) && p + hdrSize <= dataBuf.length; d++) {
                        const direction = dataBuf.readUInt16LE(p);
                        const action = dataBuf.readUInt16LE(p + 2);
                        const frameCount = dataBuf.readUInt32LE(p + 8);
                        const framesStart = p + hdrSize;
                        if (frameCount > 0 && framesStart + 4 <= dataBuf.length) {
                            const gIdx = dataBuf.readUInt32LE(framesStart);
                            // Score best idle/stand pose facing front-right/front-left (action 0 = stand, dir 5/6/4 = classic CG 3/4 view!)
                            let sc = 1;
                            if (action === 0)
                                sc += 100;
                            else if (action === 1)
                                sc += 40;
                            if (direction === 5 || direction === 6)
                                sc += 30;
                            else if (direction === 4 || direction === 0)
                                sc += 20;
                            if (sc > pickedScore && pack.localById.has(gIdx)) {
                                pickedScore = sc;
                                pickedGraphicIdx = gIdx;
                            }
                        }
                        p = framesStart + frameCount * 10;
                    }
                    if (pickedGraphicIdx >= 0) {
                        const rec = pack.localById.get(pickedGraphicIdx);
                        if (rec && !this.animeGraphics.has(animeId)) {
                            this.animeGraphics.set(animeId, rec);
                        }
                    }
                }
            }
            catch {
                // skip
            }
        }
    }
    renderGraphicPNG(queryId, kind = 'auto') {
        const cacheKey = `${kind}:${queryId}`;
        const cached = this.pngCache.get(cacheKey);
        if (cached)
            return cached;
        let rec;
        if (kind === 'item') {
            // Items strictly use GraphicInfo.mapId first, fallback to animeId
            rec = this.mapGraphics.get(queryId) || this.animeGraphics.get(queryId);
        }
        else if (kind === 'anime') {
            // Monsters / Pets / NPCs strictly use AnimeInfo.animeId first, fallback to mapId
            rec = this.animeGraphics.get(queryId) || this.mapGraphics.get(queryId);
        }
        else {
            // Auto: >= 100000 prefer animeId, < 100000 prefer mapId
            rec =
                queryId >= 100000
                    ? this.animeGraphics.get(queryId) || this.mapGraphics.get(queryId)
                    : this.mapGraphics.get(queryId) || this.animeGraphics.get(queryId);
        }
        if (!rec)
            return null;
        try {
            const fd = fs.openSync(rec.graphicPath, 'r');
            const chunk = Buffer.alloc(rec.size);
            fs.readSync(fd, chunk, 0, rec.size, rec.addr);
            fs.closeSync(fd);
            if (chunk.length < 16 || chunk[0] !== 0x52 || chunk[1] !== 0x44) {
                return null;
            }
            const version = chunk[2];
            const w = chunk.readUInt32LE(4) || rec.width;
            const h = chunk.readUInt32LE(8) || rec.height;
            const totalSize = chunk.readUInt32LE(12);
            if (w === 0 || h === 0 || w > 2048 || h > 2048)
                return null;
            let headerLen = 16;
            let payloadEnd = Math.min(chunk.length, totalSize > 16 ? totalSize : chunk.length);
            let pal = this.palette;
            if (version === 3 && chunk.length >= 20) {
                const palSize = chunk.readUInt32LE(16);
                headerLen = 20;
                if (palSize > 0 && headerLen + palSize <= payloadEnd) {
                    const localPal = new Uint8Array(this.palette);
                    const palStart = payloadEnd - palSize;
                    const pData = chunk.subarray(palStart, payloadEnd);
                    const nColors = Math.min(256, Math.floor(pData.length / 3));
                    for (let i = 0; i < nColors; i++) {
                        localPal[i * 3] = pData[i * 3 + 2];
                        localPal[i * 3 + 1] = pData[i * 3 + 1];
                        localPal[i * 3 + 2] = pData[i * 3];
                    }
                    pal = localPal;
                    payloadEnd = palStart;
                }
            }
            const payload = chunk.subarray(headerLen, payloadEnd);
            const pixelCount = w * h;
            let indices;
            if (version === 0) {
                indices = new Uint8Array(pixelCount);
                indices.set(payload.subarray(0, Math.min(pixelCount, payload.length)));
            }
            else {
                indices = decodeRleIndices(payload, pixelCount);
            }
            // CrossGate RD sprites are stored bottom-up -> flip vertically into RGBA
            const rgba = new Uint8Array(pixelCount * 4);
            for (let y = 0; y < h; y++) {
                const srcRow = (h - 1 - y) * w;
                const dstRow = y * w;
                for (let x = 0; x < w; x++) {
                    const ci = indices[srcRow + x];
                    const di = (dstRow + x) * 4;
                    if (ci === 0) {
                        rgba[di + 3] = 0;
                    }
                    else {
                        rgba[di] = pal[ci * 3];
                        rgba[di + 1] = pal[ci * 3 + 1];
                        rgba[di + 2] = pal[ci * 3 + 2];
                        rgba[di + 3] = 255;
                    }
                }
            }
            const png = encodeRGBAtoPNG(w, h, rgba);
            if (this.pngCache.size > 600)
                this.pngCache.clear();
            this.pngCache.set(cacheKey, png);
            return png;
        }
        catch {
            return null;
        }
    }
}
