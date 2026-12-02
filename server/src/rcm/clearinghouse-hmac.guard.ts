import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { timingSafeEqual } from 'node:crypto';
import {
  computePayerWebhookHmac,
  sha256Hex,
} from './payer-fhir-gateway.service';

const MAX_WEBHOOK_SKEW_MS = 5 * 60 * 1000;
const HMAC_SIG_PATTERN = /^sha256=[\da-f]{64}$/i;
const SHA256_HEX_PATTERN = /^[\da-f]{64}$/i;

function firstHeader(value: string | string[] | undefined): string {
  if (Array.isArray(value)) {
    return (value[0] ?? '').trim();
  }
  return typeof value === 'string' ? value.trim() : '';
}

function safeEqualAscii(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * حارس التحقق من توقيع HMAC-SHA256 للرسائل الآلية الواردة من المنصة الوطنية للتأمين الصحي والمقاصة (NCHIC).
 * يعتمد على مفتاح CLEARINGHOUSE_HMAC_SECRET المغلق فشلًا (Fail-Closed) مع نافذة صلاحية ±5 دقائق.
 */
@Injectable()
export class ClearinghouseHmacGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const hmacSecret = (process.env.CLEARINGHOUSE_HMAC_SECRET || '').trim();
    if (!hmacSecret) {
      throw new UnauthorizedException(
        'مفتاح التحقق من توقيع المقاصة الوطنية (CLEARINGHOUSE_HMAC_SECRET) غير مهيأ',
      );
    }

    const req = context
      .switchToHttp()
      .getRequest<Request & { rawBody?: string }>();
    const deliveryId = firstHeader(req.headers['x-saraya-delivery-id']);
    const timestamp = firstHeader(req.headers['x-saraya-timestamp']);
    const signature = firstHeader(req.headers['x-saraya-signature']);
    const headerSha256 = firstHeader(req.headers['x-saraya-payload-sha256']);

    if (!deliveryId || !timestamp || !signature) {
      throw new UnauthorizedException('ترويسات التحقق الأمني للمقاصة مفقودة');
    }

    if (!HMAC_SIG_PATTERN.test(signature)) {
      throw new UnauthorizedException('صيغة توقيع HMAC غير صالحة');
    }

    const sigTime = new Date(timestamp);
    if (
      Number.isNaN(sigTime.getTime()) ||
      Math.abs(Date.now() - sigTime.getTime()) > MAX_WEBHOOK_SKEW_MS
    ) {
      throw new UnauthorizedException(
        'الطابع الزمني لرسالة المقاصة خارج النافذة المسموحة (±5 دقائق)',
      );
    }

    const rawJson =
      typeof req.rawBody === 'string' && req.rawBody.length > 0
        ? req.rawBody
        : JSON.stringify(req.body ?? {});
    const computedSha = sha256Hex(rawJson);

    if (headerSha256) {
      if (
        !SHA256_HEX_PATTERN.test(headerSha256) ||
        !safeEqualAscii(computedSha.toLowerCase(), headerSha256.toLowerCase())
      ) {
        throw new UnauthorizedException(
          'تطابق بصمة الحمولة (X-Saraya-Payload-Sha256) غير صحيح',
        );
      }
    }

    const expectedSignature = computePayerWebhookHmac(
      hmacSecret,
      timestamp,
      deliveryId,
      computedSha,
    );

    if (
      !safeEqualAscii(expectedSignature.toLowerCase(), signature.toLowerCase())
    ) {
      throw new UnauthorizedException(
        'فشل التحقق من توقيع HMAC-SHA256 لرسالة المقاصة الوطنية',
      );
    }

    return true;
  }
}
