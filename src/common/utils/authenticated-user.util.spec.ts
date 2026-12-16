import {
  decodeUserPayload,
  parseAuthenticatedUser,
} from './authenticated-user.util';

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64');

describe('parseAuthenticatedUser', () => {
  it('chỉ giữ các trường đã biết và bắt buộc có _id', () => {
    expect(
      parseAuthenticatedUser({
        _id: 'u1',
        role: 'admin',
        email: 7,
        password: 'x',
      }),
    ).toEqual({ _id: 'u1', role: 'admin' });
    for (const bad of [null, [], 'u1', {}, { _id: '' }, { _id: 5 }]) {
      expect(parseAuthenticatedUser(bad)).toBeNull();
    }
  });
});

describe('decodeUserPayload', () => {
  it('giải mã payload base64 do Gateway gửi', () => {
    expect(
      decodeUserPayload(encode({ _id: 'u1', username: 'an', role: 'user' })),
    ).toEqual({ _id: 'u1', username: 'an', role: 'user' });
  });

  it('trả null khi payload không phải JSON hoặc thiếu _id', () => {
    expect(decodeUserPayload('khong-phai-base64-json')).toBeNull();
    expect(decodeUserPayload(encode({ role: 'admin' }))).toBeNull();
  });
});
