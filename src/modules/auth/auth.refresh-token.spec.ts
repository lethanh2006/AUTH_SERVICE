import { UnauthorizedException } from '@nestjs/common';

import { newObjectId } from '../../database/mongo-shape';
import { AuthService } from './auth.service';

describe('AuthService refresh token', () => {
  const userId = newObjectId();
  const credential = {
    _id: userId,
    email: 'user@example.com',
    role: 'user',
  };

  function createService(canRotate = true) {
    const credentialModel = {
      findById: jest.fn().mockResolvedValue(credential),
    };
    const jwtService = {
      verify: jest.fn().mockReturnValue({
        sub: userId,
        jti: 'refresh-id',
        tokenType: 'refresh',
      }),
      sign: jest
        .fn()
        .mockReturnValueOnce('new-access-token')
        .mockReturnValueOnce('new-refresh-token'),
    };
    const redisService = {
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
      rotate: jest.fn().mockResolvedValue(canRotate),
    };
    const service = new AuthService(
      credentialModel as never,
      jwtService as never,
      redisService as never,
      {} as never,
      { get: jest.fn(() => undefined) } as never,
      {} as never,
    );

    return { service, credentialModel, jwtService, redisService };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('xác minh hạn dùng và xoay refresh token sau mỗi lần dùng', async () => {
    const { service, jwtService, redisService } = createService();

    await expect(service.refreshToken('old-refresh-token')).resolves.toEqual({
      message: 'Làm mới token thành công!',
      token: 'new-access-token',
      refreshToken: 'new-refresh-token',
      user: {
        _id: userId,
        email: credential.email,
        role: credential.role,
      },
    });

    expect(jwtService.verify).toHaveBeenCalledWith('old-refresh-token');
    expect(redisService.rotate).toHaveBeenCalledWith(
      `refresh_token:${userId}`,
      'refresh-id',
      expect.any(String),
      30 * 24 * 60 * 60,
    );
  });

  it('từ chối refresh token đã bị thay thế', async () => {
    const { service, credentialModel, jwtService } = createService(false);

    await expect(
      service.refreshToken('old-refresh-token'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(credentialModel.findById).toHaveBeenCalledWith(userId);
    expect(jwtService.sign).toHaveBeenCalledTimes(2);
  });

  it('không cho dùng refresh token để truy cập API', async () => {
    const { service, credentialModel } = createService();

    await expect(service.validateToken('refresh-token')).resolves.toEqual({
      valid: false,
      message: 'Refresh token không thể dùng để truy cập API',
    });
    expect(credentialModel.findById).not.toHaveBeenCalled();
  });
});
