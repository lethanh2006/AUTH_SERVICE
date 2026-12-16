import type { Pool } from 'pg';

/** Khóa advisory để nhiều instance khởi động cùng lúc không chạy migration song song. */
const MIGRATION_LOCK_KEY = 4000_001;

/**
 * Mỗi migration chạy đúng một lần theo thứ tự và không bao giờ được sửa sau khi đã
 * phát hành; thay đổi schema thêm một migration mới ở cuối.
 */
const MIGRATIONS: ReadonlyArray<{ id: string; sql: string }> = [
  {
    id: '001_initial',
    sql: `
      -- ObjectId 24 ký tự hex: id tài khoản được dùng làm userId ở mọi service khác.
      CREATE DOMAIN object_id AS text CHECK (VALUE ~ '^[0-9a-f]{24}$');

      CREATE TABLE credentials (
        id            object_id PRIMARY KEY,
        email         text NOT NULL UNIQUE,
        password_hash text NOT NULL,
        sync_version  integer NOT NULL DEFAULT 0,
        -- Chỉ dùng khi tạo read model; username hiện tại vẫn thuộc User Service.
        sync_username text,
        role          text NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE auth_outbox_events (
        id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        event_id        text NOT NULL UNIQUE,
        aggregate_id    text NOT NULL,
        payload         jsonb NOT NULL,
        request_id      text,
        attempts        integer NOT NULL DEFAULT 0,
        next_attempt_at timestamptz NOT NULL DEFAULT now(),
        lease_token     text,
        published_at    timestamptz,
        last_error      text,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now()
      );
      -- Hàng đợi chỉ chứa sự kiện chưa gửi nên index nhỏ dù bảng giữ lịch sử.
      CREATE INDEX auth_outbox_pending
        ON auth_outbox_events (next_attempt_at, id) WHERE published_at IS NULL;
      CREATE INDEX auth_outbox_published
        ON auth_outbox_events (published_at) WHERE published_at IS NOT NULL;
    `,
  },
];

export async function runMigrations(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         id text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const applied = new Set(
      (
        await client.query<{ id: string }>('SELECT id FROM schema_migrations')
      ).rows.map((row) => row.id),
    );
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.id)) continue;
      try {
        await client.query('BEGIN');
        await client.query(migration.sql);
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [
          migration.id,
        ]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    }
  } finally {
    await client
      .query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY])
      .catch(() => undefined);
    client.release();
  }
}
