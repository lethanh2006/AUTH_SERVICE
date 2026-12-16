import { AuthService } from './auth.service';
import type { CredentialRepository } from './credential.repository';
import { CredentialService } from './credential.service';

describe('Auth introspection concurrent reads', () => {
  const userId = '507f1f77bcf86cd799439011';
  const original = {
    _id: userId,
    email: 'user@example.com',
    role: 'user',
    syncVersion: 1,
  };

  function setup(cacheTtlMs = 0) {
    let credential: typeof original | null = { ...original };
    const credentials = {
      findIdentity: jest.fn(() => Promise.resolve(credential)),
      update: jest.fn(
        (_id: string, changes: Partial<typeof original>): Promise<unknown> => {
          credential = { ...original, ...changes };
          return Promise.resolve(credential);
        },
      ),
      delete: jest.fn(() => {
        const previous = credential;
        credential = null;
        return Promise.resolve(previous);
      }),
      inTransaction: jest.fn((work: (session: object) => Promise<unknown>) =>
        work({}),
      ),
    };
    const jwt = {
      verify: jest.fn((token: string) => {
        if (token === 'expired') throw new Error('jwt expired');
        return {
          tokenType: 'access',
          user: { _id: userId, username: token, role: 'admin' },
        };
      }),
    };
    const redis = { del: jest.fn().mockResolvedValue(undefined) };
    const config = { get: jest.fn().mockReturnValue(cacheTtlMs) };
    const credentialService = new CredentialService(
      credentials as unknown as CredentialRepository,
      redis as never,
      { enqueue: jest.fn().mockResolvedValue(undefined) } as never,
      config as never,
    );
    const service = new AuthService(
      {} as never,
      jwt as never,
      redis as never,
      {} as never,
      config as never,
      credentialService,
    );
    return { service, credentialService, credentials, jwt };
  }

  it('xác minh từng token, gộp lượt đọc DB và giữ username của từng token', async () => {
    const { service, credentials, jwt } = setup();
    const result = await Promise.all([
      service.validateToken('name-1'),
      service.validateToken('name-2'),
    ]);
    expect(jwt.verify).toHaveBeenCalledTimes(2);
    expect(credentials.findIdentity).toHaveBeenCalledTimes(1);
    expect(result.map((value) => value.user?.username)).toEqual([
      'name-1',
      'name-2',
    ]);
    expect(result.map((value) => value.user?.role)).toEqual(['user', 'user']);
    await service.validateToken('name-3');
    expect(credentials.findIdentity).toHaveBeenCalledTimes(2);
  });

  it('từ chối token hết hạn dù có lượt đọc của token hợp lệ đang chờ', async () => {
    const { service, credentials } = setup();
    let resolve!: (value: typeof original) => void;
    credentials.findIdentity.mockReturnValueOnce(
      new Promise((accept) => {
        resolve = accept;
      }),
    );
    const valid = service.validateToken('valid');
    await expect(service.validateToken('expired')).resolves.toEqual({
      valid: false,
      message: 'jwt expired',
    });
    expect(credentials.findIdentity).toHaveBeenCalledTimes(1);
    resolve(original);
    expect((await valid).valid).toBe(true);
  });

  it('đổi role chặn lượt đọc credential cũ đang chờ', async () => {
    const { service, credentialService, credentials } = setup();
    let resolve!: (value: typeof original) => void;
    credentials.findIdentity.mockReturnValueOnce(
      new Promise((accept) => {
        resolve = accept;
      }),
    );
    const oldRead = service.validateToken('old');
    await Promise.resolve();
    await credentialService.updateUserRole(userId, 'admin', 'request-id');
    const fresh = await service.validateToken('fresh');
    expect(fresh.user?.role).toBe('admin');
    expect(credentials.findIdentity).toHaveBeenCalledTimes(2);
    resolve(original);
    await oldRead;
    expect((await service.validateToken('after')).user?.role).toBe('admin');
  });

  it('phục vụ lượt đọc lặp từ cache ngắn nhưng xoá cache sau khi đổi role', async () => {
    const { service, credentialService, credentials } = setup(2000);
    expect((await service.validateToken('one')).user?.role).toBe('user');
    expect((await service.validateToken('two')).user?.role).toBe('user');
    expect(credentials.findIdentity).toHaveBeenCalledTimes(1);
    await credentialService.updateUserRole(userId, 'admin', 'request-id');
    expect((await service.validateToken('three')).user?.role).toBe('admin');
    expect(credentials.findIdentity).toHaveBeenCalledTimes(2);
  });

  it('xoá cache danh tính sau khi xoá tài khoản', async () => {
    const { service, credentialService, credentials } = setup(2000);
    expect((await service.validateToken('one')).valid).toBe(true);
    await credentialService.deleteUserByAdmin(userId, 'request-id');
    expect((await service.validateToken('two')).valid).toBe(false);
    expect(credentials.findIdentity).toHaveBeenCalledTimes(2);
  });

  it('xoá tài khoản chặn lượt đọc đang chờ và từ chối request mới ngay', async () => {
    const { service, credentialService, credentials } = setup();
    let resolve!: (value: typeof original) => void;
    credentials.findIdentity.mockReturnValueOnce(
      new Promise((accept) => {
        resolve = accept;
      }),
    );
    const oldRead = service.validateToken('old');
    await Promise.resolve();
    await credentialService.deleteUserByAdmin(userId, 'request-id');
    expect(await service.validateToken('new')).toEqual({
      valid: false,
      message: 'Tài khoản không còn tồn tại',
    });
    resolve(original);
    await oldRead;
    expect((await service.validateToken('after')).valid).toBe(false);
  });
});
