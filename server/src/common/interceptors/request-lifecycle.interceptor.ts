/**
 * Request Lifecycle Interceptor
 *
 * Enterprise-grade request monitoring that:
 *  1. Measures request duration (X-Response-Time header)
 *  2. Logs slow requests (>2s) as warnings
 *  3. Logs failed requests with full context
 *  4. Correlates all logs with X-Request-Id
 *
 * This interceptor works with the CorrelationMiddleware to provide
 * full request lifecycle observability.
 *
 * Performance thresholds:
 *  - Normal:  < 1000ms (no log)
 *  - Warning: >= 2000ms (WARN log)
 *  - Critical: >= 5000ms (ERROR log)
 */

import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable, throwError } from 'rxjs';
import { tap, catchError } from 'rxjs/operators';
import { getRequestId } from '../middleware/correlation.middleware';
import { requestLogPath } from '../utils/request-log-path';

interface HttpErrorLike {
  status?: unknown;
  getStatus?: () => number;
  message?: unknown;
  stack?: string;
}

@Injectable()
export class RequestLifecycleInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  // Thresholds in milliseconds
  private readonly WARN_THRESHOLD = 2000;
  private readonly CRITICAL_THRESHOLD = 5000;

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const httpCtx = context.switchToHttp();
    const req = httpCtx.getRequest<Request>();
    const res = httpCtx.getResponse<Response>();

    const method = req.method;
    const url = requestLogPath(req.originalUrl || req.url || '');
    const requestId = getRequestId();
    const start = Date.now();

    return next.handle().pipe(
      tap(() => {
        const duration = Date.now() - start;
        const statusCode = res.statusCode;

        // Always set response time header
        if (typeof res.setHeader === 'function' && !res.headersSent) {
          res.setHeader('X-Response-Time', `${duration}ms`);
        }

        // Log based on duration threshold
        if (duration >= this.CRITICAL_THRESHOLD) {
          this.logger.error(
            `🐌 CRITICAL SLOW [${requestId}] ${method} ${url} → ${statusCode} (${duration}ms)`,
          );
        } else if (duration >= this.WARN_THRESHOLD) {
          this.logger.warn(
            `⚠️ SLOW [${requestId}] ${method} ${url} → ${statusCode} (${duration}ms)`,
          );
        }
      }),
      catchError((err: unknown) => {
        const duration = Date.now() - start;
        const errObj =
          err !== null && typeof err === 'object' ? (err as HttpErrorLike) : {};
        const statusFromGetter =
          typeof errObj.getStatus === 'function'
            ? errObj.getStatus()
            : undefined;
        const statusCode =
          typeof errObj.status === 'number'
            ? errObj.status
            : typeof statusFromGetter === 'number'
              ? statusFromGetter
              : 500;
        const message =
          err instanceof Error
            ? err.message
            : typeof errObj.message === 'string'
              ? errObj.message
              : String(err);
        const stack = err instanceof Error ? err.stack : errObj.stack;

        // Set response time even on errors
        if (typeof res.setHeader === 'function' && !res.headersSent) {
          res.setHeader('X-Response-Time', `${duration}ms`);
        }

        // Log all server errors (5xx) with details
        if (statusCode >= 500) {
          this.logger.error(
            `❌ [${requestId}] ${method} ${url} → ${statusCode} (${duration}ms) :: ${message}`,
            stack,
          );
        }
        // Log client errors (4xx) as warnings (useful for monitoring abuse)
        else if (statusCode >= 400) {
          this.logger.warn(
            `⚡ [${requestId}] ${method} ${url} → ${statusCode} (${duration}ms) :: ${message}`,
          );
        }

        return throwError(() => err);
      }),
    );
  }
}
