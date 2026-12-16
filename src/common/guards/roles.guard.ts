import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { AUTHENTICATED_KEY, ROLES_KEY } from '../decorators/access.decorator';
import type { AuthenticatedUser } from '../interfaces/authenticated-user.interface';
import type { RequestWithContext } from '../interfaces/request-context.interface';
import { GatewaySignatureService } from '../security/gateway-signature.service';
import { decodeUserPayload } from '../utils/authenticated-user.util';

// Chỉ ba thông báo này khác nhau giữa các service; phần còn lại của file giống hệt nhau.
const MISSING_IDENTITY = 'Thiếu thông tin định danh người dùng';
const INVALID_IDENTITY = 'Thông tin định danh không hợp lệ';
const FORBIDDEN = 'Bạn không có quyền thực hiện thao tác này';

const headerText = (value: string | string[] | undefined) =>
  typeof value === 'string' ? value : undefined;

/** Route có `@Authenticated()` hoặc `@Roles()` chỉ qua khi danh tính do Gateway ký còn hợp lệ. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly signatureService: GatewaySignatureService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(
      ROLES_KEY,
      targets,
    );
    const requiresAuthentication = this.reflector.getAllAndOverride<boolean>(
      AUTHENTICATED_KEY,
      targets,
    );
    if (!requiredRoles && !requiresAuthentication) return true;

    const request = context.switchToHttp().getRequest<RequestWithContext>();
    const user = this.authenticate(request);
    request.user = user;

    if (requiredRoles) this.assertRole(user, requiredRoles);
    return true;
  }

  /** Kiểm tra chữ ký Gateway rồi đọc người dùng từ `x-user-payload`. */
  private authenticate(request: RequestWithContext): AuthenticatedUser {
    const payload = headerText(request.headers['x-user-payload']);
    if (!payload) throw new UnauthorizedException(MISSING_IDENTITY);

    this.signatureService.assertTrusted({
      context: `${request.method.toUpperCase()}:${request.path}`,
      payload,
      requestId: headerText(request.headers['x-request-id']),
      signature: headerText(request.headers['x-user-signature']),
      timestamp: headerText(request.headers['x-user-timestamp']),
    });

    const user = decodeUserPayload(payload);
    if (!user) throw new UnauthorizedException(INVALID_IDENTITY);
    return user;
  }

  private assertRole(user: AuthenticatedUser, requiredRoles: string[]): void {
    const role = user.role?.toLowerCase();
    if (!role || !requiredRoles.some((item) => item.toLowerCase() === role)) {
      throw new ForbiddenException(FORBIDDEN);
    }
  }
}
