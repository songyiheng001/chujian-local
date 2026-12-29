// 本人参考照浏览器端持久化存储（IndexedDB），严格按登录账号 ownerId 分区隔离。
const DB_NAME = 'chujian-sets-materials-v2';
const STORE_NAME = 'references';
const MAX_DIMENSION = 2048;
const MIN_DIMENSION = 256;

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('by_owner', 'ownerId', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('无法读取浏览器照片素材，请刷新页面并检查存储权限。'));
  });
}

export async function readReferenceMaterials(ownerId) {
  if (typeof ownerId !== 'string' || !ownerId.trim()) return [];
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME).objectStore(STORE_NAME).getAll();
      request.onsuccess = () =>
        resolve(
          request.result
            .filter(item => item && item.ownerId === ownerId)
            .sort((a, b) => a.updatedAt - b.updatedAt)
        );
      request.onerror = () => reject(new Error('照片素材读取失败。'));
    });
  } finally {
    db.close();
  }
}

export async function saveReferenceMaterial(ownerId, file) {
  if (typeof ownerId !== 'string' || !ownerId.trim()) {
    throw new Error('请先登录后再保存本人照片。');
  }
  const db = await openDb();
  const record = {
    id: 'ref-' + crypto.randomUUID(),
    ownerId,
    name: file.name || '本人照片.jpg',
    blob: file,
    updatedAt: Date.now(),
  };
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).add(record);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(new Error('照片保存失败，请检查浏览器存储空间。'));
    });
    return record;
  } finally {
    db.close();
  }
}

export async function deleteReferenceMaterial(ownerId, id) {
  if (typeof ownerId !== 'string' || !ownerId.trim() || typeof id !== 'string') return;
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        if (getReq.result && getReq.result.ownerId === ownerId) {
          store.delete(id);
        }
      };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(new Error('删除照片失败，请稍后重试。'));
    });
  } finally {
    db.close();
  }
}

/**
 * 将用户上传的本人照 Blob 校验分辨率并规范化为满足服务端限制的 Data URL。
 */
export async function blobToReferenceDataUrl(blob) {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (Math.min(width, height) < MIN_DIMENSION) {
      throw new Error('照片分辨率过小，请选择短边至少 256 像素的清晰本人照。');
    }
    const longest = Math.max(width, height);
    const scale = longest > MAX_DIMENSION ? MAX_DIMENSION / longest : 1;
    const targetWidth = Math.max(MIN_DIMENSION, Math.round(width * scale));
    const targetHeight = Math.max(MIN_DIMENSION, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器暂无法处理该照片，请更换浏览器或图片重试。');
    ctx.drawImage(image, 0, 0, targetWidth, targetHeight);
    return canvas.toDataURL('image/jpeg', 0.9);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
