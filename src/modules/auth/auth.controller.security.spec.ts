import { GUARDS_METADATA } from '@nestjs/common/constants';

import {
  AUTHENTICATED_KEY,
  ROLES_KEY,
} from '../../common/decorators/access.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { AuthController } from './auth.controller';

const handler = (name: keyof AuthController): object =>
  AuthController.prototype[name];

describe('AuthController security metadata', () => {
  it('mọi route đi qua RolesGuard', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AuthController)).toContain(
      RolesGuard,
    );
  });

  it.each(['getMyProfile', 'updateMyEmail', 'deleteMyAccount'] as Array<
    keyof AuthController
  >)('bắt buộc danh tính do Gateway ký cho %s', (name) => {
    expect(Reflect.getMetadata(AUTHENTICATED_KEY, handler(name))).toBe(true);
  });

  it.each([
    'updateUserRole',
    'getUserProfileByAdmin',
    'deleteUserByAdmin',
  ] as Array<keyof AuthController>)('bắt buộc vai trò admin cho %s', (name) => {
    expect(Reflect.getMetadata(ROLES_KEY, handler(name))).toEqual(['admin']);
  });

  it.each(['register', 'login', 'verifyOtp'] as Array<keyof AuthController>)(
    'giữ route công khai %s không yêu cầu danh tính',
    (name) => {
      expect(
        Reflect.getMetadata(AUTHENTICATED_KEY, handler(name)),
      ).toBeUndefined();
      expect(Reflect.getMetadata(ROLES_KEY, handler(name))).toBeUndefined();
    },
  );
});
