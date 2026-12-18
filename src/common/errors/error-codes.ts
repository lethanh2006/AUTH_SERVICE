import { HttpStatus } from '@nestjs/common';

import type { ErrorDefinition } from './app.exception';

/**
 * Mọi lỗi nghiệp vụ Auth trả cho client. Client rẽ nhánh theo mã; câu thông báo chỉ để hiển thị
 * và đổi được mà không ảnh hưởng client.
 */
export const ERRORS = {
  AUTH_REQUIRED: {
    status: HttpStatus.UNAUTHORIZED,
    message: 'Thiếu thông tin định danh người dùng',
  },
  AUTH_PAYLOAD_INVALID: {
    status: HttpStatus.UNAUTHORIZED,
    message: 'Thông tin định danh không hợp lệ',
  },
  ROLE_FORBIDDEN: {
    status: HttpStatus.FORBIDDEN,
    message: 'Bạn không có quyền thực hiện thao tác này',
  },

  EMAIL_TAKEN: {
    status: HttpStatus.CONFLICT,
    message: 'Email đã được đăng ký',
  },
  LOGIN_INVALID: {
    status: HttpStatus.BAD_REQUEST,
    message: 'Email hoặc mật khẩu không hợp lệ',
  },
  OTP_RESEND_TOO_SOON: {
    status: HttpStatus.TOO_MANY_REQUESTS,
    message: 'Vui lòng đợi 1 phút trước khi yêu cầu mã OTP mới',
  },
  OTP_TOO_MANY_ATTEMPTS: {
    status: HttpStatus.TOO_MANY_REQUESTS,
    message: 'Bạn đã nhập sai OTP quá nhiều lần. Vui lòng yêu cầu mã mới',
  },
  OTP_INVALID: {
    status: HttpStatus.BAD_REQUEST,
    message: 'Mã OTP không hợp lệ hoặc đã hết hạn',
  },
  GOOGLE_TOKEN_INVALID: {
    status: HttpStatus.BAD_REQUEST,
    message: 'Google Token không hợp lệ hoặc đã hết hạn',
  },
  GOOGLE_EMAIL_UNVERIFIED: {
    status: HttpStatus.BAD_REQUEST,
    message: 'Tài khoản Google chưa có email đã xác minh',
  },

  TOKEN_MISSING: {
    status: HttpStatus.UNAUTHORIZED,
    message: 'Thiếu access token hoặc sai định dạng Authorization',
  },
  TOKEN_INVALID: {
    status: HttpStatus.UNAUTHORIZED,
    message: 'Token không hợp lệ hoặc đã hết hạn',
  },
  REFRESH_TOKEN_INVALID: {
    status: HttpStatus.UNAUTHORIZED,
    message: 'Refresh token không hợp lệ hoặc đã hết hạn',
  },
  REFRESH_TOKEN_REVOKED: {
    status: HttpStatus.UNAUTHORIZED,
    message: 'Refresh token đã bị thu hồi hoặc thay thế',
  },
  ACCOUNT_DELETED: {
    status: HttpStatus.UNAUTHORIZED,
    message: 'Tài khoản không còn tồn tại',
  },

  ACCOUNT_NOT_FOUND: {
    status: HttpStatus.NOT_FOUND,
    message: 'Không tìm thấy tài khoản người dùng',
  },
  ROLE_INVALID: {
    status: HttpStatus.BAD_REQUEST,
    message: ({ role }: { role: string }) => `Vai trò ${role} không hợp lệ`,
  },
} satisfies Record<string, ErrorDefinition>;

export type ErrorCode = keyof typeof ERRORS;
