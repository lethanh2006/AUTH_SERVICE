import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';

import { authDatabaseOptions } from '../../database/database.options';
import { newObjectId } from '../../database/mongo-shape';
import { AuthService } from '../auth/auth.service';
import { CredentialRepository } from '../auth/credential.repository';
import { CredentialService } from '../auth/credential.service';
import { OutboxRepository } from './outbox.repository';

// Cần một PostgreSQL thật (không có trong CI): đặt AUTH_TEST_DATABASE_URL trỏ tới một
// server cho phép tạo database, ví dụ postgres://user:pass@127.0.0.1:5432/postgres.
const adminUrl = process.env.AUTH_TEST_DATABASE_URL;
const integration = adminUrl ? describe : describe.skip;

integration('Auth với PostgreSQL thật', () => {
  const databaseName = `auth_test_${randomBytes(6).toString('hex')}`;
  let dataSource: DataSource;
  let credentials: CredentialRepository;
  let outbox: OutboxRepository;
  let auth: AuthService;
  let credentialService: CredentialService;
  const redis = { del: jest.fn().mockResolvedValue(undefined) };

  async function adminClient() {
    const client = new Client({ connectionString: adminUrl });
    await client.connect();
    return client;
  }

  async function events(userId: string) {
    return dataSource.query<
      Array<{
        payload: { version: number; action: string; role?: string };
        publishedAt: Date | null;
      }>
    >(
      `SELECT payload, published_at AS "publishedAt" FROM auth_outbox_events
        WHERE aggregate_id = $1 ORDER BY id`,
      [userId],
    );
  }

  beforeAll(async () => {
    const control = await adminClient();
    await control.query(`CREATE DATABASE ${databaseName}`);
    await control.end();
    const url = new URL(adminUrl!);
    const savedEnvironment = { ...process.env };
    Object.assign(process.env, {
      AUTH_DB_USER: decodeURIComponent(url.username),
      AUTH_DB_PASSWORD: decodeURIComponent(url.password) || 'unused',
      AUTH_DB_NAME: databaseName,
    });
    const options = authDatabaseOptions() as PostgresConnectionOptions;
    process.env = savedEnvironment;

    dataSource = new DataSource({
      ...options,
      host: url.hostname,
      port: Number(url.port || 5432),
      migrationsRun: false,
    });
    await dataSource.initialize();
    await dataSource.runMigrations();
    credentials = new CredentialRepository(dataSource);
    outbox = new OutboxRepository(dataSource);
    credentialService = new CredentialService(
      credentials,
      redis as never,
      outbox,
      { get: () => undefined } as never,
    );
    auth = new AuthService(
      credentials,
      {} as never,
      redis as never,
      {} as never,
      { get: () => undefined } as never,
      credentialService,
    );
  }, 30_000);

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await dataSource?.destroy();
    const control = await adminClient();
    await control.query(`DROP DATABASE IF EXISTS ${databaseName}`);
    await control.end();
  });

  const register = (email: string) =>
    auth.register({ email, username: 'Name', password: 'password123' }, 'req');

  it('chạy migration lại không lỗi và không áp dụng lần hai', async () => {
    await expect(dataSource.runMigrations()).resolves.toEqual([]);
    const rows = await dataSource.query<Array<{ name: string }>>(
      'SELECT name FROM auth_migrations',
    );
    expect(rows).toEqual([{ name: 'InitialAuthSchema1797000000000' }]);
  });

  it('rollback credential khi ghi outbox lỗi', async () => {
    jest
      .spyOn(outbox, 'enqueue')
      .mockRejectedValueOnce(new Error('Injected failure'));

    await expect(register('rollback@example.com')).rejects.toThrow(
      'Injected failure',
    );

    expect(await credentials.findByEmail('rollback@example.com')).toBeNull();
    const rows = await dataSource.query<unknown[]>(
      `SELECT 1 FROM auth_outbox_events WHERE payload->>'email' = 'rollback@example.com'`,
    );
    expect(rows).toHaveLength(0);
  });

  it('tạo credential + CREATE cùng commit và tăng version khi cập nhật đồng thời', async () => {
    const result = await register('ok@example.com');
    const userId = String(result.userId);

    await Promise.all([
      credentialService.updateUserRole(userId, 'user', 'req-2'),
      credentialService.updateUserRole(userId, 'admin', 'req-3'),
    ]);

    const stored = await events(userId);
    expect(stored.map((event) => event.payload.version)).toEqual([1, 2, 3]);
    expect(stored.every((event) => event.publishedAt === null)).toBe(true);
    const credential = await credentials.findById(userId);
    expect(credential?.syncVersion).toBe(3);
    expect(stored[2].payload.role).toBe(credential?.role);
    expect(stored[0].payload).not.toHaveProperty('passwordHash');
  });

  it('rollback đổi role nếu không lưu được sự kiện', async () => {
    const credential = (await credentials.findByEmail('ok@example.com'))!;
    jest
      .spyOn(outbox, 'enqueue')
      .mockRejectedValueOnce(new Error('Injected failure'));

    await expect(
      credentialService.updateUserRole(credential._id, 'user', 'req'),
    ).rejects.toThrow('Injected failure');

    const after = await credentials.findById(credential._id);
    expect(after?.role).toBe(credential.role);
    expect(after?.syncVersion).toBe(3);
  });

  it('email là duy nhất và không thể đổi sang email của người khác', async () => {
    const other = await register('other@example.com');
    const credential = (await credentials.findByEmail('ok@example.com'))!;

    await expect(register('ok@example.com')).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      credentials.isEmailTakenByOther('other@example.com', credential._id),
    ).resolves.toBe(true);
    await expect(
      credentials.isEmailTakenByOther('ok@example.com', credential._id),
    ).resolves.toBe(false);
    await expect(
      credentialService.deleteUserByAdmin(String(other.userId), 'req'),
    ).resolves.toBeDefined();
  });

  it('DELETE đã commit trước lỗi Redis và còn event để relay gửi lại', async () => {
    const credential = (await credentials.findByEmail('ok@example.com'))!;
    redis.del.mockRejectedValueOnce(new Error('Redis down'));

    await expect(
      credentialService.deleteUserByAdmin(credential._id, 'req'),
    ).rejects.toThrow('Redis down');

    expect(await credentials.findById(credential._id)).toBeNull();
    const stored = await events(credential._id);
    const last = stored.at(-1)!;
    expect(last.payload).toMatchObject({ action: 'DELETE', version: 4 });
    expect(last.publishedAt).toBeNull();
  });

  it('introspect chỉ đọc id, email và role; id sai định dạng hoặc không tồn tại thì null', async () => {
    const created = await register('identity@example.com');

    await expect(
      credentials.findIdentity(String(created.userId)),
    ).resolves.toEqual({
      _id: String(created.userId),
      email: 'identity@example.com',
      role: 'user',
    });
    await expect(credentials.findIdentity(newObjectId())).resolves.toBeNull();
    await expect(credentials.findIdentity('khong-phai-id')).resolves.toBeNull();
  });

  describe('hàng đợi outbox', () => {
    async function clearQueue() {
      await dataSource.query('DELETE FROM auth_outbox_events');
    }
    async function enqueue(userId: string) {
      await credentials.inTransaction((manager) =>
        outbox.enqueue(
          { userId, action: 'CREATE', version: 1 },
          manager,
          'req',
        ),
      );
    }

    it('nhận sự kiện cũ nhất trước, thuê nó và không cho worker khác nhận lại', async () => {
      await clearQueue();
      await enqueue('user-a');
      await enqueue('user-b');

      const first = await outbox.claimNext('lease-1', 30_000);
      const second = await outbox.claimNext('lease-2', 30_000);
      const none = await outbox.claimNext('lease-3', 30_000);

      expect(first?.payload).toMatchObject({ userId: 'user-a' });
      expect(first?.attempts).toBe(1);
      expect(second?.payload).toMatchObject({ userId: 'user-b' });
      expect(none).toBeNull();
    });

    it('hai worker nhận cùng lúc không bao giờ nhận trùng một sự kiện', async () => {
      await clearQueue();
      for (const id of ['c1', 'c2', 'c3', 'c4']) await enqueue(id);

      const claimed = await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          outbox.claimNext(`lease-${index}`, 30_000),
        ),
      );

      const ids = claimed.flatMap((event) => (event ? [event.eventId] : []));
      expect(ids).toHaveLength(4);
      expect(new Set(ids).size).toBe(4);
    });

    it('hết hạn thuê thì nhận lại được, và chỉ worker đang giữ lease mới đánh dấu đã gửi', async () => {
      await clearQueue();
      await enqueue('user-lease');
      const first = (await outbox.claimNext('old-lease', 1))!;
      await new Promise((resolve) => setTimeout(resolve, 20));
      const again = (await outbox.claimNext('new-lease', 30_000))!;

      await outbox.markPublished(again.eventId, 'old-lease');
      const [stillPending] = await dataSource.query<
        Array<{ published_at: Date | null }>
      >(`SELECT published_at FROM auth_outbox_events WHERE event_id = $1`, [
        again.eventId,
      ]);
      await outbox.markPublished(again.eventId, 'new-lease');
      const [published] = await dataSource.query<
        Array<{ published_at: Date | null }>
      >(`SELECT published_at FROM auth_outbox_events WHERE event_id = $1`, [
        again.eventId,
      ]);

      expect(again.eventId).toBe(first.eventId);
      expect(again.attempts).toBe(2);
      expect(stillPending.published_at).toBeNull();
      expect(published.published_at).toBeInstanceOf(Date);
    });

    it('hẹn gửi lại nhả lease và ghi lý do; sự kiện chưa đến hạn không được nhận', async () => {
      await clearQueue();
      await enqueue('user-retry');
      const event = (await outbox.claimNext('lease-r', 30_000))!;

      await outbox.scheduleRetry(
        event.eventId,
        'lease-r',
        60_000,
        'PublishError',
      );

      await expect(outbox.claimNext('lease-x', 30_000)).resolves.toBeNull();
      const rows = await dataSource.query<
        Array<{ lease_token: string | null; last_error: string | null }>
      >(
        `SELECT lease_token, last_error FROM auth_outbox_events WHERE event_id = $1`,
        [event.eventId],
      );
      expect(rows[0]).toEqual({
        lease_token: null,
        last_error: 'PublishError',
      });
    });

    it('chỉ dọn các sự kiện đã gửi quá hạn giữ lại', async () => {
      await clearQueue();
      await enqueue('user-old');
      await enqueue('user-new');
      await enqueue('user-pending');
      await dataSource.query(
        `UPDATE auth_outbox_events
            SET published_at = now() - interval '8 days'
          WHERE aggregate_id = 'user-old'`,
      );
      await dataSource.query(
        `UPDATE auth_outbox_events SET published_at = now()
          WHERE aggregate_id = 'user-new'`,
      );

      const removed = await outbox.purgePublished(7 * 24 * 60 * 60 * 1000);

      expect(removed).toBe(1);
      const rows = await dataSource.query<Array<{ aggregate_id: string }>>(
        `SELECT aggregate_id FROM auth_outbox_events ORDER BY id`,
      );
      expect(rows.map((row) => row.aggregate_id)).toEqual([
        'user-new',
        'user-pending',
      ]);
    });
  });
});
