import { ExecutionContext, Injectable } from '@nestjs/common';
import {
  Throttle,
  ThrottlerGuard,
  ThrottlerLimitDetail,
} from '@nestjs/throttler';
import type { Response } from 'express';
import { createHash } from 'node:crypto';

const DEFAULT_NAT_LOGIN_IP_LIMIT = 30;
const MIN_NAT_LOGIN_IP_LIMIT = 5;
const MAX_NAT_LOGIN_IP_LIMIT = 120;

export function normalizeLoginIdentity(context: ExecutionContext): string {
  const req = context
    .switchToHttp()
    .getRequest<{ body?: { username?: unknown } } | undefined>();
  const raw = typeof req?.body?.username === 'string' ? req.body.username : '';
  const normalized = raw.trim().toLowerCase().slice(0, 128);
  return normalized || '__anonymous__';
}

export function resolveNatLoginIpLimit(
  defaultLimit = DEFAULT_NAT_LOGIN_IP_LIMIT,
): number {
  const raw = process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN;
  if (!raw || !/^\d+$/.test(raw.trim())) {
    return defaultLimit;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) {
    return defaultLimit;
  }
  return Math.min(
    MAX_NAT_LOGIN_IP_LIMIT,
    Math.max(MIN_NAT_LOGIN_IP_LIMIT, parsed),
  );
}

export function buildAccountLoginThrottleKey(
  context: ExecutionContext,
  tracker: string,
): string {
  const route = [
    context.getClass().name,
    context.getHandler().name,
    'account',
    tracker,
    normalizeLoginIdentity(context),
  ];
  return (
    'identity:' +
    createHash('sha256').update(JSON.stringify(route)).digest('hex')
  );
}

export function buildNatIpLoginThrottleKey(
  context: ExecutionContext,
  tracker: string,
): string {
  const route = [
    context.getClass().name,
    context.getHandler().name,
    'nat_ip',
    tracker,
  ];
  return (
    'identity:' +
    createHash('sha256').update(JSON.stringify(route)).digest('hex')
  );
}

/**
 * Dual-bucket login throttling designed for hospitals sharing one NAT IP:
 * - `short`: strict per-(IP + username) brute-force cap (default 5/min).
 * - `medium`: shared-NAT IP ceiling across distinct staff (default 30/min, env configurable).
 */
export function NatAwareLoginThrottle(
  accountLimit = 5,
  defaultNatIpLimit = DEFAULT_NAT_LOGIN_IP_LIMIT,
) {
  return Throttle({
    short: {
      limit: accountLimit,
      ttl: 60_000,
      generateKey: buildAccountLoginThrottleKey,
    },
    medium: {
      limit: () => resolveNatLoginIpLimit(defaultNatIpLimit),
      ttl: 60_000,
      generateKey: buildNatIpLoginThrottleKey,
    },
  });
}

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
