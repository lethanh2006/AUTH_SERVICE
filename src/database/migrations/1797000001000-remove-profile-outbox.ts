import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bỏ việc chép hồ sơ sang User qua outbox: User giữ username, Auth giữ email và role, Gateway
 * ghép hai bên khi cần đọc cả hai. Không còn ai đọc bảng outbox hay hai cột `sync_*`.
 * `down` chỉ dựng lại cấu trúc; sự kiện outbox cũ không khôi phục được.
 */
export class RemoveProfileOutbox1797000001000 implements MigrationInterface {
  name = 'RemoveProfileOutbox1797000001000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE auth_outbox_events');
    await queryRunner.query(`
      ALTER TABLE credentials
        DROP COLUMN sync_version,
        DROP COLUMN sync_username
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE credentials
        ADD COLUMN sync_version integer NOT NULL DEFAULT 0,
        ADD COLUMN sync_username text
    `);
    await queryRunner.query(`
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
      )
    `);
    await queryRunner.query(`
      CREATE INDEX auth_outbox_pending
        ON auth_outbox_events (next_attempt_at, id) WHERE published_at IS NULL
    `);
    await queryRunner.query(`
      CREATE INDEX auth_outbox_published
        ON auth_outbox_events (published_at) WHERE published_at IS NOT NULL
    `);
  }
}
