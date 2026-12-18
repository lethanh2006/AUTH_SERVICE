import type { TypeOrmModuleOptions } from '@nestjs/typeorm';
import type { DataSourceOptions } from 'typeorm';

import { CredentialEntity } from './entities/credential.entity';
import { InitialAuthSchema1797000000000 } from './migrations/1797000000000-initial-auth-schema';
import { RemoveProfileOutbox1797000001000 } from './migrations/1797000001000-remove-profile-outbox';

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Giá trị cấu hình số nguyên dương không hợp lệ: ${value}`);
  }
  return parsed;
}

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Thiếu biến môi trường ${name} của Auth Service`);
  }
  return value;
}

export function authDatabaseOptions(): TypeOrmModuleOptions &
  DataSourceOptions {
  const sslEnabled = process.env.AUTH_DB_SSL?.toLowerCase() === 'true';

  return {
    type: 'postgres',
    host: process.env.AUTH_DB_HOST?.trim() || '127.0.0.1',
    port: positiveInteger(process.env.AUTH_DB_PORT, 5432),
    username: requiredEnvironment('AUTH_DB_USER'),
    password: requiredEnvironment('AUTH_DB_PASSWORD'),
    database: requiredEnvironment('AUTH_DB_NAME'),
    entities: [CredentialEntity],
    migrations: [
      InitialAuthSchema1797000000000,
      RemoveProfileOutbox1797000001000,
    ],
    // Schema luôn khớp code lúc khởi động; tắt khi chạy nhiều bản cùng lúc và migrate bằng tay.
    migrationsRun:
      process.env.AUTH_DB_RUN_MIGRATIONS?.toLowerCase() !== 'false',
    migrationsTableName: 'auth_migrations',
    // Lỗi giữa chừng thì hủy mọi migration của lần chạy, không để schema dở dang.
    migrationsTransactionMode: 'all',
    // Không cho TypeORM tự sửa schema theo entity (có thể xóa cột cùng dữ liệu).
    synchronize: false,
    // Chờ PostgreSQL khởi động tới khoảng 30 giây thay vì thoát ngay.
    retryAttempts: 10,
    retryDelay: 3000,
    // Mỗi request chỉ chạy vài câu ngắn; 10 kết nối đủ tải và chừa chỗ trong max_connections
    // của PostgreSQL cho bản thứ hai, migration và psql.
    poolSize: 10,
    // Driver pg mặc định chờ kết nối vô hạn; database không tới được thì báo lỗi sau 5 giây.
    connectTimeoutMS: 5_000,
    extra: {
      // Giữ kết nối qua các đợt request liên tiếp, trả lại cho PostgreSQL khi rảnh.
      idleTimeoutMillis: 30_000,
      // Câu lệnh hoặc transaction treo không được giữ kết nối của pool vô thời hạn.
      statement_timeout: 15_000,
      idle_in_transaction_session_timeout: 15_000,
    },
    // Bật SSL thì luôn kiểm tra chứng chỉ server, không chấp nhận chứng chỉ giả.
    ssl: sslEnabled ? { rejectUnauthorized: true } : false,
  };
}
