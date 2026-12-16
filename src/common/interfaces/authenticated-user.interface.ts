/** Người dùng đã được Gateway xác thực, chuyển tiếp qua header `x-user-payload`. */
export interface AuthenticatedUser {
  _id: string;
  email?: string;
  username?: string;
  role?: string;
}
