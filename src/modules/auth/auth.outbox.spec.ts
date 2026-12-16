import axios from 'axios';
import { OAuth2Client } from 'google-auth-library';

import { AuthService } from './auth.service';
import type { CredentialRepository } from './credential.repository';
import { CredentialService } from './credential.service';

describe('Auth ghi outbox chung transaction', () => {
  const userId = '507f1f77bcf86cd799439011';
  const cred = {
    _id: userId,
    email: 'test@example.com',
    role: 'user',
    syncVersion: 3,
    syncUsername: 'Tên ban đầu',
  };
  const payload = Buffer.from(
    JSON.stringify({ _id: userId, role: 'user' }),
  ).toString('base64');

  function setup() {
    const session = { transaction: true };
    const credentials = {
      inTransaction: jest.fn((work: (s: unknown) => Promise<unknown>) =>
        work(session),
      ),
      findByEmail: jest.fn().mockResolvedValue(null),
      isEmailTakenByOther: jest.fn().mockResolvedValue(false),
      create: jest.fn().mockResolvedValue({ ...cred, syncVersion: 1 }),
      update: jest.fn().mockResolvedValue(cred),
      delete: jest.fn().mockResolvedValue(cred),
    };
    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const rabbit = {
      publish: jest.fn().mockRejectedValue(new Error('RabbitMQ down')),
    };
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
      outbox as never,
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
    return {
      service,
      credentialService,
      credentials,
      outbox,
      rabbit,
      redis,
      session,
    };
  }
  afterEach(() => jest.restoreAllMocks());

  it('đăng ký vẫn thành công khi broker hỏng và không publish trong request', async () => {
    const { service, credentials, outbox, rabbit, session } = setup();
    await service.register(
      { email: cred.email, password: 'password123', username: 'Tên ban đầu' },
      'req',
    );
    expect(credentials.create).toHaveBeenCalledWith(
      expect.objectContaining({ syncVersion: 1, syncUsername: 'Tên ban đầu' }),
      session,
    );
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'CREATE',
        userId,
        version: 1,
        email: cred.email,
        username: 'Tên ban đầu',
      }),
      session,
      'req',
    );
    expect(rabbit.publish).not.toHaveBeenCalled();
  });

  it.each(['role', 'email', 'self-delete', 'admin-delete'])(
    'lưu sự kiện %s cùng session với credential',
    async (operation) => {
      const { credentialService, credentials, outbox, rabbit, session } =
        setup();
      if (operation === 'role')
        await credentialService.updateUserRole(userId, 'admin', 'req');
      if (operation === 'email')
        await credentialService.updateMyEmail(
          payload,
          'new@example.com',
          'req',
        );
      if (operation === 'self-delete')
        await credentialService.deleteMyAccount(payload, 'req');
      if (operation === 'admin-delete')
        await credentialService.deleteUserByAdmin(userId, 'req');
      const deleting = operation.includes('delete');
      expect(outbox.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          userId,
          version: deleting ? 4 : 3,
          action: deleting
            ? 'DELETE'
            : operation === 'role'
              ? 'UPDATE_ROLE'
              : 'UPDATE_EMAIL',
        }),
        session,
        'req',
      );
      if (deleting)
        expect(credentials.delete).toHaveBeenCalledWith(userId, session);
      else
        expect(credentials.update).toHaveBeenCalledWith(
          userId,
          expect.any(Object),
          session,
        );
      expect(rabbit.publish).not.toHaveBeenCalled();
    },
  );

  it('không trả thành công nếu ghi outbox thất bại', async () => {
    const { service, outbox } = setup();
    outbox.enqueue.mockRejectedValue(new Error('DB failed'));
    await expect(
      service.register(
        { email: cred.email, password: 'password123', username: 'Name' },
        'req',
      ),
    ).rejects.toThrow('DB failed');
  });

  it('từ chối đổi email sang email của người khác mà không ghi gì', async () => {
    const { credentialService, credentials, outbox } = setup();
    credentials.isEmailTakenByOther.mockResolvedValue(true);

    await expect(
      credentialService.updateMyEmail(payload, 'taken@example.com', 'req'),
    ).rejects.toThrow('đã được đăng ký bởi người dùng khác');
    expect(credentials.update).not.toHaveBeenCalled();
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('xóa tài khoản vẫn lưu DELETE trước khi Redis thất bại', async () => {
    const { credentialService, outbox, redis } = setup();
    redis.del.mockRejectedValue(new Error('Redis down'));
    await expect(
      credentialService.deleteUserByAdmin(userId, 'req'),
    ).rejects.toThrow('Redis down');
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'DELETE' }),
      expect.anything(),
      'req',
    );
  });

  it('tài khoản Google mới cũng lưu CREATE vào outbox', async () => {
    jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({
      getPayload: () => ({
        email: cred.email,
        email_verified: true,
        name: 'Google Name',
      }),
    } as never);
    const userRequest = jest
      .spyOn(axios, 'get')
      .mockRejectedValueOnce(new Error('Profile not synced yet'));
    const { service, outbox, rabbit } = setup();
    await service.loginWithGoogle('google-token', 'req');
    expect(userRequest).toHaveBeenCalledWith(
      `http://user.test/api/user/internal/${userId}`,
      expect.objectContaining({
        headers: { 'x-request-id': 'req' },
        timeout: 1_500,
      }),
    );
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CREATE', version: 1 }),
      expect.anything(),
      'req',
    );
    expect(rabbit.publish).not.toHaveBeenCalled();
  });
});
