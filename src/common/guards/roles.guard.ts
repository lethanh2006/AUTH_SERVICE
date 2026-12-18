import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { AUTHENTICATED_KEY, ROLES_KEY } from '../decorators/access.decorator';
import { AppException } from '../errors/app.exception';
import type { AuthenticatedUser } from '../interfaces/authenticated-user.interface';
import type { RequestWithContext } from '../interfaces/request-context.interface';
import { GatewaySignatureService } from '../security/gateway-signature.service';
import { decodeUserPayload } from '../utils/authenticated-user.util';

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
    if (!payload) throw new AppException('AUTH_REQUIRED');

    this.signatureService.assertTrusted({
      context: `${request.method.toUpperCase()}:${request.path}`,
      payload,
      requestId: headerText(request.headers['x-request-id']),
      signature: headerText(request.headers['x-user-signature']),
      timestamp: headerText(request.headers['x-user-timestamp']),
    });

    const user = decodeUserPayload(payload);
    if (!user) throw new AppException('AUTH_PAYLOAD_INVALID');
    return user;
  }

  private assertRole(user: AuthenticatedUser, requiredRoles: string[]): void {
    const role = user.role?.toLowerCase();
    if (!role || !requiredRoles.some((item) => item.toLowerCase() === role)) {
      throw new AppException('ROLE_FORBIDDEN');
    }
  }
}
