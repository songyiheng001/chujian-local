import { Readable } from 'node:stream';

// 标准 IEEE 802.3 CRC32 查找表，支持增量逐块更新。
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let bit = 0; bit < 8; bit++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32Update(crc, chunk) {
  let value = crc >>> 0;
  for (let i = 0; i < chunk.length; i++) {
    value = CRC_TABLE[(value ^ chunk[i]) & 0xff] ^ (value >>> 8);
  }
  return value >>> 0;
}

export function crc32Final(crc) {
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 纯流式 ZIP (Store, method 0 + UTF-8 + Data Descriptor) 生成器。
 * 每个条目按块读取并实时输出，不在内存中缓存整套高清图片，避免 OOM。
 *
 * @param {Array<{ name: string, openStream: () => Promise<AsyncIterable<Uint8Array>> | AsyncIterable<Uint8Array> }>} entries
 * @returns {ReadableStream<Uint8Array>} Web ReadableStream，可直接作为 Response body
 */
export function createStreamingZipWebStream(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('ZIP 条目不能为空。');
  }
  if (entries.length > 65535) {
    throw new Error('ZIP 条目数量超出限制。');
  }

  async function* generate() {
    const centralRecords = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = Buffer.from(String(entry.name), 'utf8');
      if (nameBytes.length === 0 || nameBytes.length > 1024) {
        throw new Error('ZIP 条目文件名无效。');
      }

      // Local File Header (30 bytes + name)
      // flags: 0x0808 = bit 3 (Data Descriptor) | bit 11 (UTF-8 filename)
      const localHeader = Buffer.alloc(30 + nameBytes.length);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(20, 4);      // version needed: 2.0
      localHeader.writeUInt16LE(0x0808, 6);  // general purpose flags
      localHeader.writeUInt16LE(0, 8);       // method: 0 (store)
      localHeader.writeUInt16LE(0, 10);      // mod time
      localHeader.writeUInt16LE(0, 12);      // mod date
      localHeader.writeUInt32LE(0, 14);      // crc32 (deferred to data descriptor)
      localHeader.writeUInt32LE(0, 18);      // compressed size (deferred)
      localHeader.writeUInt32LE(0, 22);      // uncompressed size (deferred)
      localHeader.writeUInt16LE(nameBytes.length, 26);
      localHeader.writeUInt16LE(0, 28);      // extra length
      nameBytes.copy(localHeader, 30);

      const localHeaderOffset = offset;
      yield localHeader;
      offset += localHeader.length;

      let crc = 0xffffffff;
      let size = 0;
      const source = await entry.openStream();
      if (!source) {
        throw new Error(`无法读取压缩条目：${entry.name}`);
      }

      for await (const rawChunk of source) {
        const chunk = rawChunk instanceof Uint8Array ? rawChunk : Buffer.from(rawChunk);
        if (chunk.byteLength === 0) continue;
        crc = crc32Update(crc, chunk);
        size += chunk.byteLength;
        offset += chunk.byteLength;
        yield chunk;
      }

      const finalCrc = crc32Final(crc);

      // Data Descriptor (16 bytes with optional signature 0x08074b50)
      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(finalCrc, 4);
      descriptor.writeUInt32LE(size >>> 0, 8);
      descriptor.writeUInt32LE(size >>> 0, 12);
      yield descriptor;
      offset += descriptor.length;

      // Central Directory Header (46 bytes + name)
      const central = Buffer.alloc(46 + nameBytes.length);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);          // version made by
      central.writeUInt16LE(20, 6);          // version needed
      central.writeUInt16LE(0x0808, 8);      // flags
      central.writeUInt16LE(0, 10);          // method: store
      central.writeUInt16LE(0, 12);          // mod time
      central.writeUInt16LE(0, 14);          // mod date
      central.writeUInt32LE(finalCrc, 16);
      central.writeUInt32LE(size >>> 0, 20);
      central.writeUInt32LE(size >>> 0, 24);
      central.writeUInt16LE(nameBytes.length, 28);
      central.writeUInt16LE(0, 30);          // extra length
      central.writeUInt16LE(0, 32);          // comment length
      central.writeUInt16LE(0, 34);          // disk start
      central.writeUInt16LE(0, 36);          // internal attrs
      central.writeUInt32LE(0, 38);          // external attrs
      central.writeUInt32LE(localHeaderOffset >>> 0, 42);
      nameBytes.copy(central, 46);
      centralRecords.push(central);
    }

    const centralOffset = offset;
    let centralLength = 0;
    for (const record of centralRecords) {
      yield record;
      centralLength += record.length;
    }

    // End of Central Directory Record (22 bytes)
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralLength >>> 0, 12);
    eocd.writeUInt32LE(centralOffset >>> 0, 16);
    eocd.writeUInt16LE(0, 20);
    yield eocd;
  }

  return Readable.toWeb(Readable.from(generate()));
}
