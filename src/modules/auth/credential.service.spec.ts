import { OAuth2Client } from 'google-auth-library';

import { AuthService } from './auth.service';
import type { CredentialRepository } from './credential.repository';
import { CredentialService } from './credential.service';

describe('Ghi tài khoản ở Auth', () => {
  const userId = '507f1f77bcf86cd799439011';
  const cred = { _id: userId, email: 'test@example.com', role: 'user' };
  const payload = Buffer.from(
    JSON.stringify({ _id: userId, role: 'user' }),
  ).toString('base64');

  function setup() {
    const credentials = {
      findByEmail: jest.fn().mockResolvedValue(null),
      isEmailTakenByOther: jest.fn().mockResolvedValue(false),
      listIdentities: jest
        .fn()
        .mockResolvedValue([{ _id: userId, email: cred.email, role: 'ADMIN' }]),
      create: jest.fn().mockResolvedValue(cred),
      update: jest.fn().mockResolvedValue(cred),
      delete: jest.fn().mockResolvedValue(true),
    };
    const rabbit = { publish: jest.fn() };
    const redis = {
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTH_IDENTITY_CACHE_TTL_MS') return undefined;
        if (key === 'GOOGLE_WEB_CLIENT_ID') return 'google-web-client-id';
        return undefined;
      }),
    };
    const credentialService = new CredentialService(
      credentials as unknown as CredentialRepository,
      redis as never,
      config as never,
    );
    const jwt = { sign: jest.fn().mockReturnValue('token') };
    const service = new AuthService(
      credentials as unknown as CredentialRepository,
      jwt as never,
      redis as never,
      rabbit as never,
      config as never,
      credentialService,
    );
    return { service, credentialService, credentials, jwt, rabbit, redis };
  }
  afterEach(() => jest.restoreAllMocks());

  it('đăng ký chỉ tạo tài khoản (email, mật khẩu đã băm, vai trò user)', async () => {
    const { service, credentials, rabbit } = setup();

    await expect(
      service.register({ email: cred.email, password: 'password123' }),
    ).resolves.toMatchObject({ userId });

    const [created] = credentials.create.mock.calls[0] as [
      { email: string; passwordHash: string; role: string },
    ];
    expect(created).toEqual({
      email: cred.email,
      passwordHash: expect.any(String) as string,
      role: 'user',
    });
    expect(created.passwordHash).not.toBe('password123');
    expect(rabbit.publish).not.toHaveBeenCalled();
  });

  it('từ chối đăng ký email đã có', async () => {
    const { service, credentials } = setup();
    credentials.findByEmail.mockResolvedValue(cred);

    await expect(
      service.register({ email: cred.email, password: 'password123' }),
    ).rejects.toMatchObject({ code: 'EMAIL_TAKEN' });
    expect(credentials.create).not.toHaveBeenCalled();
  });

  it('từ chối đổi email sang email của người khác mà không ghi gì', async () => {
    const { credentialService, credentials } = setup();
    credentials.isEmailTakenByOther.mockResolvedValue(true);

    await expect(
      credentialService.updateMyEmail(payload, 'taken@example.com'),
    ).rejects.toMatchObject({ code: 'EMAIL_TAKEN' });
    expect(credentials.update).not.toHaveBeenCalled();
  });

  it('báo lỗi khi đổi vai trò hoặc xóa tài khoản không tồn tại', async () => {
    const { credentialService, credentials } = setup();
    credentials.update.mockResolvedValue(null);
    credentials.delete.mockResolvedValue(false);

    await expect(
      credentialService.updateUserRole(userId, 'admin'),
    ).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' });
    await expect(
      credentialService.deleteUserByAdmin(userId),
    ).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' });
  });

  it('xóa tài khoản trước, rồi mới thu hồi refresh token', async () => {
    const { credentialService, credentials, redis } = setup();
    redis.del.mockRejectedValue(new Error('Redis down'));

    await expect(credentialService.deleteMyAccount(payload)).rejects.toThrow(
      'Redis down',
    );
    expect(credentials.delete).toHaveBeenCalledWith(userId);
  });

  it('danh bạ admin trả email và vai trò đã chuẩn hóa', async () => {
    const { credentialService } = setup();

    await expect(credentialService.listUsersByAdmin()).resolves.toEqual({
      users: [{ _id: userId, email: cred.email, role: 'admin' }],
    });
  });

  it('tài khoản Google mới: tạo tài khoản, trả tên Google ngoài token để Gateway đặt tên hồ sơ', async () => {
    jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({
      getPayload: () => ({
        email: cred.email,
        email_verified: true,
        name: 'Google Name',
      }),
    } as never);
    const { service, credentials, jwt } = setup();

    const session = await service.loginWithGoogle('google-token');

    expect(credentials.create).toHaveBeenCalledWith({
      email: cred.email,
      passwordHash: expect.any(String) as string,
      role: 'user',
    });
    expect(session.googleName).toBe('Google Name');
    expect(jwt.sign).toHaveBeenCalledWith({
      user: { _id: userId, email: cred.email, role: 'user' },
      tokenType: 'access',
    });
  });

  it('Google từ chối ID token: trả GOOGLE_TOKEN_INVALID, không lộ lý do nội bộ', async () => {
    jest
      .spyOn(OAuth2Client.prototype, 'verifyIdToken')
      .mockRejectedValue(
        new Error('Wrong number of segments in token') as never,
      );
    const { service, credentials } = setup();

    await expect(service.loginWithGoogle('bad-token')).rejects.toMatchObject({
      code: 'GOOGLE_TOKEN_INVALID',
      message: 'Google Token không hợp lệ hoặc đã hết hạn',
    });
    expect(credentials.create).not.toHaveBeenCalled();
  });

  it('refresh token sai trả REFRESH_TOKEN_INVALID; lỗi Postgres không bị đổi thành 401', async () => {
    const { service, credentials, jwt } = setup();
    Object.assign(jwt, {
      verify: jest.fn((token: string) => {
        if (token === 'forged') throw new Error('invalid signature');
        return { tokenType: 'refresh', sub: userId, jti: 'jti-1' };
      }),
    });
    Object.assign(credentials, {
      findById: jest.fn().mockRejectedValue(new Error('Postgres down')),
    });

    await expect(service.refreshToken('forged')).rejects.toMatchObject({
      code: 'REFRESH_TOKEN_INVALID',
    });
    await expect(service.refreshToken('valid')).rejects.toThrow(
      'Postgres down',
    );
  });
});
