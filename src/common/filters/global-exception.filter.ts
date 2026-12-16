import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  Injectable,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { handleOriginHttpException } from '@nrapp/observability';

import type { RequestWithContext } from '../interfaces/request-context.interface';
import { appLogger } from '../logging/logger';

@Catch()
@Injectable()
export class GlobalExceptionFilter implements ExceptionFilter {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<RequestWithContext>();
    const result = handleOriginHttpException(appLogger, exception, {
      requestId: request.requestContext?.requestId,
      method: request.method,
      route: `${request.baseUrl ?? ''}${request.route?.path ?? ''}`,
    });

    this.adapterHost.httpAdapter.reply(
      http.getResponse(),
      result.body,
      result.statusCode,
    );
  }
}
