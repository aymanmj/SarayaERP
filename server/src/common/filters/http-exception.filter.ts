// src/common/filters/http-exception.filter.ts

import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { requestLogPath } from '../utils/request-log-path';

const FHIR_ISSUE_CODE_MAP: Record<number, string> = {
  [HttpStatus.BAD_REQUEST]: 'invalid',
  [HttpStatus.UNAUTHORIZED]: 'login',
  [HttpStatus.FORBIDDEN]: 'forbidden',
  [HttpStatus.NOT_FOUND]: 'not-found',
  [HttpStatus.CONFLICT]: 'conflict',
};

interface HttpExceptionResponseBody {
  message?: string | string[];
  error?: string;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionsHandler');

  private isFhirRequest(request: Request): boolean {
    const requestUrl = request.originalUrl || request.url || '';
    return requestUrl.startsWith('/api/fhir');
  }

  private mapFhirIssueCode(status: number): string {
    return FHIR_ISSUE_CODE_MAP[status] ?? 'exception';
  }

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const logPath = requestLogPath(request.originalUrl || request.url);

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'حدث خطأ غير متوقع في الخادم.';

    let errorName: string | undefined;

    // 1. معالجة أخطاء NestJS القياسية
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();
      if (typeof res === 'string') {
        message = res;
      } else if (res && typeof res === 'object') {
        const body = res as HttpExceptionResponseBody;
        errorName = typeof body.error === 'string' ? body.error : undefined;
        if (Array.isArray(body.message)) {
          message = body.message.join('، ');
        } else if (typeof body.message === 'string') {
          message = body.message;
        }
      }
    }
    // 2. معالجة أخطاء Prisma (قاعدة البيانات)
    else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      const isProduction = process.env.NODE_ENV === 'production';
      switch (exception.code) {
        case 'P2002': {
          // Unique Constraint Violation
          status = HttpStatus.CONFLICT;
          const rawTarget = exception.meta?.target;
          const target = Array.isArray(rawTarget)
            ? rawTarget.map((item) => String(item))
            : [];
          if (isProduction) {
            this.logger.warn(
              `[P2002] [${request.method}] ${logPath} duplicate target=${target.join(',')}`,
            );
            message = 'هذا السجل موجود مسبقاً.';
          } else {
            message = `هذا السجل موجود مسبقاً (تكرار في الحقل: ${target.join(', ')})`;
          }
          break;
        }
        case 'P2025': // Record not found
          status = HttpStatus.NOT_FOUND;
          message = 'السجل المطلوب غير موجود أو تم حذفه.';
          break;
        case 'P2003': // Foreign Key Violation
          status = HttpStatus.BAD_REQUEST;
          message = 'لا يمكن إتمام العملية لارتباط هذا السجل ببيانات أخرى.';
          break;
        default:
          status = HttpStatus.BAD_REQUEST;
          if (isProduction) {
            this.logger.warn(
              `[Prisma:${exception.code}] [${request.method}] ${logPath}`,
            );
            message = 'تعذر إتمام العملية بسبب خطأ في قاعدة البيانات.';
          } else {
            message = `خطأ في قاعدة البيانات: ${exception.code}`;
          }
          break;
      }
    }
    // 3. معالجة أخطاء Prisma Validation
    else if (exception instanceof Prisma.PrismaClientValidationError) {
      status = HttpStatus.BAD_REQUEST;
      message = 'بيانات الإدخال غير صالحة لهيكلية قاعدة البيانات.';
    }

    // تسجيل الخطأ
    if (status >= 500) {
      this.logger.error(
        `[${request.method}] ${logPath}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    } else {
      this.logger.warn(`[${request.method}] ${logPath} >> ${message}`);
      // Log details for validation errors to help debugging
      if (exception instanceof Prisma.PrismaClientValidationError) {
        this.logger.error(
          `Prisma Validation Error Details: ${exception.message}`,
        );
      }
    }

    // الرد الموحد
    if (this.isFhirRequest(request)) {
      response
        .status(status)
        .type('application/fhir+json')
        .json({
          resourceType: 'OperationOutcome',
          issue: [
            {
              severity: 'error',
              code: this.mapFhirIssueCode(status),
              diagnostics: message,
            },
          ],
        });
      return;
    }

    response.status(status).json({
      success: false,
      statusCode: status,
      message,
      error: errorName,
      timestamp: new Date().toISOString(),
      path: logPath,
    });
  }
}
