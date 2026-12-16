export enum Role {
  ADMIN = 'admin',
  USER = 'user',
}

export const ROLES = Object.values(Role);

/** Role cũ không còn trong hợp đồng mới được hạ về user khi đọc dữ liệu. */
export function normalizeRole(role: unknown): Role {
  const normalized = typeof role === 'string' ? role.trim().toLowerCase() : '';
  return normalized === 'admin' ? Role.ADMIN : Role.USER;
}
