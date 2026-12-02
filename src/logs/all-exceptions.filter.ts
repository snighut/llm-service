import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { LoggerService } from './logger.service';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(private readonly logger: LoggerService) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<Request & { user?: unknown }>();
    const externalStatus =
      exception && typeof exception === 'object' && 'statusCode' in exception
        ? exception.statusCode
        : undefined;
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : typeof externalStatus === 'number' &&
            Number.isInteger(externalStatus) &&
            externalStatus >= 400 &&
            externalStatus <= 599
          ? externalStatus
          : 500;
    const registeredRoute: unknown = request.route;
    const route =
      registeredRoute &&
      typeof registeredRoute === 'object' &&
      'path' in registeredRoute &&
      typeof registeredRoute.path === 'string'
        ? registeredRoute.path
        : 'unmatched';
    const requestId = randomUUID();
    const reasons: Record<number, string> = {
      400: 'invalid_request',
      401: 'authentication_rejected',
      403: 'forbidden',
      404: 'unknown_route',
      413: 'request_too_large',
      415: 'unsupported_media_type',
      422: 'invalid_request',
      429: 'rate_limit',
    };
    if (reasons[status]) {
      this.logger.securityEvent({
        request_id: requestId,
        route,
        method: request.method,
        status,
        reason: reasons[status],
        actor: request.user
          ? 'authenticated'
          : request.headers.authorization
            ? 'unverified'
            : 'anonymous',
      });
    } else {
      this.logger.error(
        `request_failed status=${status} route=${route} request_id=${requestId}`,
      );
    }
    if (response.headersSent) {
      response.end();
      return;
    }
    response.setHeader('X-Request-ID', requestId);
    response.status(status).json({
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: route,
      requestId,
      message:
        status < 500 && exception instanceof HttpException
          ? exception.message
          : 'Internal server error',
    });
  }
}
