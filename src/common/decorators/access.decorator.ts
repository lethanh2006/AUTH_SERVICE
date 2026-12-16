import { SetMetadata } from '@nestjs/common';

export const AUTHENTICATED_KEY = 'authenticated';
export const ROLES_KEY = 'roles';

/** Route cần người dùng đã đăng nhập (danh tính do Gateway ký). */
export const Authenticated = () => SetMetadata(AUTHENTICATED_KEY, true);

/** Route chỉ dành cho các role này; so sánh không phân biệt hoa thường. */
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);
