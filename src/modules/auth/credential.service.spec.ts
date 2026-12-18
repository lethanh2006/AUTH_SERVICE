import axios from 'axios';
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
        return 'http://user.test';
      }),
    };
    const credentialService = new CredentialService(
      credentials as unknown as CredentialRepository,
      redis as never,
      config as never,
    );
    const service = new AuthService(
      credentials as unknown as CredentialRepository,
      { sign: jest.fn().mockReturnValue('token') } as never,
      redis as never,
      rabbit as never,
      config as never,
      credentialService,
    );
    return { service, credentialService, credentials, rabbit, redis };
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
    ).rejects.toThrow('Email đã được đăng ký trước đó!');
    expect(credentials.create).not.toHaveBeenCalled();
  });

  it('từ chối đổi email sang email của người khác mà không ghi gì', async () => {
    const { credentialService, credentials } = setup();
    credentials.isEmailTakenByOther.mockResolvedValue(true);

    await expect(
      credentialService.updateMyEmail(payload, 'taken@example.com'),
    ).rejects.toThrow('đã được đăng ký bởi người dùng khác');
    expect(credentials.update).not.toHaveBeenCalled();
  });

  it('báo lỗi khi đổi vai trò hoặc xóa tài khoản không tồn tại', async () => {
    const { credentialService, credentials } = setup();
    credentials.update.mockResolvedValue(null);
    credentials.delete.mockResolvedValue(false);

    await expect(
      credentialService.updateUserRole(userId, 'admin'),
    ).rejects.toThrow('Không tìm thấy tài khoản người dùng!');
    await expect(credentialService.deleteUserByAdmin(userId)).rejects.toThrow(
      'Không tìm thấy tài khoản người dùng!',
    );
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

  it('tài khoản Google mới: tạo tài khoản, tên lấy từ Google khi User chưa có hồ sơ', async () => {
    jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({
      getPayload: () => ({
        email: cred.email,
        email_verified: true,
        name: 'Google Name',
      }),
    } as never);
    const userRequest = jest
      .spyOn(axios, 'get')
      .mockRejectedValueOnce(new Error('Profile not created yet'));
    const { service, credentials } = setup();

    const session = await service.loginWithGoogle('google-token', 'req');

    expect(credentials.create).toHaveBeenCalledWith({
      email: cred.email,
      passwordHash: expect.any(String) as string,
      role: 'user',
    });
    expect(userRequest).toHaveBeenCalledWith(
      `http://user.test/api/user/internal/${userId}`,
      expect.objectContaining({
        headers: { 'x-request-id': 'req' },
        timeout: 1_500,
      }),
    );
    expect(session.user.username).toBe('Google Name');
  });
});
