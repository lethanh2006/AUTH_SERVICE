import { UnauthorizedException } from '@nestjs/common';

import type { AuthenticatedUser } from '../interfaces/authenticated-user.interface';

/** Giữ lại các trường đã biết; null nếu không phải object hoặc thiếu `_id`. */
export function parseAuthenticatedUser(
  value: unknown,
): AuthenticatedUser | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record._id !== 'string' || record._id.length === 0) return null;
  return {
    _id: record._id,
    ...(typeof record.email === 'string' ? { email: record.email } : {}),
    ...(typeof record.username === 'string'
      ? { username: record.username }
      : {}),
    ...(typeof record.role === 'string' ? { role: record.role } : {}),
  };
}

/** Đọc người dùng từ `x-user-payload` (base64 của JSON); null nếu không đọc được. */
export function decodeUserPayload(encoded: string): AuthenticatedUser | null {
  try {
    return parseAuthenticatedUser(
      JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')),
    );
  } catch {
    return null;
  }
}

/** Người dùng trong payload Gateway; thiếu hoặc sai thì trả 401. */
export function requireUserPayload(
  encoded: string | undefined,
): AuthenticatedUser {
  if (!encoded) {
    throw new UnauthorizedException('Thiếu payload thông tin người dùng');
  }
  const user = decodeUserPayload(encoded);
  if (!user) {
    throw new UnauthorizedException(
      'Payload thông tin người dùng không hợp lệ',
    );
  }
  return user;
}
