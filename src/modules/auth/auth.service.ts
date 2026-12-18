import { randomInt, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { OAuth2Client } from 'google-auth-library';

import { normalizeRole } from '../../common/enums/role.enum';
import { AppException } from '../../common/errors/app.exception';
import { parseAuthenticatedUser } from '../../common/utils/authenticated-user.util';
import { toError } from '../../common/utils/error.util';
import { RabbitMQService } from '../rabbitmq/rabbitmq.service';
import { RedisService } from '../redis/redis.service';
import {
  CredentialRepository,
  type CredentialRow,
} from './credential.repository';
import { CredentialService } from './credential.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { refreshTokenKey } from './refresh-token-key';

const GOOGLE_VERIFY_TIMEOUT_MS = 4_000;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly googleClient = new OAuth2Client({
    transporterOptions: {
      timeout: GOOGLE_VERIFY_TIMEOUT_MS,
      retry: false,
    },
  });
  private readonly refreshTokenTtlSeconds = 30 * 24 * 60 * 60;
  constructor(
    private credentialRepository: CredentialRepository,
    private jwtService: JwtService,
    private redisService: RedisService,
    private rabbitMQService: RabbitMQService,
    private configService: ConfigService,
    private readonly credentialService: CredentialService,
  ) {}

  /** Chỉ tạo tài khoản; Gateway tạo hồ sơ (username) bên User sau khi bước này thành công. */
  async register(registerDto: RegisterDto) {
    const { email, password } = registerDto;
    const existingCred = await this.credentialRepository.findByEmail(email);
    if (existingCred) {
      throw new AppException('EMAIL_TAKEN');
    }
    const passwordHash = await bcrypt.hash(password, 10);
    const newCred = await this.credentialService.create(email, passwordHash);
    return {
      message: 'Đăng ký tài khoản thành công. Hãy đăng nhập để nhận mã OTP.',
      userId: newCred._id,
    };
  }

  /** Bước 1: kiểm tra mật khẩu rồi gửi OTP qua RabbitMQ. OTP sống 5 phút; mỗi email chỉ xin lại sau 60 giây. */
  async login(loginDto: LoginDto, requestId: string) {
    const { email, password } = loginDto;
    const cred = await this.credentialRepository.findByEmail(email);
    if (!cred || !(await bcrypt.compare(password, cred.passwordHash))) {
      throw new AppException('LOGIN_INVALID');
    }
    const rateLimitKey = `otp:ratelimit:${email}`;
    const isRateLimited = await this.redisService.get(rateLimitKey);
    if (isRateLimited) throw new AppException('OTP_RESEND_TOO_SOON');
    const otp = randomInt(100000, 1000000).toString();
    await this.redisService.set(`login_otp:${email}`, otp, 5 * 60);
    await this.redisService.del(`otp_attempts:${email}`);
    await this.redisService.set(rateLimitKey, '1', 60);
    const mailMessage = {
      to: email,
      subject: 'Mã xác thực đăng nhập CHATAPP (OTP)',
      body: `Mã OTP xác thực đăng nhập của bạn là: ${otp}. Mã này có giá trị trong 5 phút.`,
    };
    await this.rabbitMQService.publish('send-otp', mailMessage, requestId);
    return {
      message:
        'Mã OTP đã được gửi về email của bạn. Vui lòng kiểm tra và xác nhận.',
      email,
    };
  }

  /** Bước 2: kiểm tra OTP (sai 5 lần thì phải xin mã mới) rồi cấp access và refresh token. */
  async verifyOtp(verifyOtpDto: VerifyOtpDto) {
    const { email, otp: enteredOtp } = verifyOtpDto;
    const otpKey = `login_otp:${email}`;
    const attemptKey = `otp_attempts:${email}`;
    const currentAttempts = Number(
      (await this.redisService.get(attemptKey)) ?? 0,
    );
    if (currentAttempts >= 5) throw new AppException('OTP_TOO_MANY_ATTEMPTS');
    const storedOtp = await this.redisService.get(otpKey);
    if (!storedOtp || storedOtp !== enteredOtp) {
      const attempts = await this.redisService.incrementWithExpiry(
        attemptKey,
        5 * 60,
      );
      if (attempts >= 5) {
        await this.redisService.del(otpKey);
        throw new AppException('OTP_TOO_MANY_ATTEMPTS');
      }
      throw new AppException('OTP_INVALID');
    }
    await this.redisService.del(otpKey);
    await this.redisService.del(attemptKey);
    const cred = await this.credentialRepository.findByEmail(email);
    if (!cred) throw new AppException('ACCOUNT_NOT_FOUND');
    const session = await this.issueSessionTokens(cred);
    return {
      message: 'Xác thực thành công!',
      ...session,
    };
  }

  /**
   * Gateway gọi để kiểm tra access token. Token sai trả `valid: false` kèm mã lỗi; lỗi Postgres
   * thì ném tiếp để thành 5xx, không biến thành "token không hợp lệ" làm người dùng bị đăng xuất.
   */
  async validateToken(token: string) {
    const decoded = this.verifyJwt(token);
    const userPayload =
      decoded && decoded.tokenType !== 'refresh'
        ? parseAuthenticatedUser(decoded.user)
        : null;
    if (!userPayload) return { valid: false, code: 'TOKEN_INVALID' } as const;

    const credential = await this.credentialService.findIdentity(
      userPayload._id,
    );
    if (!credential) return { valid: false, code: 'ACCOUNT_DELETED' } as const;

    return {
      valid: true,
      user: {
        _id: String(credential._id),
        email: credential.email,
        role: normalizeRole(credential.role),
      },
    } as const;
  }

  async refreshToken(refreshToken: string) {
    const decoded = this.verifyJwt(refreshToken);
    const sub = decoded?.sub;
    const jti = decoded?.jti;
    if (
      decoded?.tokenType !== 'refresh' ||
      typeof sub !== 'string' ||
      typeof jti !== 'string'
    ) {
      throw new AppException('REFRESH_TOKEN_INVALID');
    }

    const cred = await this.credentialRepository.findById(sub);
    if (!cred) {
      await this.redisService.del(refreshTokenKey(sub));
      throw new AppException('ACCOUNT_DELETED');
    }

    const session = await this.issueSessionTokens(cred, jti);
    return {
      message: 'Làm mới token thành công!',
      ...session,
    };
  }

  async loginWithGoogle(token: string) {
    const clientId = this.configService
      .get<string>('GOOGLE_WEB_CLIENT_ID')
      ?.trim();
    if (!clientId) {
      throw new Error('Thiếu GOOGLE_WEB_CLIENT_ID trong cấu hình Auth');
    }

    const payload = await this.verifyGoogleIdToken(token, clientId);
    const email = payload?.email?.trim().toLowerCase();
    if (!email || payload?.email_verified !== true) {
      throw new AppException('GOOGLE_EMAIL_UNVERIFIED');
    }
    const name =
      payload?.name?.trim() ||
      payload?.given_name?.trim() ||
      email.split('@')[0];

    let cred: CredentialRow | null =
      await this.credentialRepository.findByEmail(email);
    if (!cred) {
      const passwordHash = await bcrypt.hash(randomUUID(), 10);
      cred = await this.credentialService.create(email, passwordHash);
    }

    const session = await this.issueSessionTokens(cred);
    // Gateway dùng tên Google để đặt tên khi tạo hồ sơ lần đầu; token không mang username.
    return {
      message: 'Đăng nhập bằng Google thành công!',
      ...session,
      googleName: name,
    };
  }

  /** `verify` chỉ ném khi chữ ký sai, token hết hạn hoặc chưa tới hạn: đều là token không hợp lệ. */
  private verifyJwt(token: string): Record<string, unknown> | null {
    try {
      return this.jwtService.verify<Record<string, unknown>>(token);
    } catch {
      return null;
    }
  }

  /** Google từ chối token thì là lỗi phía client; lý do chỉ ghi log, không trả ra ngoài. */
  private async verifyGoogleIdToken(token: string, audience: string) {
    try {
      const ticket = await this.googleClient.verifyIdToken({
        idToken: token,
        audience,
      });
      return ticket.getPayload();
    } catch (error: unknown) {
      this.logger.warn(`Google từ chối ID token: ${toError(error).message}`);
      throw new AppException('GOOGLE_TOKEN_INVALID');
    }
  }

  /** Token chỉ mang `_id`, `email`, `role`; tên người dùng thuộc User. */
  private async issueSessionTokens(
    cred: CredentialRow,
    currentRefreshTokenId?: string,
  ) {
    const user = {
      _id: cred._id,
      email: cred.email,
      role: normalizeRole(cred.role),
    };
    const token = this.jwtService.sign({ user, tokenType: 'access' });
    const refreshTokenId = randomUUID();
    const refreshToken = this.jwtService.sign(
      {
        sub: String(cred._id),
        jti: refreshTokenId,
        tokenType: 'refresh',
      },
      { expiresIn: this.refreshTokenTtlSeconds },
    );
    const refreshKey = refreshTokenKey(String(cred._id));
    if (currentRefreshTokenId) {
      const rotated = await this.redisService.rotate(
        refreshKey,
        currentRefreshTokenId,
        refreshTokenId,
        this.refreshTokenTtlSeconds,
      );
      if (!rotated) throw new AppException('REFRESH_TOKEN_REVOKED');
    } else {
      await this.redisService.set(
        refreshKey,
        refreshTokenId,
        this.refreshTokenTtlSeconds,
      );
    }

    return { token, refreshToken, user };
  }
}
