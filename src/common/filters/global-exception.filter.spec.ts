import {
  type ArgumentsHost,
  BadRequestException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';

import type { RequestWithContext } from '../interfaces/request-context.interface';
import { appLogger } from '../logging/logger';
import { GlobalExceptionFilter } from './global-exception.filter';

describe('GlobalExceptionFilter', () => {
  const anyString: unknown = expect.any(String);
  const reply = jest.fn();
  const adapterHost = { httpAdapter: { reply } } as unknown as HttpAdapterHost;
  const request = {
    method: 'POST',
    baseUrl: '/api/auth',
    route: { path: '/:id' },
    headers: {},
    requestContext: { requestId: 'req-filter-123' },
  } as unknown as RequestWithContext;
  const response = {};
  const host = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;
  const filter = new GlobalExceptionFilter(adapterHost);
  let logError: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    logError = jest.spyOn(appLogger, 'error').mockImplementation(() => {});
  });

  afterEach(() => logError.mockRestore());

  it('trả lỗi 4xx kèm requestId thật, không nhận requestId do client gửi', () => {
    filter.catch(
      new BadRequestException({
        message: 'Dữ liệu không hợp lệ',
        code: 'INVALID',
        requestId: 'spoofed',
      }),
      host,
    );

    expect(reply).toHaveBeenCalledWith(
      response,
      {
        statusCode: 400,
        code: 'INVALID',
        message: 'Dữ liệu không hợp lệ',
        requestId: 'req-filter-123',
      },
      400,
    );
    expect(logError).not.toHaveBeenCalled();
  });

  it('không trả message hay trường nội bộ của lỗi 5xx và ghi log kèm route', () => {
    filter.catch(
      new HttpException(
        {
          message: 'Database authentication failed',
          error: 'postgres://user:secret@host/database',
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      ),
      host,
    );

    expect(reply).toHaveBeenCalledWith(
      response,
      {
        statusCode: 500,
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        requestId: 'req-filter-123',
        errorId: anyString,
      },
      500,
    );
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({
        'event.name': 'http.request.failed',
        request_id: 'req-filter-123',
        'http.request.method': 'POST',
        'http.response.status_code': 500,
      }),
      expect.any(String),
    );
  });

  it('ẩn message của lỗi không xác định', () => {
    filter.catch(new Error('private database detail'), host);

    expect(reply).toHaveBeenCalledWith(
      response,
      {
        statusCode: 500,
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        requestId: 'req-filter-123',
        errorId: anyString,
      },
      500,
    );
  });
});
