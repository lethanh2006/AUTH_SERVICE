import { randomInt, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import axios from 'axios';
import * as bcrypt from 'bcryptjs';
import { OAuth2Client } from 'google-auth-library';

import { normalizeRole } from '../../common/enums/role.enum';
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

interface UserServiceResponse {
  user?: {
    username?: string;
  };
}

const GOOGLE_VERIFY_TIMEOUT_MS = 4_000;
const USER_PROFILE_TIMEOUT_MS = 1_500;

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

  private get userServiceUrl(): string {
    return (
      this.configService.get<string>('USER_SERVICE') ||
      this.configService.get<string>('USER_SERVICE_URL') ||
      'http://localhost:5000'
    );
  }

  async register(registerDto: RegisterDto, requestId: string) {
    const { email, password, username } = registerDto;
    const existingCred = await this.credentialRepository.findByEmail(email);
    if (existingCred) {
      throw new BadRequestException('Email đã được đăng ký trước đó!');
    }
    const passwordHash = await bcrypt.hash(password, 10);
    const newCred = await this.credentialService.create(
      email,
      passwordHash,
      username,
      requestId,
    );
    return {
      message: 'Đăng ký tài khoản thành công. Hãy đăng nhập để nhận mã OTP.',
      userId: newCred._id,
    };
  }

  /** Bước 1: kiểm tra mật khẩu rồi gửi OTP qua RabbitMQ. OTP sống 5 phút; mỗi email chỉ xin lại sau 60 giây. */
  async login(loginDto: LoginDto, requestId: string) {
    const { email, password } = loginDto;
    const cred = await this.credentialRepository.findByEmail(email);
    if (!cred) {
      throw new BadRequestException('Email hoặc mật khẩu không hợp lệ!');
    }
    const isMatch = await bcrypt.compare(password, cred.passwordHash);
    if (!isMatch) {
      throw new BadRequestException('Email hoặc mật khẩu không hợp lệ!');
    }
    const rateLimitKey = `otp:ratelimit:${email}`;
    const isRateLimited = await this.redisService.get(rateLimitKey);
    if (isRateLimited) {
      throw new HttpException(
        'Vui lòng đợi 1 phút trước khi yêu cầu mã OTP mới.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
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
  async verifyOtp(verifyOtpDto: VerifyOtpDto, requestId: string) {
    const { email, otp: enteredOtp } = verifyOtpDto;
    const otpKey = `login_otp:${email}`;
    const attemptKey = `otp_attempts:${email}`;
    const currentAttempts = Number(
      (await this.redisService.get(attemptKey)) ?? 0,
    );
    if (currentAttempts >= 5) {
      throw new HttpException(
        'Bạn đã nhập sai OTP quá nhiều lần. Vui lòng yêu cầu mã mới.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const storedOtp = await this.redisService.get(otpKey);
    if (!storedOtp || storedOtp !== enteredOtp) {
      const attempts = await this.redisService.incrementWithExpiry(
        attemptKey,
        5 * 60,
      );
      if (attempts >= 5) {
        await this.redisService.del(otpKey);
        throw new HttpException(
          'Bạn đã nhập sai OTP quá nhiều lần. Vui lòng yêu cầu mã mới.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      throw new BadRequestException('Mã OTP không hợp lệ hoặc đã hết hạn!');
    }
    await this.redisService.del(otpKey);
    await this.redisService.del(attemptKey);
    const cred = await this.credentialRepository.findByEmail(email);
    if (!cred) {
      throw new BadRequestException('Không tìm thấy tài khoản người dùng!');
    }
    const username = await this.loadUsername(cred._id, requestId, '');
    const session = await this.issueSessionTokens(cred, username);
    return {
      message: 'Xác thực thành công!',
      ...session,
    };
  }

  /** Gateway gọi để kiểm tra access token; luôn trả `valid` thay vì ném lỗi. */
  async validateToken(token: string) {
    try {
      const decoded = this.jwtService.verify<Record<string, unknown>>(token);
      if (decoded.tokenType === 'refresh') {
        return {
          valid: false,
          message: 'Refresh token không thể dùng để truy cập API',
        };
      }
      const userPayload = parseAuthenticatedUser(decoded.user);
      if (!userPayload) {
        return { valid: false, message: 'Token payload không hợp lệ' };
      }

      const credential = await this.credentialService.findIdentity(
        userPayload._id,
      );
      if (!credential) {
        return { valid: false, message: 'Tài khoản không còn tồn tại' };
      }

      return {
        valid: true,
        user: {
          _id: String(credential._id),
          email: credential.email,
          username: userPayload.username || '',
          role: normalizeRole(credential.role),
        },
      };
    } catch (err: unknown) {
      return {
        valid: false,
        message: toError(err).message,
      };
    }
  }

  async refreshToken(refreshToken: string, requestId: string) {
    try {
      const decoded =
        this.jwtService.verify<Record<string, unknown>>(refreshToken);
      const { tokenType, sub, jti } = decoded;
      if (
        tokenType !== 'refresh' ||
        typeof sub !== 'string' ||
        typeof jti !== 'string'
      ) {
        throw new UnauthorizedException('Refresh token không hợp lệ');
      }

      const cred = await this.credentialRepository.findById(sub);
      if (!cred) {
        await this.redisService.del(refreshTokenKey(sub));
        throw new UnauthorizedException('Tài khoản không còn tồn tại');
      }

      const username = await this.loadUsername(cred._id, requestId, '');

      const session = await this.issueSessionTokens(cred, username, jti);
      return {
        message: 'Làm mới token thành công!',
        ...session,
      };
    } catch (err: unknown) {
      if (err instanceof UnauthorizedException) throw err;
      throw new UnauthorizedException(
        'Refresh token không hợp lệ hoặc đã hết hạn',
      );
    }
  }

  async loginWithGoogle(token: string, requestId: string) {
    try {
      const clientId = this.configService
        .get<string>('GOOGLE_WEB_CLIENT_ID')
        ?.trim();
      if (!clientId) {
        throw new Error('Thiếu GOOGLE_WEB_CLIENT_ID trong cấu hình Auth');
      }

      const ticket = await this.googleClient.verifyIdToken({
        idToken: token,
        audience: clientId,
      });
      const payload = ticket.getPayload();
      const email = payload?.email?.trim().toLowerCase();
      const name =
        payload?.name?.trim() ||
        payload?.given_name?.trim() ||
        email?.split('@')[0] ||
        '';

      if (!email || payload?.email_verified !== true) {
        throw new BadRequestException(
          'Google Token không có email đã được xác minh',
        );
      }

      let cred: CredentialRow | null =
        await this.credentialRepository.findByEmail(email);
      if (!cred) {
        const passwordHash = await bcrypt.hash(randomUUID(), 10);
        cred = await this.credentialService.create(
          email,
          passwordHash,
          name,
          requestId,
        );
      }

      const username = await this.loadUsername(cred._id, requestId, name);

      const session = await this.issueSessionTokens(cred, username);
      return {
        message: 'Đăng nhập bằng Google thành công!',
        ...session,
      };
    } catch (error: unknown) {
      const errorMessage = toError(error).message;
      throw new BadRequestException(
        `Đăng nhập Google thất bại: ${errorMessage}`,
      );
    }
  }

  private async loadUsername(
    userId: unknown,
    requestId: string,
    fallback: string,
  ): Promise<string> {
    try {
      const response = await axios.get<UserServiceResponse>(
        `${this.userServiceUrl}/api/user/internal/${String(userId)}`,
        {
          headers: { 'x-request-id': requestId },
          timeout: USER_PROFILE_TIMEOUT_MS,
        },
      );
      return response.data.user?.username?.trim() || fallback;
    } catch (error: unknown) {
      this.logger.warn(
        `Không lấy được username từ User Service, dùng dữ liệu dự phòng: ${toError(error).message}`,
      );
      return fallback;
    }
  }

  private async issueSessionTokens(
    cred: CredentialRow,
    username: string,
    currentRefreshTokenId?: string,
  ) {
    const user = {
      _id: cred._id,
      email: cred.email,
      username,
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
      if (!rotated) {
        throw new UnauthorizedException(
          'Refresh token đã bị thu hồi hoặc thay thế',
        );
      }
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
