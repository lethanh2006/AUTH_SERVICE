import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { normalizeRole, Role, ROLES } from '../../common/enums/role.enum';
import { requireUserPayload } from '../../common/utils/authenticated-user.util';
import { InFlightReads } from '../../common/utils/in-flight-reads';
import { RedisService } from '../redis/redis.service';
import {
  type CredentialIdentity,
  CredentialRepository,
  type CredentialRow,
} from './credential.repository';
import { refreshTokenKey } from './refresh-token-key';

/**
 * Quản lý bản ghi tài khoản: email, mật khẩu và vai trò (username thuộc User Service). Mỗi
 * thay đổi chặn cache danh tính để introspect không phục vụ dữ liệu cũ.
 */
@Injectable()
export class CredentialService {
  private readonly identityReads: InFlightReads<CredentialIdentity | null>;

  constructor(
    private readonly credentials: CredentialRepository,
    private readonly redisService: RedisService,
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

  create(email: string, passwordHash: string): Promise<CredentialRow> {
    return this.credentials.create({ email, passwordHash, role: Role.USER });
  }

  async updateUserRole(userId: string, newRole: string) {
    const normalizedRole = newRole.trim().toLowerCase() as Role;
    if (!ROLES.includes(normalizedRole)) {
      throw new BadRequestException(`Vai trò ${newRole} không hợp lệ!`);
    }

    await this.changeCredential(userId, () =>
      this.credentials.update(userId, { role: normalizedRole }),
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

  async updateMyEmail(userPayloadBase64: string, email: string) {
    const user = requireUserPayload(userPayloadBase64);

    if (await this.credentials.isEmailTakenByOther(email, user._id)) {
      throw new BadRequestException(
        'Email này đã được đăng ký bởi người dùng khác!',
      );
    }

    const cred = await this.changeCredential(user._id, () =>
      this.credentials.update(user._id, { email }),
    );

    return {
      message: 'Cập nhật email thành công!',
      email: cred.email,
    };
  }

  async deleteMyAccount(userPayloadBase64: string) {
    const user = requireUserPayload(userPayloadBase64);

    await this.changeCredential(user._id, () =>
      this.credentials.delete(user._id),
    );
    await this.redisService.del(refreshTokenKey(String(user._id)));

    return {
      message: 'Xóa tài khoản thành công!',
    };
  }

  getUserProfileByAdmin(userId: string) {
    return this.profileOf(userId);
  }

  async listUsersByAdmin() {
    const identities = await this.credentials.listIdentities();
    return {
      users: identities.map(({ _id, email, role }) => ({
        _id,
        email,
        role: normalizeRole(role),
      })),
    };
  }

  async deleteUserByAdmin(userId: string) {
    await this.changeCredential(userId, () => this.credentials.delete(userId));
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

  private async changeCredential<T>(
    userId: string,
    write: () => Promise<T | null | false>,
  ): Promise<T> {
    this.identityReads.invalidate(userId);
    try {
      const result = await write();
      if (!result)
        throw new BadRequestException('Không tìm thấy tài khoản người dùng!');
      return result;
    } finally {
      // Chặn mọi lượt đọc/điền cache cũ đang chạy đua với lượt ghi, kể cả khi lỗi.
      this.identityReads.invalidate(userId);
    }
  }
}
