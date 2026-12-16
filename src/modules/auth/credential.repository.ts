import { Injectable } from '@nestjs/common';

import { Database, type Queryable } from '../../database/database.service';
import { asObjectId, compact, newObjectId } from '../../database/sql';

const COLUMNS = `id AS "_id", email, password_hash AS "passwordHash",
  sync_version AS "syncVersion", sync_username AS "syncUsername", role,
  created_at AS "createdAt", updated_at AS "updatedAt"`;

export interface CredentialRow {
  _id: string;
  email: string;
  passwordHash: string;
  syncVersion: number;
  syncUsername?: string;
  role: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Đủ để Gateway tin một token: id, email và vai trò hiện tại. */
export type CredentialIdentity = Pick<CredentialRow, '_id' | 'email' | 'role'>;

export interface NewCredential {
  email: string;
  passwordHash: string;
  role: string;
  syncVersion: number;
  syncUsername: string;
}

export interface CredentialChanges {
  email?: string;
  role?: string;
}

function first(rows: Record<string, unknown>[]): CredentialRow | null {
  return rows[0] ? compact<CredentialRow>(rows[0]) : null;
}

/** Toàn bộ truy vấn bảng `credentials`. */
@Injectable()
export class CredentialRepository {
  constructor(private readonly database: Database) {}

  async findByEmail(email: string): Promise<CredentialRow | null> {
    return first(
      (
        await this.database.query(
          `SELECT ${COLUMNS} FROM credentials WHERE email = $1`,
          [email.trim()],
        )
      ).rows,
    );
  }

  async findById(id: string): Promise<CredentialRow | null> {
    const key = asObjectId(id);
    if (!key) return null;
    return first(
      (
        await this.database.query(
          `SELECT ${COLUMNS} FROM credentials WHERE id = $1`,
          [key],
        )
      ).rows,
    );
  }

  /** Đường nóng của introspect: chỉ lấy ba cột. */
  async findIdentity(id: string): Promise<CredentialIdentity | null> {
    const key = asObjectId(id);
    if (!key) return null;
    const { rows } = await this.database.query(
      `SELECT id AS "_id", email, role FROM credentials WHERE id = $1`,
      [key],
    );
    return rows[0] ? (rows[0] as CredentialIdentity) : null;
  }

  /** true nếu email đã thuộc về tài khoản khác `userId`. */
  async isEmailTakenByOther(email: string, userId: string): Promise<boolean> {
    const { rowCount } = await this.database.query(
      `SELECT 1 FROM credentials WHERE email = $1 AND id <> $2`,
      [email.trim(), asObjectId(userId)],
    );
    return (rowCount ?? 0) > 0;
  }

  /** Credential và sự kiện outbox phải cùng một transaction. */
  inTransaction<T>(work: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.database.transaction(work);
  }

  async create(data: NewCredential, tx: Queryable): Promise<CredentialRow> {
    const { rows } = await tx.query(
      `INSERT INTO credentials (id, email, password_hash, role, sync_version, sync_username)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
      [
        newObjectId(),
        data.email.trim(),
        data.passwordHash,
        data.role,
        data.syncVersion,
        data.syncUsername,
      ],
    );
    return compact<CredentialRow>(rows[0]);
  }

  /** Áp thay đổi, tăng syncVersion và trả bản mới; null nếu không có tài khoản. */
  async update(
    id: string,
    changes: CredentialChanges,
    tx: Queryable,
  ): Promise<CredentialRow | null> {
    const key = asObjectId(id);
    if (!key) return null;
    return first(
      (
        await tx.query(
          `UPDATE credentials
              SET email = COALESCE($2, email), role = COALESCE($3, role),
                  sync_version = sync_version + 1, updated_at = now()
            WHERE id = $1
          RETURNING ${COLUMNS}`,
          [key, changes.email?.trim() ?? null, changes.role ?? null],
        )
      ).rows,
    );
  }

  /** Trả tài khoản vừa xóa; null nếu không có. */
  async delete(id: string, tx: Queryable): Promise<CredentialRow | null> {
    const key = asObjectId(id);
    if (!key) return null;
    return first(
      (
        await tx.query(
          `DELETE FROM credentials WHERE id = $1 RETURNING ${COLUMNS}`,
          [key],
        )
      ).rows,
    );
  }
}
