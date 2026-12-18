import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';

import { authDatabaseOptions } from '../../database/database.options';
import { newObjectId } from '../../database/mongo-shape';
import { AuthService } from './auth.service';
import { CredentialRepository } from './credential.repository';
import { CredentialService } from './credential.service';

// Cần một PostgreSQL thật (không có trong CI): đặt AUTH_TEST_DATABASE_URL trỏ tới một
// server cho phép tạo database, ví dụ postgres://user:pass@127.0.0.1:5432/postgres.
const adminUrl = process.env.AUTH_TEST_DATABASE_URL;
const integration = adminUrl ? describe : describe.skip;

integration('Auth với PostgreSQL thật', () => {
  const databaseName = `auth_test_${randomBytes(6).toString('hex')}`;
  let dataSource: DataSource;
  let credentials: CredentialRepository;
  let auth: AuthService;
  let credentialService: CredentialService;
  const redis = { del: jest.fn().mockResolvedValue(undefined) };

  async function adminClient() {
    const client = new Client({ connectionString: adminUrl });
    await client.connect();
    return client;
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
    credentialService = new CredentialService(
      credentials,
      redis as never,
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

  afterAll(async () => {
    await dataSource?.destroy();
    const control = await adminClient();
    await control.query(`DROP DATABASE IF EXISTS ${databaseName}`);
    await control.end();
  });

  const register = (email: string) =>
    auth.register({ email, password: 'password123' });

  it('chạy migration lại không lỗi; không còn bảng outbox và cột sync_*', async () => {
    await expect(dataSource.runMigrations()).resolves.toEqual([]);
    const migrations = await dataSource.query<Array<{ name: string }>>(
      'SELECT name FROM auth_migrations ORDER BY id',
    );
    expect(migrations.map((row) => row.name)).toEqual([
      'InitialAuthSchema1797000000000',
      'RemoveProfileOutbox1797000001000',
    ]);
    const leftovers = await dataSource.query<Array<{ name: string }>>(
      `SELECT table_name AS name FROM information_schema.tables
        WHERE table_name = 'auth_outbox_events'
       UNION ALL
       SELECT column_name FROM information_schema.columns
        WHERE table_name = 'credentials' AND column_name LIKE 'sync\\_%'`,
    );
    expect(leftovers).toEqual([]);
  });

  it('email là duy nhất và không thể đổi sang email của người khác', async () => {
    const other = await register('other@example.com');
    const created = await register('ok@example.com');

    await expect(register('ok@example.com')).rejects.toMatchObject({
      code: 'EMAIL_TAKEN',
    });
    await expect(
      credentials.isEmailTakenByOther('other@example.com', created.userId),
    ).resolves.toBe(true);
    await expect(
      credentials.isEmailTakenByOther('ok@example.com', created.userId),
    ).resolves.toBe(false);
    await expect(
      credentialService.deleteUserByAdmin(String(other.userId)),
    ).resolves.toBeDefined();
  });

  it('đổi vai trò được lưu; xóa rồi thì không đổi hay xóa lại được', async () => {
    const credential = (await credentials.findByEmail('ok@example.com'))!;

    await credentialService.updateUserRole(credential._id, 'admin');
    expect((await credentials.findById(credential._id))?.role).toBe('admin');

    await credentialService.deleteUserByAdmin(credential._id);
    expect(await credentials.findById(credential._id)).toBeNull();
    await expect(
      credentialService.updateUserRole(credential._id, 'user'),
    ).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' });
    await expect(
      credentialService.deleteUserByAdmin(credential._id),
    ).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' });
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

  it('danh bạ admin liệt kê mọi tài khoản theo email', async () => {
    await register('b-list@example.com');
    await register('a-list@example.com');

    const { users } = await credentialService.listUsersByAdmin();

    const emails = users.map((user) => user.email);
    expect(emails).toEqual([...emails].sort());
    expect(emails).toEqual(
      expect.arrayContaining(['a-list@example.com', 'b-list@example.com']),
    );
    expect(Object.keys(users[0]).sort()).toEqual(['_id', 'email', 'role']);
  });
});
