/* Chuyển dữ liệu Auth từ MongoDB (Atlas) sang PostgreSQL, một lần khi cutover.
 *
 * Chỉ ĐỌC MongoDB. Ghi vào PostgreSQL trong một transaction duy nhất, nên lỗi giữa chừng
 * không để lại dữ liệu dở dang, và chạy lại nhiều lần an toàn (credential upsert theo id,
 * sự kiện outbox không bao giờ bị ghi đè).
 *
 *   npm run build
 *   MONGO_URL=... [MONGO_DB_NAME=nrapp] AUTH_DB_USER=... AUTH_DB_PASSWORD=... AUTH_DB_NAME=... \
 *   [AUTH_DB_HOST=127.0.0.1] [AUTH_DB_PORT=5432] \
 *   node scripts/migrate-mongo-to-postgres.cjs [--dry-run]
 *
 * Chuyển: toàn bộ `credentials` (giữ nguyên id vì id này là userId ở mọi service khác) và các
 * sự kiện `auth_outbox_events` CHƯA gửi (sự kiện đã gửi chỉ để tra cứu nên bỏ). Role cũ ngoài
 * `admin` được hạ về `user`, đúng như `normalizeAppRole` vẫn làm khi đọc.
 *
 * --dry-run đọc, kiểm tra và in báo cáo rồi ROLLBACK, không để lại gì trong PostgreSQL.
 * CHẠY KHI AUTH ĐÃ DỪNG: tài khoản tạo sau lần chạy cuối trên Atlas sẽ không được chuyển.
 */
const { MongoClient } = require('mongodb');
const { Pool } = require('pg');
const { runMigrations } = require('../dist/database/migrations');

const dryRun = process.argv.includes('--dry-run');
const OBJECT_ID = /^[0-9a-f]{24}$/;

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Thiếu biến môi trường ${name}`);
  return value;
}

const id = (value) => {
  if (value === undefined || value === null) return null;
  const text = String(value).toLowerCase();
  return OBJECT_ID.test(text) ? text : null;
};
const date = (value) => {
  if (value === undefined || value === null) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
};

const CREDENTIAL_COLUMNS = ['id', 'email', 'password_hash', 'sync_version', 'sync_username', 'role', 'created_at', 'updated_at'];
function convertCredential(d, notes) {
  const row = {
    id: id(d._id), email: typeof d.email === 'string' ? d.email.trim() : null,
    password_hash: typeof d.passwordHash === 'string' ? d.passwordHash : null,
    sync_version: Number.isInteger(d.syncVersion) ? d.syncVersion : 0,
    sync_username: d.syncUsername ?? null,
    role: String(d.role ?? '').trim().toLowerCase() === 'admin' ? 'admin' : 'user',
    created_at: date(d.createdAt) ?? new Date(), updated_at: date(d.updatedAt) ?? new Date(),
  };
  if (!row.id) return { error: '_id không phải ObjectId' };
  if (!row.email) return { error: 'thiếu email' };
  if (!row.password_hash) return { error: 'thiếu passwordHash' };
  if (String(d.role ?? '').trim().toLowerCase() !== row.role) notes.push(`${d._id}: role "${d.role}" được hạ về "${row.role}"`);
  return { row };
}

const EVENT_COLUMNS = ['event_id', 'aggregate_id', 'payload', 'request_id', 'attempts', 'next_attempt_at', 'last_error', 'created_at', 'updated_at'];
function convertEvent(d) {
  const row = {
    event_id: typeof d.eventId === 'string' ? d.eventId : null,
    aggregate_id: d.aggregateId === undefined ? null : String(d.aggregateId),
    payload: d.payload && typeof d.payload === 'object' ? JSON.stringify(d.payload) : null,
    request_id: d.requestId ?? null, attempts: Number.isInteger(d.attempts) ? d.attempts : 0,
    // Gửi ngay khi Auth mới khởi động, không chờ lịch hẹn cũ.
    next_attempt_at: new Date(), last_error: d.lastError ?? null,
    created_at: date(d.createdAt) ?? new Date(), updated_at: date(d.updatedAt) ?? new Date(),
  };
  if (!row.event_id || !row.aggregate_id || !row.payload) return { error: 'thiếu eventId, aggregateId hoặc payload' };
  return { row };
}

async function copy(client, source, { name, collection, filter, columns, conflict, convert }) {
  const docs = await source.collection(collection).find(filter ?? {}).sort({ createdAt: 1, _id: 1 }).toArray();
  const result = { table: name, read: docs.length, written: 0, skipped: [], notes: [] };
  const placeholders = columns.map((column, index) => (column === 'payload' ? `$${index + 1}::jsonb` : `$${index + 1}`)).join(', ');
  const sql = `INSERT INTO ${name} (${columns.join(', ')}) VALUES (${placeholders}) ${conflict(columns)}`;
  for (const doc of docs) {
    const { row, error } = convert(doc, result.notes);
    if (error) { result.skipped.push(`${doc._id}: ${error}`); continue; }
    await client.query('SAVEPOINT row');
    try {
      await client.query(sql, columns.map((column) => row[column]));
      await client.query('RELEASE SAVEPOINT row');
      result.written += 1;
    } catch (cause) {
      await client.query('ROLLBACK TO SAVEPOINT row');
      result.skipped.push(`${doc._id}: ${cause.message}`);
    }
  }
  return result;
}

async function main() {
  const mongo = new MongoClient(required('MONGO_URL'), { serverSelectionTimeoutMS: 15_000 });
  const pool = new Pool({
    host: process.env.AUTH_DB_HOST?.trim() || '127.0.0.1',
    port: Number(process.env.AUTH_DB_PORT) || 5432,
    user: required('AUTH_DB_USER'),
    password: required('AUTH_DB_PASSWORD'),
    database: required('AUTH_DB_NAME'),
    ssl: process.env.AUTH_DB_SSL?.toLowerCase() === 'true' ? { rejectUnauthorized: true } : false,
  });
  const report = [];
  try {
    await mongo.connect();
    const source = mongo.db(process.env.MONGO_DB_NAME?.trim() || 'nrapp');
    await runMigrations(pool);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      report.push(await copy(client, source, {
        name: 'credentials', collection: 'credentials', columns: CREDENTIAL_COLUMNS, convert: convertCredential,
        conflict: (columns) => `ON CONFLICT (id) DO UPDATE SET ${columns.filter((c) => c !== 'id').map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`,
      }));
      report.push(await copy(client, source, {
        name: 'auth_outbox_events', collection: 'auth_outbox_events', filter: { publishedAt: null },
        columns: EVENT_COLUMNS, convert: convertEvent, conflict: () => 'ON CONFLICT (event_id) DO NOTHING',
      }));
      await client.query(dryRun ? 'ROLLBACK' : 'COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await mongo.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }

  console.log(dryRun ? 'DRY RUN (đã rollback, PostgreSQL không đổi)' : 'ĐÃ GHI vào PostgreSQL');
  let problems = 0;
  for (const item of report) {
    console.log(`${item.table}: đọc ${item.read}, ghi ${item.written}, bỏ qua ${item.skipped.length}`);
    for (const line of item.notes.slice(0, 20)) console.log(`  ~ ${line}`);
    for (const line of item.skipped.slice(0, 20)) console.log(`  - ${line}`);
    if (item.skipped.length > 20) console.log(`  … và ${item.skipped.length - 20} dòng nữa`);
    problems += item.skipped.length;
  }
  if (problems > 0) console.log(`\nCó ${problems} bản ghi bị bỏ qua; kiểm tra trước khi chuyển Auth sang PostgreSQL.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
