import { randomBytes } from 'node:crypto';

const OBJECT_ID = /^[0-9a-f]{24}$/i;

/** Mọi trường của `T` phải có mặt; trường tùy chọn nhận null nghĩa là "chưa có giá trị". */
type Complete<T> = {
  [K in keyof T]-?: Record<never, never> extends Pick<T, K>
    ? Exclude<T[K], undefined> | null
    : T[K];
};

/** Id mới dạng ObjectId (4 byte thời gian + 8 byte ngẫu nhiên) để id vẫn tăng theo thời gian. */
export function newObjectId(): string {
  const seconds = Buffer.alloc(4);
  seconds.writeUInt32BE(Math.floor(Date.now() / 1000));
  return Buffer.concat([seconds, randomBytes(8)]).toString('hex');
}

/** Id hợp lệ viết thường, hoặc null; id sai định dạng đơn giản là không khớp dòng nào. */
export function asObjectId(value: unknown): string | null {
  return typeof value === 'string' && OBJECT_ID.test(value)
    ? value.toLowerCase()
    : null;
}

/** Bỏ các trường null để JSON trả về giống tài liệu MongoDB cũ (trường chưa đặt thì vắng mặt). */
export function compact<T extends object>(row: Complete<T>): T {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== null),
  ) as T;
}
