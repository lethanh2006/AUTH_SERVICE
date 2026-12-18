import { AuthService } from './auth.service';
import type { CredentialRepository } from './credential.repository';
import { CredentialService } from './credential.service';

describe('Auth introspection concurrent reads', () => {
  const userId = '507f1f77bcf86cd799439011';
  const original = {
    _id: userId,
    email: 'user@example.com',
    role: 'user',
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
        const existed = credential !== null;
        credential = null;
        return Promise.resolve(existed);
      }),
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

  it('lỗi Postgres khi đọc danh tính ném tiếp, không thành token không hợp lệ', async () => {
    const { service, credentials } = setup();
    credentials.findIdentity.mockRejectedValueOnce(new Error('Postgres down'));

    await expect(service.validateToken('any')).rejects.toThrow('Postgres down');
  });

  it('xác minh từng token, gộp lượt đọc DB và trả danh tính mới từ DB (không có username)', async () => {
    const { service, credentials, jwt } = setup();
    const result = await Promise.all([
      service.validateToken('name-1'),
      service.validateToken('name-2'),
    ]);
    expect(jwt.verify).toHaveBeenCalledTimes(2);
    expect(credentials.findIdentity).toHaveBeenCalledTimes(1);
    expect(result.map((value) => value.user)).toEqual([
      { _id: userId, email: original.email, role: 'user' },
      { _id: userId, email: original.email, role: 'user' },
    ]);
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
      code: 'TOKEN_INVALID',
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
    await credentialService.updateUserRole(userId, 'admin');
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
    await credentialService.updateUserRole(userId, 'admin');
    expect((await service.validateToken('three')).user?.role).toBe('admin');
    expect(credentials.findIdentity).toHaveBeenCalledTimes(2);
  });

  it('xoá cache danh tính sau khi xoá tài khoản', async () => {
    const { service, credentialService, credentials } = setup(2000);
    expect((await service.validateToken('one')).valid).toBe(true);
    await credentialService.deleteUserByAdmin(userId);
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
    await credentialService.deleteUserByAdmin(userId);
    expect(await service.validateToken('new')).toEqual({
      valid: false,
      code: 'ACCOUNT_DELETED',
    });
    resolve(original);
    await oldRead;
    expect((await service.validateToken('after')).valid).toBe(false);
  });
});
