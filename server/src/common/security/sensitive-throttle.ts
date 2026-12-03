import { ExecutionContext, Injectable } from '@nestjs/common';
import {
  Throttle,
  ThrottlerGuard,
  ThrottlerLimitDetail,
} from '@nestjs/throttler';
import type { Response } from 'express';
import { createHash } from 'node:crypto';

export function SensitiveThrottle(limit: number) {
  return Throttle({
    short: {
      limit,
      ttl: 60_000,
      generateKey: (context: ExecutionContext, tracker: string) => {
        const route = [
          context.getClass().name,
          context.getHandler().name,
          tracker,
        ];
        return (
          'identity:' +
          createHash('sha256').update(JSON.stringify(route)).digest('hex')
        );
      },
    },
  });
}

@Injectable()
export class SarayaThrottlerGuard extends ThrottlerGuard {
  protected override throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ) {
    context
      .switchToHttp()
      .getResponse<Response>()
      .setHeader('Retry-After', detail.timeToBlockExpire);
    return super.throwThrottlingException(context, detail);
  }
}
