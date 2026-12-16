/** Key Redis giữ id của refresh token duy nhất mà người dùng đang được dùng. */
export function refreshTokenKey(userId: string): string {
  return `refresh_token:${userId}`;
}
