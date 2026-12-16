import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';

import { runMigrations } from './migrations';

/** Thứ duy nhất repository cần để chạy câu lệnh: pool hoặc một kết nối trong transaction. */
export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}

const POOL_MAX = 10;

function required(config: ConfigService, name: string): string {
  const value = config.get<string>(name)?.trim();
  if (!value) throw new Error(`Thiếu biến môi trường ${name}`);
  return value;
}

/** Pool PostgreSQL của Auth; chạy migration khi khởi động. */
@Injectable()
export class Database implements Queryable, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(Database.name);
  private readonly pool: Pool;

  constructor(config: ConfigService) {
    this.pool = new Pool({
      host: config.get<string>('AUTH_DB_HOST')?.trim() || '127.0.0.1',
      port: Number(config.get<string>('AUTH_DB_PORT')) || 5432,
      user: required(config, 'AUTH_DB_USER'),
      password: required(config, 'AUTH_DB_PASSWORD'),
      database: required(config, 'AUTH_DB_NAME'),
      ssl:
        config.get<string>('AUTH_DB_SSL')?.toLowerCase() === 'true'
          ? { rejectUnauthorized: true }
          : false,
      max: POOL_MAX,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      // Một câu lệnh hoặc transaction treo không được giữ kết nối của pool vô thời hạn.
      statement_timeout: 15_000,
      idle_in_transaction_session_timeout: 15_000,
    });
    // Kết nối nhàn rỗi bị server đóng phát ra 'error'; không có handler thì process thoát.
    this.pool.on('error', (error) =>
      this.logger.error(`Lỗi kết nối PostgreSQL nhàn rỗi: ${error.message}`),
    );
  }

  async onModuleInit(): Promise<void> {
    await runMigrations(this.pool);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>> {
    return this.pool.query<R>(text, values);
  }

  /** Chạy `work` trong một transaction; lỗi thì ROLLBACK và ném lại lỗi gốc. */
  async transaction<T>(work: (tx: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
