import { UnauthorizedException } from '@nestjs/common';

import { requireUserPayload } from './authenticated-user.util';

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64');

describe('requireUserPayload', () => {
  it('giải mã payload Gateway thành người dùng gọi API', () => {
    expect(
      requireUserPayload(
        encode({ _id: 'u1', username: 'an', role: 'user', password: 'x' }),
      ),
    ).toEqual({ _id: 'u1', username: 'an', role: 'user' });
  });

  it('từ chối payload thiếu', () => {
    for (const missing of [undefined, '']) {
      expect(() => requireUserPayload(missing)).toThrow(
        new UnauthorizedException('Thiếu payload thông tin người dùng'),
      );
    }
  });

  it('từ chối payload không có _id hợp lệ hoặc không đọc được', () => {
    for (const payload of [encode({ role: 'admin' }), 'khong-phai-json']) {
      expect(() => requireUserPayload(payload)).toThrow(
        new UnauthorizedException('Payload thông tin người dùng không hợp lệ'),
      );
    }
  });
});
