// server/src/licensing/license.guard.ts
// Professional Licensing System 4.1 — Graduated Enforcement (READ_ONLY / HARD_LOCK)

import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { LicenseService } from './license.service';
import { IS_PUBLIC_KEY, REQUIRED_FEATURE_KEY } from './license.decorator';

const READ_ONLY_SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const READ_ONLY_EXEMPT_PREFIXES = [
  '/api/license',
  '/license',
  '/api/auth/login',
  '/auth/login',
  '/api/auth/logout',
  '/auth/logout',
  '/api/auth/refresh',
  '/auth/refresh',
  '/api/auth/me',
  '/auth/me',
];
const EXPORT_OR_PRINT_PATTERN =
  /(?:^|\/)(export|import|download|print|pdf|backup|restore|xlsx|csv|docx)(?:\/|$)/i;

@Injectable()
export class LicenseGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly licenseService: LicenseService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      method?: string;
      url?: string;
      path?: string;
    }>();
    const rawUrl = typeof request.url === 'string' ? request.url : '';
    const pathname = (
      (typeof request.path === 'string'
        ? request.path
        : rawUrl.split('?')[0]) || ''
    ).replace(/\/+$/, '');

    if (
      pathname === '/api/metrics' ||
      pathname === '/metrics' ||
      pathname === '/api/health/metrics' ||
      pathname === '/health/metrics'
    ) {
      return true;
    }

    const status = this.licenseService.getStatus();

    if (!status.isValid) {
      throw new ForbiddenException({
        statusCode: 403,
        message: 'LICENSE_REQUIRED',
        code: status.enforcementMode || 'HARD_LOCK',
        error: status.error || 'الترخيص غير صالح أو منتهي الصلاحية.',
      });
    }

    // Graduated enforcement: READ_ONLY mode (SUSPENDED or offline grace exceeded)
    if (status.isReadOnly || status.enforcementMode === 'READ_ONLY') {
      const isExemptPath = READ_ONLY_EXEMPT_PREFIXES.some(
        (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
      );

      if (!isExemptPath) {
        const method = (request.method || 'GET').toUpperCase();

        if (!READ_ONLY_SAFE_METHODS.has(method)) {
          throw new ForbiddenException({
            statusCode: 403,
            message: 'LICENSE_READ_ONLY',
            code: 'READ_ONLY',
            error:
              status.reason ||
              'النظام في وضع القراءة فقط بسبب تعليق الاشتراك. يُمنع الإضافة أو التعديل أو الحذف.',
          });
        }

        if (EXPORT_OR_PRINT_PATTERN.test(pathname)) {
          throw new ForbiddenException({
            statusCode: 403,
            message: 'LICENSE_READ_ONLY_EXPORT_BLOCKED',
            code: 'READ_ONLY',
            error:
              status.reason ||
              'النظام في وضع القراءة فقط. يُمنع التصدير والاستيراد والطباعة حتى إعادة تفعيل الاشتراك.',
          });
        }
      }
    }

    const requiredFeature = this.reflector.getAllAndOverride<string>(
      REQUIRED_FEATURE_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (requiredFeature) {
      const isEnabled = this.licenseService.isModuleEnabled(requiredFeature);
      if (!isEnabled) {
        throw new ForbiddenException({
          statusCode: 403,
          message: 'FEATURE_NOT_LICENSED',
          error: `الميزة "${requiredFeature}" غير متاحة في خطة الاشتراك الحالية.`,
        });
      }
    }

    return true;
  }
}
