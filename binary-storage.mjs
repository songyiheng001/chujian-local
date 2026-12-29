import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import path from 'node:path';

// 严格白名单：只允许套图任务下的私有二进制对象（支持不可变 blobId 及最多 2 张补充参考照），杜绝目录穿越与任意路径访问。
const VALID_BINARY_KEY = /^sets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(?:(?:reference(?:-extra-[12])?|slots\/[a-z][a-z0-9-]{0,35}(?:\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?)\.(?:png|jpg|webp)|references\.json)$/;

export function assertValidBinaryKey(key) {
  if (typeof key !== 'string' || !VALID_BINARY_KEY.test(key)) {
    throw Object.assign(new Error('invalid_binary_storage_key'), { code: 'invalid_binary_storage_key', status: 400 });
  }
  return key;
}

export function extForMime(mime) {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  throw Object.assign(new Error('不支持的图片格式。'), { code: 'invalid_image_mime', status: 400 });
}

export function mimeForKey(key) {
  if (key.endsWith('.png')) return 'image/png';
  if (key.endsWith('.jpg')) return 'image/jpeg';
  if (key.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

/**
 * 私有磁盘二进制对象存储实现（后续可平滑替换为 S3/OSS/R2 同接口适配器）。
 * 写入采用独占临时文件 + fsync + 原子 rename，防止中断留下半截文件。
 */
export function createDiskBinaryStorage(root) {
  const resolveTarget = key => {
    assertValidBinaryKey(key);
    return path.join(root, ...key.split('/'));
  };

  return {
    kind: 'disk',
    async putBytes(key, bytes, meta = {}) {
      const file = resolveTarget(key);
      const directory = path.dirname(file);
      const payload = bytes instanceof Uint8Array ? bytes : Buffer.from(bytes);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = path.join(directory, `.${path.basename(file)}.${randomUUID()}.tmp`);
      let handle;
      let created = false;
      try {
        handle = await open(temporary, 'wx', 0o600);
        created = true;
        await handle.writeFile(payload);
        await handle.sync();
        await handle.close();
        handle = null;
        await rename(temporary, file);
        created = false;
        return { key, size: payload.byteLength, contentType: meta.contentType || mimeForKey(key) };
      } finally {
        try {
          if (handle) await handle.close();
        } finally {
          if (created) {
            await unlink(temporary).catch(error => {
              if (error.code !== 'ENOENT') throw error;
            });
          }
        }
      }
    },

    async getBytes(key) {
      try {
        return await readFile(resolveTarget(key));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },

    async stat(key) {
      try {
        const info = await stat(resolveTarget(key));
        return { key, size: info.size, contentType: mimeForKey(key) };
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },

    async openReadStream(key, { highWaterMark = 64 * 1024 } = {}) {
      const file = resolveTarget(key);
      try {
        await stat(file);
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
      return createReadStream(file, { highWaterMark });
    },

    async delete(key) {
      try {
        await unlink(resolveTarget(key));
        return true;
      } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
    },
  };
}

/**
 * 内存二进制存储实现（仅供测试与隔离演练使用）。
 */
export function createMemoryBinaryStorage() {
  const objects = new Map();
  return {
    kind: 'memory',
    async putBytes(key, bytes, meta = {}) {
      assertValidBinaryKey(key);
      const copy = Buffer.from(bytes instanceof Uint8Array ? bytes : Buffer.from(bytes));
      objects.set(key, { bytes: copy, contentType: meta.contentType || mimeForKey(key) });
      return { key, size: copy.byteLength, contentType: meta.contentType || mimeForKey(key) };
    },
    async getBytes(key) {
      assertValidBinaryKey(key);
      const item = objects.get(key);
      return item ? Buffer.from(item.bytes) : null;
    },
    async stat(key) {
      assertValidBinaryKey(key);
      const item = objects.get(key);
      return item ? { key, size: item.bytes.byteLength, contentType: item.contentType } : null;
    },
    async openReadStream(key, { highWaterMark = 64 * 1024 } = {}) {
      assertValidBinaryKey(key);
      const item = objects.get(key);
      if (!item) return null;
      const buf = item.bytes;
      return Readable.from((async function* () {
        for (let offset = 0; offset < buf.byteLength; offset += highWaterMark) {
          yield buf.subarray(offset, Math.min(offset + highWaterMark, buf.byteLength));
        }
      })());
    },
    async delete(key) {
      assertValidBinaryKey(key);
      return objects.delete(key);
    },
  };
}
