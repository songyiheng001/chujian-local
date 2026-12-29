import { inflateSync } from 'node:zlib';

// JPEG/WebP 只校验容器及声明尺寸，不代替完整像素解码或画面质量检查。
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 25000000;
const MAX_SIDE = 8192;
const MIN_REFERENCE_SIDE = 256;
const MAX_PNG_DECODED_BYTES = 100 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = new Uint32Array(256);
for (let index = 0; index < 256; index++) {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  CRC_TABLE[index] = value >>> 0;
}
function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = (value >>> 8) ^ CRC_TABLE[(value ^ byte) & 255];
  return (value ^ 0xffffffff) >>> 0;
}
function need(condition) { if (!condition) throw Error('Invalid image'); }
function dimensions(width, height, reference) {
  need(Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0);
  need(width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_PIXELS);
  if (reference) need(Math.min(width, height) >= MIN_REFERENCE_SIDE);
  else need(width === 1024 && height === 1536);
  return { width, height };
}
function pngPasses(width, height, interlace, bitsPerPixel) {
  const patterns = interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  return patterns.map(([x, y, dx, dy]) => {
    const columns = width <= x ? 0 : Math.ceil((width - x) / dx);
    const lines = height <= y ? 0 : Math.ceil((height - y) / dy);
    return { columns, lines: columns ? lines : 0, rowBytes: Math.ceil(columns * bitsPerPixel / 8) };
  });
}
function paeth(a, b, c) {
  const p = a + b - c, da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}
function inspectPng(data, reference) {
  need(data.length >= 45 && data.subarray(0, 8).equals(PNG_SIGNATURE));
  let offset = 8, count = 0, frame, depth, color, interlace, paletteEntries = 0;
  let sawIdat = false, idatEnded = false, sawEnd = false, sawTransparency = false;
  const idats = [];
  while (offset < data.length) {
    need(++count <= 4096 && offset + 12 <= data.length);
    const length = data.readUInt32BE(offset), end = offset + 12 + length;
    need(length <= data.length - offset - 12);
    const name = data.toString('latin1', offset + 4, offset + 8);
    need(/^[A-Za-z]{4}$/.test(name) && name[2] === name[2].toUpperCase());
    need(crc32(data.subarray(offset + 4, end - 4)) === data.readUInt32BE(end - 4));
    const bytes = data.subarray(offset + 8, end - 4);
    if (!frame) need(name === 'IHDR');
    if (sawIdat && name !== 'IDAT') idatEnded = true;
    if (name === 'IHDR') {
      need(!frame && count === 1 && length === 13);
      frame = dimensions(bytes.readUInt32BE(0), bytes.readUInt32BE(4), reference);
      depth = bytes[8]; color = bytes[9]; interlace = bytes[12];
      const allowed = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      need(allowed[color]?.includes(depth) && bytes[10] === 0 && bytes[11] === 0 && interlace <= 1);
    } else if (name === 'PLTE') {
      need(!sawIdat && !paletteEntries && color !== 0 && color !== 4 && length >= 3 && length <= 768 && length % 3 === 0);
      paletteEntries = length / 3;
      if (color === 3) need(paletteEntries <= 2 ** depth);
    } else if (name === 'tRNS') {
      need(!sawIdat && !sawTransparency);
      need(color === 0 ? length === 2 : color === 2 ? length === 6 : color === 3 && paletteEntries > 0 && length > 0 && length <= paletteEntries);
      sawTransparency = true;
    } else if (name === 'IDAT') {
      need(!idatEnded && (color !== 3 || paletteEntries > 0));
      sawIdat = true; idats.push(bytes);
    } else if (name === 'IEND') {
      need(length === 0 && sawIdat && end === data.length);
      sawEnd = true; offset = end; break;
    } else need((name.charCodeAt(0) & 32) !== 0 && !['acTL', 'fcTL', 'fdAT'].includes(name));
    offset = end;
  }
  need(frame && sawEnd && offset === data.length);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
  const passes = pngPasses(frame.width, frame.height, interlace, channels * depth);
  const expected = passes.reduce((sum, pass) => sum + pass.lines * (pass.rowBytes + 1), 0);
  need(expected > 0 && expected <= MAX_PNG_DECODED_BYTES);
  const compressed = Buffer.concat(idats);
  // 按声明尺寸设置硬解压上限，拒绝压缩炸弹及尾随压缩流。
  const expanded = inflateSync(compressed, { maxOutputLength: expected, info: true });
  const decoded = expanded.buffer;
  need(decoded.length === expected && expanded.engine.bytesWritten === compressed.length);
  let cursor = 0;
  for (const pass of passes) {
    let previous = color === 3 ? Buffer.alloc(pass.rowBytes) : null;
    for (let row = 0; row < pass.lines; row++) {
      const filter = decoded[cursor++]; need(filter <= 4);
      if (color === 3) {
        const current = Buffer.alloc(pass.rowBytes);
        for (let x = 0; x < pass.rowBytes; x++) {
          const a = x ? current[x - 1] : 0, b = previous[x], c = x ? previous[x - 1] : 0;
          const prediction = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a + b) / 2) : paeth(a, b, c);
          current[x] = (decoded[cursor + x] + prediction) & 255;
        }
        for (let x = 0; x < pass.columns; x++) {
          const bit = x * depth, index = (current[bit >>> 3] >>> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
          need(index < paletteEntries);
        }
        previous = current;
      }
      cursor += pass.rowBytes;
    }
  }
  need(cursor === decoded.length);
  return frame;
}
function quantizationTables(bytes, tables) {
  let offset = 0;
  while (offset < bytes.length) {
    const info = bytes[offset++], precision = info >>> 4, id = info & 15;
    need(precision <= 1 && id <= 3);
    const size = 64 * (precision + 1); need(offset + size <= bytes.length);
    for (let index = 0; index < 64; index++) need(precision ? bytes.readUInt16BE(offset + index * 2) > 0 : bytes[offset + index] > 0);
    offset += size; tables.add(id);
  }
  need(offset === bytes.length && offset > 0);
}
function huffmanTables(bytes, tables) {
  let offset = 0;
  while (offset < bytes.length) {
    need(offset + 17 <= bytes.length);
    const info = bytes[offset++], type = info >>> 4, id = info & 15;
    need(type <= 1 && id <= 3);
    let symbols = 0, slots = 1;
    for (let length = 0; length < 16; length++) {
      const count = bytes[offset++]; slots = slots * 2 - count; need(slots >= 0); symbols += count;
    }
    need(symbols > 0 && symbols <= 256 && offset + symbols <= bytes.length);
    offset += symbols; tables.add(type + ':' + id);
  }
  need(offset === bytes.length && offset > 0);
}
function inspectJpeg(data, reference) {
  need(data.length >= 4 && data[0] === 255 && data[1] === 216);
  let offset = 2, frame, frameType, scans = 0, markers = 0, ended = false;
  const components = new Map(), quant = new Set(), huffman = new Set();
  while (offset < data.length) {
    need(++markers <= 4096 && data[offset] === 255);
    while (offset < data.length && data[offset] === 255) offset++;
    need(offset < data.length);
    const marker = data[offset++];
    if (marker === 217) { need(frame && scans > 0 && offset === data.length); ended = true; break; }
    need(marker !== 0 && marker !== 216 && !(marker >= 208 && marker <= 215));
    if (marker === 1) continue;
    need(marker >= 192 && offset + 2 <= data.length);
    const length = data.readUInt16BE(offset); need(length >= 2 && length <= data.length - offset);
    const bytes = data.subarray(offset + 2, offset + length); offset += length;
    if ([192, 193, 194].includes(marker)) {
      need(!frame && bytes.length >= 6);
      const count = bytes[5];
      need((marker === 192 ? bytes[0] === 8 : [8, 12].includes(bytes[0])) && count >= 1 && count <= 4 && bytes.length === 6 + count * 3);
      frame = dimensions(bytes.readUInt16BE(3), bytes.readUInt16BE(1), reference); frameType = marker;
      for (let index = 0; index < count; index++) {
        const id = bytes[6 + index * 3], sampling = bytes[7 + index * 3], table = bytes[8 + index * 3];
        need(!components.has(id) && (sampling >>> 4) >= 1 && (sampling >>> 4) <= 4 && (sampling & 15) >= 1 && (sampling & 15) <= 4 && table <= 3);
        components.set(id, table);
      }
    } else if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker)) need(false);
    else if (marker === 219) quantizationTables(bytes, quant);
    else if (marker === 196) huffmanTables(bytes, huffman);
    else if (marker === 221) need(bytes.length === 2);
    else if (marker === 218) {
      need(frame && bytes.length >= 6);
      const count = bytes[0]; need(count >= 1 && count <= components.size && bytes.length === 4 + count * 2);
      const start = bytes[1 + count * 2], end = bytes[2 + count * 2], approximation = bytes[3 + count * 2];
      need(start <= end && end <= 63 && (approximation >>> 4) <= 13 && (approximation & 15) <= 13);
      if (frameType !== 194) need(start === 0 && end === 63 && approximation === 0);
      else need(start === 0 ? end === 0 : count === 1);
      const scanIds = new Set();
      for (let index = 0; index < count; index++) {
        const id = bytes[1 + index * 2], tables = bytes[2 + index * 2], dc = tables >>> 4, ac = tables & 15;
        need(components.has(id) && !scanIds.has(id) && dc <= 3 && ac <= 3 && quant.has(components.get(id)));
        if (frameType !== 194 || start === 0) need(huffman.has('0:' + dc));
        if (frameType !== 194 || start > 0) need(huffman.has('1:' + ac));
        scanIds.add(id);
      }
      let entropyBytes = 0;
      while (offset < data.length) {
        if (data[offset] !== 255) { offset++; entropyBytes++; continue; }
        need(offset + 1 < data.length);
        const next = data[offset + 1];
        if (next === 0) { offset += 2; entropyBytes++; continue; }
        if (next >= 208 && next <= 215) { offset += 2; continue; }
        if (next === 255) { offset++; continue; }
        break;
      }
      need(entropyBytes > 0); scans++;
    }
  }
  need(ended && frame); return frame;
}
function readUint24(bytes, offset) { return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16); }
function webpFrame(name, bytes) {
  if (name === 'VP8 ') {
    need(bytes.length > 10);
    const tag = readUint24(bytes, 0), partition = tag >>> 5;
    need((tag & 1) === 0 && ((tag >>> 1) & 7) <= 3 && (tag & 16) !== 0);
    need(bytes[3] === 157 && bytes[4] === 1 && bytes[5] === 42 && partition > 0 && partition < bytes.length - 10);
    const width = bytes.readUInt16LE(6), height = bytes.readUInt16LE(8);
    need((width >>> 14) === 0 && (height >>> 14) === 0);
    return { width, height, alpha: false };
  }
  need(bytes.length > 5 && bytes[0] === 47);
  const header = bytes.readUInt32LE(1); need(header >>> 29 === 0);
  return { width: (header & 16383) + 1, height: ((header >>> 14) & 16383) + 1, alpha: !!(header & 0x10000000) };
}
function inspectWebp(data, reference) {
  need(data.length >= 20 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP');
  need(data.readUInt32LE(4) === data.length - 8);
  let offset = 12, count = 0, canvas, flags = 0, frame, alpha = null;
  const metadata = new Set();
  while (offset < data.length) {
    need(++count <= 4096 && offset + 8 <= data.length);
    const name = data.toString('latin1', offset, offset + 4), length = data.readUInt32LE(offset + 4), start = offset + 8;
    need(length <= data.length - start);
    const end = start + length, padded = end + (length & 1);
    need(padded <= data.length && (!(length & 1) || data[end] === 0));
    const bytes = data.subarray(start, end);
    if (count === 1) need(['VP8X', 'VP8 ', 'VP8L'].includes(name));
    if (name === 'VP8X') {
      need(count === 1 && !canvas && length === 10 && (bytes[0] & 0xc3) === 0 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 0);
      flags = bytes[0]; canvas = dimensions(readUint24(bytes, 4) + 1, readUint24(bytes, 7) + 1, reference);
    } else if (name === 'VP8 ' || name === 'VP8L') {
      need(!frame && (!alpha || name === 'VP8 '));
      frame = webpFrame(name, bytes); dimensions(frame.width, frame.height, reference);
      if (canvas) need(frame.width === canvas.width && frame.height === canvas.height);
      if (alpha && (alpha[0] & 3) === 0) need(alpha.length === 1 + frame.width * frame.height);
    } else if (name === 'ALPH') {
      need(canvas && (flags & 16) && !frame && !alpha && length > 1 && (bytes[0] & 0xc0) === 0 && (bytes[0] & 3) <= 1 && ((bytes[0] >>> 4) & 3) <= 1);
      alpha = bytes;
    } else if (['ICCP', 'EXIF', 'XMP '].includes(name)) {
      need(canvas && length > 0 && !metadata.has(name));
      const flag = { ICCP: 32, EXIF: 8, 'XMP ': 4 }[name]; need(flags & flag);
      if (name === 'ICCP') need(!frame); else need(frame);
      metadata.add(name);
    } else need(!['ANIM', 'ANMF'].includes(name));
    offset = padded;
  }
  need(frame && offset === data.length);
  if (canvas) {
    need(!!(flags & 16) === !!(alpha || frame.alpha));
    for (const [name, bit] of [['ICCP', 32], ['EXIF', 8], ['XMP ', 4]]) need(!!(flags & bit) === metadata.has(name));
  } else need(!alpha && metadata.size === 0);
  return { width: frame.width, height: frame.height };
}

export function inspectImageDataUrl(value, options = {}) {
  const reference = options?.reference === true;
  try {
    need(typeof value === 'string' && value.length <= 64 + Math.ceil(MAX_FILE_BYTES / 3) * 4);
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    need(match && match[2].length % 4 === 0 && (reference || match[1] === 'image/png'));
    const data = Buffer.from(match[2], 'base64');
    need(data.length > 0 && data.length <= MAX_FILE_BYTES && data.toString('base64') === match[2]);
    const frame = match[1] === 'image/png' ? inspectPng(data, reference) : match[1] === 'image/jpeg' ? inspectJpeg(data, reference) : inspectWebp(data, reference);
    return { mime: match[1], ...frame, bytes: data.length };
  } catch {
    throw Object.assign(new Error(reference ? '参考照片无法读取，请上传短边至少256像素的有效 PNG、JPEG 或 WebP 图片。' : '生图服务未返回有效的1024×1536 PNG图片。'),
      { status: reference ? 400 : 502, code: reference ? 'invalid_reference_image' : 'invalid_generated_image' });
  }
}
