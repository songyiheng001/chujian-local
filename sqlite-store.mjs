import * as sqlite from 'node:sqlite';
const { DatabaseSync, constants = {} } = sqlite;

const migrationError = (message, code) => Object.assign(new Error(message), { code });
const transactionActions = new Set([constants.SQLITE_TRANSACTION, constants.SQLITE_SAVEPOINT, constants.SQLITE_ATTACH, constants.SQLITE_DETACH]);
const schemaWrites = new Set([constants.SQLITE_INSERT, constants.SQLITE_UPDATE, constants.SQLITE_DELETE, constants.SQLITE_DROP_TABLE, constants.SQLITE_ALTER_TABLE, constants.SQLITE_CREATE_TABLE]);
const migrationControls = new Set(['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'ATTACH', 'DETACH', 'VACUUM', 'PRAGMA']);

// Node22没有setAuthorizer。仅解析受信任的仓库SQL以拒绝顶层控制语句，
// 不改写脚本、不忽略执行错误；触发器的语句分号和BEGIN/END仍完整保留。
function validateMigrationSql(sql) {
  const tokens = [];
  for (let index = 0; index < sql.length;) {
    const char = sql[index], next = sql[index + 1];
    if (/\s/u.test(char)) { index++; continue; }
    if (char === '-' && next === '-') { while (index < sql.length && !/[\r\n]/.test(sql[index])) index++; continue; }
    if (char === '/' && next === '*') {
      const end = sql.indexOf('*/', index + 2);
      if (end < 0) throw migrationError('迁移SQL包含未结束的注释。', 'invalid_migration_sql');
      index = end + 2; continue;
    }
    if (["'", '"', '`', '['].includes(char)) {
      const close = char === '[' ? ']' : char; let value = '', closed = false; index++;
      while (index < sql.length) {
        if (sql[index] !== close) { value += sql[index++]; continue; }
        if (char !== '[' && sql[index + 1] === close) { value += close; index += 2; continue; }
        index++; closed = true; break;
      }
      if (!closed) throw migrationError('迁移SQL包含未结束的引号。', 'invalid_migration_sql');
      tokens.push({ value: value.toUpperCase(), word: false }); continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      const start = index++;
      while (index < sql.length && /[A-Za-z0-9_$]/.test(sql[index])) index++;
      tokens.push({ value: sql.slice(start, index).toUpperCase(), word: true }); continue;
    }
    tokens.push({ value: char, word: false, separator: char === ';' }); index++;
  }
  function validateStatement(statement) {
    if (!statement.length) return;
    const first = statement[0];
    if (first.word && migrationControls.has(first.value)) throw migrationError('迁移SQL不能自行控制事务、连接或外部数据库。', 'invalid_migration_sql');
    if (['CREATE', 'DROP', 'ALTER', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE'].includes(first.value)
        && statement.some(token => token.value === 'SCHEMA_MIGRATIONS')) throw migrationError('迁移SQL不能修改迁移台账。', 'invalid_migration_sql');
  }
  let statement = [], trigger = false, body = false, innerStart = false;
  for (const token of tokens) {
    if (token.separator) {
      if (trigger && body) { statement.push(token); innerStart = true; continue; }
      validateStatement(statement); statement = []; trigger = false; body = false; innerStart = false; continue;
    }
    statement.push(token);
    if (!trigger && statement[0]?.word && statement[0].value === 'CREATE') {
      const position = ['TEMP', 'TEMPORARY'].includes(statement[1]?.value) ? 2 : 1;
      if (statement[position]?.word && statement[position].value === 'TRIGGER') trigger = true;
    }
    if (!trigger || !token.word) { if (body) innerStart = false; continue; }
    if (!body && token.value === 'BEGIN') { body = true; innerStart = true; }
    else if (body) {
      // 触发器终结END出现在内部SQL分号之后；CASE...END或列名不处于语句开头。
      if (innerStart && token.value === 'END') body = false;
      innerStart = false;
    }
  }
  validateStatement(statement);
}

// 本地 SQLite 与 Cloudflare D1 使用相同的最小查询接口。
export function createSqliteStore(filename = ':memory:') {
  const database = new DatabaseSync(filename);
  database.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (filename !== ':memory:') database.exec('PRAGMA journal_mode = WAL;');

  function execute(query) {
    const statement = database.prepare(query.sql);
    if (statement.columns().length) {
      const results = statement.all(...query.parameters);
      return { success: true, results, meta: { changes: 0, duration: 0 } };
    }
    const result = statement.run(...query.parameters);
    return { success: true, results: [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid), duration: 0 } };
  }

  function prepare(sql, parameters = []) {
    return {
      sql, parameters,
      bind(...values) { return prepare(sql, values); },
      async first(column) {
        const row = database.prepare(sql).get(...parameters);
        if (!row) return null;
        return column === undefined ? { ...row } : row[column] ?? null;
      },
      async run() { return execute(this); },
    };
  }

  return {
    prepare,
    // 从加锁、执行到提交均保持同步，避免同进程另一连接等待本连接的await。
    migrate(name, sha256, sql) {
      if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/.test(name)
          || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)
          || typeof sql !== 'string' || !sql.trim()) throw migrationError('迁移名称、校验值或SQL无效。', 'invalid_migration');
      database.exec('BEGIN IMMEDIATE');
      try {
        database.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, sha256 TEXT NOT NULL CHECK(length(sha256) = 64), applied_at TEXT NOT NULL)');
        const existing = database.prepare('SELECT sha256 FROM schema_migrations WHERE name = ?').get(name);
        if (existing) {
          if (existing.sha256 !== sha256) throw migrationError(`已执行迁移 ${name} 的校验值不一致，请核对原始脚本。`, 'migration_checksum_mismatch');
          database.exec('COMMIT');
          return { name, sha256, applied: false };
        }
        validateMigrationSql(sql);
        const authorized = typeof database.setAuthorizer === 'function';
        try {
          // 事务边界和迁移台账由本方法管理；触发器内部BEGIN/END不属于事务操作。
          if (authorized) database.setAuthorizer((action, arg1, arg2) => transactionActions.has(action)
            || (schemaWrites.has(action) && (arg1 === 'schema_migrations' || arg2 === 'schema_migrations'))
            ? constants.SQLITE_DENY : constants.SQLITE_OK);
          database.exec(sql);
        } finally { if (authorized) database.setAuthorizer(null); }
        database.prepare('INSERT INTO schema_migrations(name, sha256, applied_at) VALUES (?, ?, ?)').run(name, sha256, new Date().toISOString());
        database.exec('COMMIT');
        return { name, sha256, applied: true };
      } catch (error) {
        try { database.exec('ROLLBACK'); }
        catch (rollbackError) { throw new AggregateError([error, rollbackError], `迁移 ${name} 失败且回滚失败。`, { cause: error }); }
        throw error;
      }
    },
    async batch(statements) {
      database.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map(execute);
        database.exec('COMMIT');
        return results;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    async exec(sql) { database.exec(sql); },
    close() { database.close(); },
  };
}
