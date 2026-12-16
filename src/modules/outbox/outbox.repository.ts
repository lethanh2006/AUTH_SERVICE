import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';

import { Database, type Queryable } from '../../database/database.service';

/** Sự kiện đang chờ gửi, đủ để publisher gửi và hẹn lại. */
export interface OutboxEvent {
  eventId: string;
  payload: Record<string, unknown>;
  requestId?: string;
  attempts: number;
}

/** Toàn bộ truy vấn bảng `auth_outbox_events`. */
@Injectable()
export class OutboxRepository {
  constructor(private readonly database: Database) {}

  /** Ghi sự kiện cùng transaction với thay đổi gốc để cả hai cùng commit hoặc cùng hủy. */
  async enqueue(
    payload: Record<string, unknown>,
    tx: Queryable,
    requestId: string,
  ): Promise<void> {
    const eventId = randomUUID();
    await tx.query(
      `INSERT INTO auth_outbox_events (event_id, aggregate_id, payload, request_id)
       VALUES ($1, $2, $3::jsonb, $4)`,
      [
        eventId,
        String(payload.userId),
        JSON.stringify({ ...payload, eventId }),
        requestId,
      ],
    );
  }

  /**
   * Nhận sự kiện cũ nhất đến hạn gửi và thuê nó `leaseMs`; worker khác không thấy nó
   * cho đến khi hết hạn thuê (`SKIP LOCKED` cho các worker nhận cùng lúc). Mỗi lần nhận
   * tăng `attempts`.
   */
  async claimNext(
    leaseToken: string,
    leaseMs: number,
  ): Promise<OutboxEvent | null> {
    const { rows } = await this.database.query<{
      eventId: string;
      payload: Record<string, unknown>;
      requestId: string | null;
      attempts: number;
    }>(
      `UPDATE auth_outbox_events
          SET lease_token = $1, next_attempt_at = now() + $2 * interval '1 millisecond',
              attempts = attempts + 1, updated_at = now()
        WHERE id = (
          SELECT id FROM auth_outbox_events
           WHERE published_at IS NULL AND next_attempt_at <= now()
           ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING event_id AS "eventId", payload, request_id AS "requestId", attempts`,
      [leaseToken, leaseMs],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      eventId: row.eventId,
      payload: row.payload,
      attempts: row.attempts,
      ...(row.requestId ? { requestId: row.requestId } : {}),
    };
  }

  /** Chỉ ghi nếu worker vẫn giữ lease; worker cũ không đè được worker đã nhận lại. */
  async markPublished(eventId: string, leaseToken: string): Promise<void> {
    await this.database.query(
      `UPDATE auth_outbox_events
          SET published_at = now(), lease_token = NULL, last_error = NULL, updated_at = now()
        WHERE event_id = $1 AND lease_token = $2 AND published_at IS NULL`,
      [eventId, leaseToken],
    );
  }

  async scheduleRetry(
    eventId: string,
    leaseToken: string,
    delayMs: number,
    lastError: string,
  ): Promise<void> {
    await this.database.query(
      `UPDATE auth_outbox_events
          SET lease_token = NULL, next_attempt_at = now() + $3 * interval '1 millisecond',
              last_error = $4, updated_at = now()
        WHERE event_id = $1 AND lease_token = $2 AND published_at IS NULL`,
      [eventId, leaseToken, delayMs, lastError],
    );
  }

  /** PostgreSQL không có TTL index: dọn các sự kiện đã gửi quá `retentionMs`. */
  async purgePublished(retentionMs: number): Promise<number> {
    const { rowCount } = await this.database.query(
      `DELETE FROM auth_outbox_events
        WHERE published_at IS NOT NULL AND published_at < now() - $1 * interval '1 millisecond'`,
      [retentionMs],
    );
    return rowCount ?? 0;
  }
}
