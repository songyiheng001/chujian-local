import { createHash } from 'node:crypto';

const invalid = message => Object.assign(new Error(message), { code: 'invalid_migrations' });

// 调用者负责读取文件；此模块不访问文件路径，也不猜测或忽略已存在的表和列。
export function applyMigrations(db, entries) {
  if (typeof db?.migrate !== 'function') throw invalid('当前存储不支持原生SQLite迁移。');
  if (!Array.isArray(entries)) throw invalid('迁移清单须为数组。');
  const names = new Set();
  const migrations = entries.map(entry => {
    if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string'
        || !/^[0-9]{4,}_[A-Za-z0-9_]+\.sql$/.test(entry.name) || typeof entry.sql !== 'string' || !entry.sql.trim()) throw invalid('迁移清单包含无效名称或SQL。');
    if (names.has(entry.name)) throw invalid(`迁移清单包含重复名称：${entry.name}`);
    names.add(entry.name);
    return { name: entry.name, sql: entry.sql, sha256: createHash('sha256').update(entry.sql, 'utf8').digest('hex') };
  }).sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  // migrate必须在返回前提交或回滚；这里不引入Promise或await。
  return migrations.map(({ name, sha256, sql }) => db.migrate(name, sha256, sql));
}
