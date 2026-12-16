import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EntityManager } from 'typeorm';

import { normalizeRole, Role, ROLES } from '../../common/enums/role.enum';
import { requireUserPayload } from '../../common/utils/authenticated-user.util';
import { InFlightReads } from '../../common/utils/in-flight-reads';
import { OutboxRepository } from '../outbox/outbox.repository';
import { RedisService } from '../redis/redis.service';
import {
  type CredentialChanges,
  type CredentialIdentity,
  CredentialRepository,
  type CredentialRow,
} from './credential.repository';
import { refreshTokenKey } from './refresh-token-key';

/**
 * Quản lý bản ghi tài khoản. Mỗi thay đổi được ghi cùng sự kiện đồng bộ profile
 * (outbox) trong một transaction, và chặn cache danh tính để không phục vụ dữ liệu cũ.
 */
@Injectable()
export class CredentialService {
  private readonly identityReads: InFlightReads<CredentialIdentity | null>;

  constructor(
    private readonly credentials: CredentialRepository,
    private readonly redisService: RedisService,
    private readonly outbox: OutboxRepository,
    configService: ConfigService,
  ) {
    const ttlMs = Number(
      configService.get<string>('AUTH_IDENTITY_CACHE_TTL_MS') ?? 0,
    );
    if (!Number.isInteger(ttlMs) || ttlMs < 0 || ttlMs > 5000) {
      throw new Error(
        'AUTH_IDENTITY_CACHE_TTL_MS must be 0..5000; enable only for a single Auth instance',
      );
    }
    this.identityReads = new InFlightReads(ttlMs);
  }

  findIdentity(userId: string): Promise<CredentialIdentity | null> {
    return this.identityReads.run(userId, () =>
      this.credentials.findIdentity(userId),
    );
  }

  async create(
    email: string,
    passwordHash: string,
    username: string,
    requestId: string,
  ): Promise<CredentialRow> {
    return this.credentials.inTransaction(async (manager) => {
      const cred = await this.credentials.create(
        {
          email,
          passwordHash,
          role: Role.USER,
          syncVersion: 1,
          syncUsername: username,
        },
        manager,
      );
      await this.enqueueProfile(cred, 'CREATE', 1, manager, requestId);
      return cred;
    });
  }

  async updateUserRole(userId: string, newRole: string, requestId: string) {
    const normalizedRole = newRole.trim().toLowerCase() as Role;
    if (!ROLES.includes(normalizedRole)) {
      throw new BadRequestException(`Vai trò ${newRole} không hợp lệ!`);
    }

    await this.changeCredential(
      userId,
      'UPDATE_ROLE',
      { role: normalizedRole },
      requestId,
    );

    return {
      message: 'Cập nhật vai trò người dùng thành công!',
      userId,
      role: normalizedRole,
    };
  }

  async getMyProfile(userPayloadBase64: string) {
    const user = requireUserPayload(userPayloadBase64);
    return this.profileOf(user._id);
  }

  async updateMyEmail(
    userPayloadBase64: string,
    email: string,
    requestId: string,
  ) {
    const user = requireUserPayload(userPayloadBase64);

    if (await this.credentials.isEmailTakenByOther(email, user._id)) {
      throw new BadRequestException(
        'Email này đã được đăng ký bởi người dùng khác!',
      );
    }

    const cred = await this.changeCredential(
      user._id,
      'UPDATE_EMAIL',
      { email },
      requestId,
    );

    return {
      message: 'Cập nhật email thành công!',
      email: cred.email,
    };
  }

  async deleteMyAccount(userPayloadBase64: string, requestId: string) {
    const user = requireUserPayload(userPayloadBase64);

    await this.changeCredential(user._id, 'DELETE', {}, requestId);
    await this.redisService.del(refreshTokenKey(String(user._id)));

    return {
      message: 'Xóa tài khoản thành công!',
    };
  }

  getUserProfileByAdmin(userId: string) {
    return this.profileOf(userId);
  }

  async deleteUserByAdmin(userId: string, requestId: string) {
    await this.changeCredential(userId, 'DELETE', {}, requestId);
    await this.redisService.del(refreshTokenKey(String(userId)));

    return {
      message: 'Admin xóa tài khoản người dùng thành công!',
    };
  }

  private async profileOf(userId: string) {
    const cred = await this.credentials.findIdentity(userId);
    if (!cred) {
      throw new BadRequestException('Không tìm thấy tài khoản người dùng!');
    }
    return {
      _id: cred._id,
      email: cred.email,
      role: normalizeRole(cred.role),
    };
  }

  private async changeCredential(
    userId: string,
    action: 'UPDATE_EMAIL' | 'UPDATE_ROLE' | 'DELETE',
    changes: CredentialChanges,
    requestId: string,
  ): Promise<CredentialRow> {
    this.identityReads.invalidate(userId);
    try {
      return await this.credentials.inTransaction(async (manager) => {
        const cred =
          action === 'DELETE'
            ? await this.credentials.delete(userId, manager)
            : await this.credentials.update(userId, changes, manager);
        if (!cred)
          throw new BadRequestException('Không tìm thấy tài khoản người dùng!');
        const version =
          action === 'DELETE' ? (cred.syncVersion ?? 0) + 1 : cred.syncVersion;
        await this.enqueueProfile(cred, action, version, manager, requestId);
        return cred;
      });
    } finally {
      // Chặn mọi lượt đọc/điền cache cũ đang chạy đua với transaction, kể cả khi lỗi.
      this.identityReads.invalidate(userId);
    }
  }

  private async enqueueProfile(
    cred: CredentialRow,
    action: string,
    version: number,
    manager: EntityManager,
    requestId: string,
  ): Promise<void> {
    await this.outbox.enqueue(
      {
        action,
        userId: String(cred._id),
        version,
        ...(action === 'DELETE'
          ? {}
          : {
              email: cred.email,
              role: normalizeRole(cred.role),
              username: cred.syncUsername || cred.email.split('@')[0],
            }),
      },
      manager,
      requestId,
    );
  }
}
