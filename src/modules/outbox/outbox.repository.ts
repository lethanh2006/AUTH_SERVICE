import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

import { OutboxEventEntity } from '../../database/entities/outbox-event.entity';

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
  constructor(private readonly dataSource: DataSource) {}

  /** Ghi sự kiện cùng transaction với thay đổi gốc để cả hai cùng commit hoặc cùng hủy. */
  async enqueue(
    payload: Record<string, unknown>,
    manager: EntityManager,
    requestId: string,
  ): Promise<void> {
    const eventId = randomUUID();
    await manager.getRepository(OutboxEventEntity).insert({
      eventId,
      aggregateId: String(payload.userId),
      payload: { ...payload, eventId },
      requestId,
    });
  }

  /**
   * Nhận sự kiện cũ nhất đến hạn gửi và thuê nó `leaseMs`; worker khác không thấy nó
   * cho đến khi hết hạn thuê (`SKIP LOCKED` cho các worker nhận cùng lúc). Mỗi lần nhận
   * tăng `attempts`. SQL thuần: QueryBuilder dựng được câu này, nhưng subquery có khóa và các
   * điều kiện vẫn phải viết thành chuỗi SQL ghép vào, nên viết thẳng để đọc trọn một câu lệnh.
   */
  async claimNext(
    leaseToken: string,
    leaseMs: number,
  ): Promise<OutboxEvent | null> {
    const [rows] = await this.dataSource.query<
      [
        Array<{
          eventId: string;
          payload: Record<string, unknown>;
          requestId: string | null;
          attempts: number;
        }>,
        number,
      ]
    >(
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
    await this.dataSource
      .createQueryBuilder()
      .update(OutboxEventEntity)
      .set({ publishedAt: () => 'now()', leaseToken: null, lastError: null })
      .where('event_id = :eventId', { eventId })
      .andWhere('lease_token = :leaseToken', { leaseToken })
      .andWhere('published_at IS NULL')
      .execute();
  }

  async scheduleRetry(
    eventId: string,
    leaseToken: string,
    delayMs: number,
    lastError: string,
  ): Promise<void> {
    await this.dataSource
      .createQueryBuilder()
      .update(OutboxEventEntity)
      .set({
        leaseToken: null,
        nextAttemptAt: () => "now() + :delayMs * interval '1 millisecond'",
        lastError,
      })
      .where('event_id = :eventId', { eventId })
      .andWhere('lease_token = :leaseToken', { leaseToken })
      .andWhere('published_at IS NULL')
      .setParameter('delayMs', delayMs)
      .execute();
  }

  /** PostgreSQL không có TTL index: dọn các sự kiện đã gửi quá `retentionMs`. */
  async purgePublished(retentionMs: number): Promise<number> {
    const result = await this.dataSource
      .createQueryBuilder()
      .delete()
      .from(OutboxEventEntity)
      .where('published_at IS NOT NULL')
      .andWhere(
        "published_at < now() - :retentionMs * interval '1 millisecond'",
        { retentionMs },
      )
      .execute();
    return result.affected ?? 0;
  }
}
