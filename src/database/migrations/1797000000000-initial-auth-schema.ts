import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Database local cũ đã được runner SQL trước TypeORM (bảng `schema_migrations`) tạo đúng
 * schema này, nên mọi câu lệnh đều bỏ qua đối tượng đã có thay vì báo lỗi khi khởi động.
 */
export class InitialAuthSchema1797000000000 implements MigrationInterface {
  name = 'InitialAuthSchema1797000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$ BEGIN
        -- ObjectId 24 ký tự hex: id tài khoản được dùng làm userId ở mọi service khác.
        CREATE DOMAIN object_id AS text CHECK (VALUE ~ '^[0-9a-f]{24}$');
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS credentials (
        id            object_id PRIMARY KEY,
        email         text NOT NULL UNIQUE,
        password_hash text NOT NULL,
        sync_version  integer NOT NULL DEFAULT 0,
        sync_username text,
        role          text NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS auth_outbox_events (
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
      )
    `);
    // Hàng đợi chỉ chứa sự kiện chưa gửi nên index nhỏ dù bảng giữ lịch sử.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS auth_outbox_pending
        ON auth_outbox_events (next_attempt_at, id) WHERE published_at IS NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS auth_outbox_published
        ON auth_outbox_events (published_at) WHERE published_at IS NOT NULL
    `);
    await queryRunner.query('DROP TABLE IF EXISTS schema_migrations');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS auth_outbox_events');
    await queryRunner.query('DROP TABLE IF EXISTS credentials');
    await queryRunner.query('DROP DOMAIN IF EXISTS object_id');
  }
}
