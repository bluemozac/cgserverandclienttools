import zlib from 'zlib';

// ---- IEEE CRC32 ----
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(buf, start = 0, end = buf.length) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

// ---- PNG Encoder (RGBA 8-bit, filter type 0) ----
function pngChunk(type, data) {
  const len = data ? data.length : 0;
  const out = Buffer.allocUnsafe(12 + len);
  out.writeUInt32BE(len, 0);
  out.write(type, 4, 4, 'ascii');
  if (len > 0) Buffer.from(data.buffer, data.byteOffset, len).copy(out, 8);
  const crc = crc32(out, 4, 8 + len);
  out.writeUInt32BE(crc, 8 + len);
  return out;
}

export function encodePng(rgba, width, height) {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  const stride = w * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0; // Filter type 0 (None)
    const srcOff = y * stride;
    for (let x = 0; x < stride; x++) {
      raw[rowOff + 1 + x] = rgba[srcOff + x] || 0;
    }
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = zlib.deflateSync(raw, { level: 6 });
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', null)]);
}

// ---- ZIP Archive Builder (STORE / DEFLATE, UTF-8 filenames) ----
export function createZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  const now = new Date();
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBuf = Buffer.from(String(entry.name).replace(/\\/g, '/'), 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const crc = crc32(rawBuf);
    const deflated = rawBuf.length > 0 ? zlib.deflateRawSync(rawBuf, { level: 6 }) : rawBuf;
    const useDeflate = deflated.length < rawBuf.length;
    const payload = useDeflate ? deflated : rawBuf;
    const method = useDeflate ? 8 : 0;

    // Local File Header (30 + nameLen)
    const lfh = Buffer.allocUnsafe(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra len
    nameBuf.copy(lfh, 30);

    localChunks.push(lfh, payload);

    // Central Directory Header (46 + nameLen)
    const cdh = Buffer.allocUnsafe(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4); // version made by
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0x0800, 8); // UTF-8
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra len
    cdh.writeUInt16LE(0, 32); // comment len
    cdh.writeUInt16LE(0, 34); // disk start
    cdh.writeUInt16LE(0, 36); // internal attrs
    cdh.writeUInt32LE(0, 38); // external attrs
    cdh.writeUInt32LE(offset, 42);
    nameBuf.copy(cdh, 46);

    centralChunks.push(cdh);
    offset += lfh.length + payload.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

// ---- GIF89a Encoder (Variable-width LZW, 256-color palette, transparency at index 0) ----
function writeColorTable256(paletteUint32) {
  const buf = Buffer.alloc(256 * 3);
  for (let i = 0; i < 256; i++) {
    const c = (paletteUint32[i] || 0) >>> 0;
    buf[i * 3] = (c >>> 16) & 0xff;     // R
    buf[i * 3 + 1] = (c >>> 8) & 0xff;  // G
    buf[i * 3 + 2] = c & 0xff;          // B
  }
  return buf;
}

function palettesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  for (let i = 1; i < 256; i++) {
    if ((a[i] >>> 0) !== (b[i] >>> 0)) return false;
  }
  return true;
}

export function gifLzwCompress(pixels, minCodeSize = 8) {
  const clearCode = 1 << minCodeSize; // 256
  const eoiCode = clearCode + 1;      // 257

  // Bit packer into 255-byte sub-blocks
  const subBlocks = [];
  let curBlock = new Uint8Array(256);
  let curBlockLen = 0;
  let bitAcc = 0;
  let bitCount = 0;

  const pushByte = (b) => {
    curBlock[curBlockLen++] = b;
    if (curBlockLen === 255) {
      subBlocks.push(Buffer.from([255]), Buffer.from(curBlock.subarray(0, 255)));
      curBlockLen = 0;
    }
  };

  const emitCode = (code, bits) => {
    bitAcc |= (code << bitCount);
    bitCount += bits;
    while (bitCount >= 8) {
      pushByte(bitAcc & 0xff);
      bitAcc >>>= 8;
      bitCount -= 8;
    }
  };

  // Open-addressed hash table (size 16384 > 4096)
  const TABLE_SIZE = 16384;
  const TABLE_MASK = TABLE_SIZE - 1;
  const hashKeys = new Int32Array(TABLE_SIZE).fill(-1);
  const hashVals = new Int32Array(TABLE_SIZE);

  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;

  const resetDict = () => {
    hashKeys.fill(-1);
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
  };

  const findSlot = (key) => {
    let idx = ((key * 2654435761) >>> 18) & TABLE_MASK;
    while (hashKeys[idx] !== -1 && hashKeys[idx] !== key) {
      idx = (idx + 1) & TABLE_MASK;
    }
    return idx;
  };

  emitCode(clearCode, codeSize);
  if (pixels.length === 0) {
    emitCode(eoiCode, codeSize);
  } else {
    let prefix = pixels[0] & 0xff;
    for (let i = 1; i < pixels.length; i++) {
      const k = pixels[i] & 0xff;
      const key = (prefix << 8) | k;
      const slot = findSlot(key);
      if (hashKeys[slot] === key) {
        prefix = hashVals[slot];
      } else {
        emitCode(prefix, codeSize);
        if (nextCode < 4096) {
          hashKeys[slot] = key;
          hashVals[slot] = nextCode++;
          if (nextCode === (1 << codeSize) && codeSize < 12) {
            codeSize++;
          }
        } else {
          emitCode(clearCode, codeSize);
          resetDict();
        }
        prefix = k;
      }
    }
    emitCode(prefix, codeSize);
    emitCode(eoiCode, codeSize);
  }

  if (bitCount > 0) {
    pushByte(bitAcc & 0xff);
  }
  if (curBlockLen > 0) {
    subBlocks.push(Buffer.from([curBlockLen]), Buffer.from(curBlock.subarray(0, curBlockLen)));
  }
  subBlocks.push(Buffer.from([0])); // block terminator

  return Buffer.concat([Buffer.from([minCodeSize]), ...subBlocks]);
}

/**
 * Encode indexed frames into a GIF89a Buffer.
 * Each frame: { pixels: Uint8Array(width*height), palette: Uint32Array(256), delayMs: number }
 */
export function encodeGif(frames, width, height, { loop = 0 } = {}) {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  if (!frames || frames.length === 0) {
    throw new Error('encodeGif requires at least one frame');
  }

  const chunks = [];
  const globalPal = frames[0].palette;

  // Header + Logical Screen Descriptor (Global Color Table 256 colors)
  const header = Buffer.allocUnsafe(13);
  header.write('GIF89a', 0, 6, 'ascii');
  header.writeUInt16LE(w, 6);
  header.writeUInt16LE(h, 8);
  header[10] = 0xf7; // Global CT flag=1, color res=7 (8-bit), sort=0, size=7 (256 colors)
  header[11] = 0;    // bg color index
  header[12] = 0;    // pixel aspect ratio
  chunks.push(header);
  chunks.push(writeColorTable256(globalPal));

  // Netscape 2.0 Application Extension for looping
  if (frames.length > 1) {
    const netscape = Buffer.allocUnsafe(19);
    netscape[0] = 0x21;
    netscape[1] = 0xff;
    netscape[2] = 0x0b;
    netscape.write('NETSCAPE2.0', 3, 11, 'ascii');
    netscape[14] = 0x03;
    netscape[15] = 0x01;
    netscape.writeUInt16LE(loop & 0xffff, 16);
    netscape[18] = 0x00;
    chunks.push(netscape);
  }

  for (const frame of frames) {
    const delayCs = Math.max(2, Math.round((frame.delayMs || 100) / 10));

    // Graphic Control Extension (disposal 2 = restore to bg, transparent index 0)
    const gce = Buffer.allocUnsafe(8);
    gce[0] = 0x21;
    gce[1] = 0xf9;
    gce[2] = 0x04;
    gce[3] = 0x09; // disposal=2 (bits 2..4 = 010 -> 0x08), transparent flag=1 -> 0x09
    gce.writeUInt16LE(delayCs & 0xffff, 4);
    gce[6] = 0; // transparent color index 0
    gce[7] = 0;
    chunks.push(gce);

    const needLocalPal = !palettesEqual(frame.palette, globalPal);
    const imgDesc = Buffer.allocUnsafe(10);
    imgDesc[0] = 0x2c;
    imgDesc.writeUInt16LE(0, 1); // left
    imgDesc.writeUInt16LE(0, 3); // top
    imgDesc.writeUInt16LE(w, 5);
    imgDesc.writeUInt16LE(h, 7);
    imgDesc[9] = needLocalPal ? 0x87 : 0x00;
    chunks.push(imgDesc);

    if (needLocalPal) {
      chunks.push(writeColorTable256(frame.palette));
    }

    chunks.push(gifLzwCompress(frame.pixels, 8));
  }

  chunks.push(Buffer.from([0x3b])); // GIF Trailer
  return Buffer.concat(chunks);
}
