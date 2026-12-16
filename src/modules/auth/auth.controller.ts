import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';

import { Authenticated, Roles } from '../../common/decorators/access.decorator';
import { Role } from '../../common/enums/role.enum';
import { RolesGuard } from '../../common/guards/roles.guard';
import { AuthService } from './auth.service';
import { CredentialService } from './credential.service';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterDto } from './dto/register.dto';
import { UpdateUserRoleDto } from './dto/update-user-role.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';

/**
 * Tài khoản và phiên đăng nhập: đăng ký, đăng nhập hai bước (mật khẩu rồi OTP) hoặc Google, làm
 * mới token, và quản lý tài khoản của chính mình hoặc của người khác (ADMIN). `introspect` chỉ
 * dành cho Gateway kiểm tra JWT.
 */
@Controller('api/auth')
@UseGuards(RolesGuard)
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly credentialService: CredentialService,
  ) {}

  @Post('register')
  register(
    @Body() registerDto: RegisterDto,
    @Headers('x-request-id') requestId: string,
  ) {
    return this.authService.register(registerDto, requestId);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(
    @Body() loginDto: LoginDto,
    @Headers('x-request-id') requestId: string,
  ) {
    return this.authService.login(loginDto, requestId);
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  verifyOtp(
    @Body() verifyOtpDto: VerifyOtpDto,
    @Headers('x-request-id') requestId: string,
  ) {
    return this.authService.verifyOtp(verifyOtpDto, requestId);
  }

  @Post('introspect')
  @HttpCode(HttpStatus.OK)
  async introspect(@Headers('authorization') authHeader: string) {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException(
        'Không có Token hoặc định dạng Authorization sai',
      );
    }
    const token = authHeader.split(' ')[1];
    const result = await this.authService.validateToken(token);

    if (!result.valid) {
      throw new UnauthorizedException(
        result.message || 'Token không hợp lệ hoặc đã hết hạn',
      );
    }

    return result;
  }

  @Patch('users/:id/role')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.ADMIN)
  updateUserRole(
    @Param('id') id: string,
    @Body() body: UpdateUserRoleDto,
    @Headers('x-request-id') requestId: string,
  ) {
    return this.credentialService.updateUserRole(id, body.role, requestId);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  refresh(
    @Body() body: RefreshTokenDto,
    @Headers('x-request-id') requestId: string,
  ) {
    return this.authService.refreshToken(body.refreshToken, requestId);
  }

  @Post('login-google')
  @HttpCode(HttpStatus.OK)
  loginGoogle(
    @Body() body: { token: string },
    @Headers('x-request-id') requestId: string,
  ) {
    return this.authService.loginWithGoogle(body.token, requestId);
  }

  @Get('me')
  @Authenticated()
  getMyProfile(@Headers('x-user-payload') userPayload: string) {
    return this.credentialService.getMyProfile(userPayload);
  }

  @Patch('me/email')
  @Authenticated()
  updateMyEmail(
    @Headers('x-user-payload') userPayload: string,
    @Body() body: { email: string },
    @Headers('x-request-id') requestId: string,
  ) {
    return this.credentialService.updateMyEmail(
      userPayload,
      body.email,
      requestId,
    );
  }

  @Delete('me')
  @Authenticated()
  deleteMyAccount(
    @Headers('x-user-payload') userPayload: string,
    @Headers('x-request-id') requestId: string,
  ) {
    return this.credentialService.deleteMyAccount(userPayload, requestId);
  }

  @Get('users/:userId')
  @Roles(Role.ADMIN)
  getUserProfileByAdmin(@Param('userId') userId: string) {
    return this.credentialService.getUserProfileByAdmin(userId);
  }

  @Delete('users/:userId')
  @Roles(Role.ADMIN)
  deleteUserByAdmin(
    @Param('userId') userId: string,
    @Headers('x-request-id') requestId: string,
  ) {
    return this.credentialService.deleteUserByAdmin(userId, requestId);
  }
}
