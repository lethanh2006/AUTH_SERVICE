import { randomBytes } from 'node:crypto';

const OBJECT_ID = /^[0-9a-f]{24}$/i;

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

/** Bỏ các cột NULL để trường chưa có giá trị vắng mặt khỏi object trả về. */
export function compact<T>(row: Record<string, unknown>): T {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== null),
  ) as T;
}
