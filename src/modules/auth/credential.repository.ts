import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, Not } from 'typeorm';

import { CredentialEntity } from '../../database/entities/credential.entity';
import { asObjectId, compact, newObjectId } from '../../database/mongo-shape';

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

function toRow(credential: CredentialEntity): CredentialRow {
  return compact<CredentialRow>({
    _id: credential.id,
    email: credential.email,
    passwordHash: credential.passwordHash,
    syncVersion: credential.syncVersion,
    syncUsername: credential.syncUsername,
    role: credential.role,
    createdAt: credential.createdAt,
    updatedAt: credential.updatedAt,
  });
}

/** Toàn bộ truy vấn bảng `credentials`. */
@Injectable()
export class CredentialRepository {
  constructor(private readonly dataSource: DataSource) {}

  async findByEmail(email: string): Promise<CredentialRow | null> {
    const credential = await this.dataSource
      .getRepository(CredentialEntity)
      .findOneBy({ email: email.trim() });
    return credential ? toRow(credential) : null;
  }

  async findById(id: string): Promise<CredentialRow | null> {
    const key = asObjectId(id);
    if (!key) return null;
    const credential = await this.dataSource
      .getRepository(CredentialEntity)
      .findOneBy({ id: key });
    return credential ? toRow(credential) : null;
  }

  /** Đường nóng của introspect: chỉ lấy ba cột. */
  async findIdentity(id: string): Promise<CredentialIdentity | null> {
    const key = asObjectId(id);
    if (!key) return null;
    const credential = await this.dataSource
      .getRepository(CredentialEntity)
      .findOne({
        select: { id: true, email: true, role: true },
        where: { id: key },
      });
    return credential
      ? { _id: credential.id, email: credential.email, role: credential.role }
      : null;
  }

  /** true nếu email đã thuộc về tài khoản khác `userId`. */
  async isEmailTakenByOther(email: string, userId: string): Promise<boolean> {
    const key = asObjectId(userId);
    return this.dataSource.getRepository(CredentialEntity).exists({
      where: key
        ? { email: email.trim(), id: Not(key) }
        : { email: email.trim() },
    });
  }

  /** Credential và sự kiện outbox phải cùng một transaction. */
  inTransaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  async create(
    data: NewCredential,
    manager: EntityManager,
  ): Promise<CredentialRow> {
    const credentials = manager.getRepository(CredentialEntity);
    const credential = credentials.create({
      id: newObjectId(),
      email: data.email.trim(),
      passwordHash: data.passwordHash,
      role: data.role,
      syncVersion: data.syncVersion,
      syncUsername: data.syncUsername,
    });
    await credentials.insert(credential);
    return toRow(credential);
  }

  /** Áp thay đổi, tăng syncVersion và trả bản mới; null nếu không có tài khoản. */
  async update(
    id: string,
    changes: CredentialChanges,
    manager: EntityManager,
  ): Promise<CredentialRow | null> {
    const key = asObjectId(id);
    if (!key) return null;
    const credentials = manager.getRepository(CredentialEntity);
    const result = await credentials.update(
      { id: key },
      {
        ...(changes.email === undefined ? {} : { email: changes.email.trim() }),
        ...(changes.role === undefined ? {} : { role: changes.role }),
        // Tăng ngay trong UPDATE: hai thay đổi đồng thời không cùng đọc một version cũ.
        syncVersion: () => 'sync_version + 1',
      },
    );
    if (!result.affected) return null;
    const credential = await credentials.findOneBy({ id: key });
    return credential ? toRow(credential) : null;
  }

  /** Trả tài khoản vừa xóa; null nếu không có. */
  async delete(
    id: string,
    manager: EntityManager,
  ): Promise<CredentialRow | null> {
    const key = asObjectId(id);
    if (!key) return null;
    const credentials = manager.getRepository(CredentialEntity);
    const credential = await credentials.findOne({
      where: { id: key },
      lock: { mode: 'pessimistic_write' },
    });
    if (!credential) return null;
    await credentials.delete({ id: key });
    return toRow(credential);
  }
}
