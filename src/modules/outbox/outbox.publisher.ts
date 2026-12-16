import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { RabbitMQService } from '../rabbitmq/rabbitmq.service';
import { OutboxRepository } from './outbox.repository';

const LEASE_MS = 30_000;
const MAX_RETRY_DELAY_MS = 300_000;
const BATCH_SIZE = 20;
const PUBLISHED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const PURGE_INTERVAL_MS = 60 * 60 * 1000;

@Injectable()
export class OutboxPublisher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxPublisher.name);
  private timer?: NodeJS.Timeout;
  private purgeTimer?: NodeJS.Timeout;
  private running = false;
  private stopping = false;
  private readonly intervalMs: number;

  constructor(
    private readonly outbox: OutboxRepository,
    private readonly rabbitMQService: RabbitMQService,
    config: ConfigService,
  ) {
    const interval = Number(
      config.get<string>('AUTH_OUTBOX_INTERVAL_MS') ?? 1000,
    );
    this.intervalMs =
      Number.isSafeInteger(interval) && interval >= 250 ? interval : 1000;
  }

  onModuleInit(): void {
    this.timer = setInterval(() => void this.flush(), this.intervalMs);
    this.timer.unref();
    void this.flush();
    this.purgeTimer = setInterval(() => void this.purge(), PURGE_INTERVAL_MS);
    this.purgeTimer.unref();
    void this.purge();
  }

  onModuleDestroy(): void {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    if (this.purgeTimer) clearInterval(this.purgeTimer);
  }

  /** Sự kiện đã gửi chỉ giữ để tra cứu; xóa sau 7 ngày. */
  async purge(): Promise<void> {
    try {
      await this.outbox.purgePublished(PUBLISHED_RETENTION_MS);
    } catch (error: unknown) {
      this.logger.error(
        `Không dọn được outbox đã gửi: ${error instanceof Error ? error.name : 'DatabaseError'}`,
      );
    }
  }

  async flush(): Promise<void> {
    if (this.running || this.stopping || !this.rabbitMQService.isReady())
      return;
    this.running = true;
    try {
      for (let i = 0; i < BATCH_SIZE && !this.stopping; i += 1) {
        const leaseToken = randomUUID();
        const event = await this.outbox.claimNext(leaseToken, LEASE_MS);
        if (!event) break;
        try {
          await this.rabbitMQService.publish(
            'user-profile-sync',
            event.payload,
            event.requestId,
          );
          await this.outbox.markPublished(event.eventId, leaseToken);
        } catch (error: unknown) {
          // Retry vô hạn; lease token ngăn worker cũ ghi đè worker đã claim lại.
          await this.outbox.scheduleRetry(
            event.eventId,
            leaseToken,
            Math.min(
              MAX_RETRY_DELAY_MS,
              1000 * 2 ** Math.min(event.attempts, 8),
            ),
            error instanceof Error ? error.name : 'PublishError',
          );
          this.logger.warn(
            `Sẽ gửi lại outbox ${event.eventId}, lần thử ${event.attempts}`,
          );
        }
      }
    } catch (error: unknown) {
      this.logger.error(
        `Không xử lý được outbox: ${error instanceof Error ? error.name : 'DatabaseError'}`,
      );
    } finally {
      this.running = false;
    }
  }
}
