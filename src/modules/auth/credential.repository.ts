import { Injectable } from '@nestjs/common';
import { DataSource, Not } from 'typeorm';

import { CredentialEntity } from '../../database/entities/credential.entity';
import { asObjectId, compact, newObjectId } from '../../database/mongo-shape';

export interface CredentialRow {
  _id: string;
  email: string;
  passwordHash: string;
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

  /** Danh bạ cho admin; cả công ty là một danh sách nên chưa phân trang, như danh bạ của User. */
  async listIdentities(): Promise<CredentialIdentity[]> {
    const credentials = await this.dataSource
      .getRepository(CredentialEntity)
      .find({
        select: { id: true, email: true, role: true },
        order: { email: 'ASC' },
      });
    return credentials.map((credential) => ({
      _id: credential.id,
      email: credential.email,
      role: credential.role,
    }));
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

  async create(data: NewCredential): Promise<CredentialRow> {
    const credentials = this.dataSource.getRepository(CredentialEntity);
    const credential = credentials.create({
      id: newObjectId(),
      email: data.email.trim(),
      passwordHash: data.passwordHash,
      role: data.role,
    });
    await credentials.insert(credential);
    return toRow(credential);
  }

  /** Áp thay đổi và trả bản mới; null nếu không có tài khoản. */
  async update(
    id: string,
    changes: CredentialChanges,
  ): Promise<CredentialRow | null> {
    const key = asObjectId(id);
    if (!key) return null;
    const credentials = this.dataSource.getRepository(CredentialEntity);
    const result = await credentials.update(
      { id: key },
      {
        ...(changes.email === undefined ? {} : { email: changes.email.trim() }),
        ...(changes.role === undefined ? {} : { role: changes.role }),
      },
    );
    if (!result.affected) return null;
    const credential = await credentials.findOneBy({ id: key });
    return credential ? toRow(credential) : null;
  }

  /** false nếu không có tài khoản để xóa. */
  async delete(id: string): Promise<boolean> {
    const key = asObjectId(id);
    if (!key) return false;
    const result = await this.dataSource
      .getRepository(CredentialEntity)
      .delete({ id: key });
    return Boolean(result.affected);
  }
}
