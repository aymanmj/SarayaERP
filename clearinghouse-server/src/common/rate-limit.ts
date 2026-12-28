import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  Global,
  HttpException,
  Injectable,
  Logger,
  Module,
  OnModuleDestroy,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import Redis from 'ioredis';

const AUTH_WINDOW = `
local clock = redis.call('TIME')
local now = clock[1] * 1000 + math.floor(clock[2] / 1000)
local window = 60000
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[1]) then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return tonumber(oldest[2]) + window - now
end
redis.call('ZADD', KEYS[1], now, ARGV[2])
redis.call('PEXPIRE', KEYS[1], window)
return 0
`;

// Store integer thousandths of a token. Each millisecond earns "rate" units.
const CLAIM_BUCKET = `
local clock = redis.call('TIME')
local now = clock[1] * 1000 + math.floor(clock[2] / 1000)
local capacity, rate, cost = tonumber(ARGV[1])*1000, tonumber(ARGV[2]), tonumber(ARGV[3])*1000
local state = redis.call('HMGET', KEYS[1], 'credit', 'stamp')
local stamp = tonumber(state[2]) or now
now = math.max(now, stamp)
local credit = math.min(capacity, (tonumber(state[1]) or capacity) + (now-stamp)*rate)
if credit < cost then return math.ceil((cost-credit)/rate) end
redis.call('HSET', KEYS[1], 'credit', credit-cost, 'stamp', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity/rate))
return 0
`;

class QuotaExceeded extends HttpException {
  constructor(readonly seconds: number) {
    super('تم تجاوز الحد المسموح مؤقتًا', 429);
  }
}

@Catch(QuotaExceeded)
class QuotaFilter implements ExceptionFilter {
  catch(error: QuotaExceeded, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse<Response>()
      .set('Retry-After', String(error.seconds))
      .status(429)
      .json({ statusCode: 429, message: error.message });
  }
}

function positiveLimit(config: ConfigService, key: string, fallback: number) {
  const value = Number(config.get(key) ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > 1_000_000) {
    throw new Error('Invalid limit setting: ' + key);
  }
  return value;
}

@Injectable()
export class ClearinghouseRateLimits implements OnModuleDestroy {
  private readonly redis: Redis;
  readonly batchLimit: number;
  private readonly capacity: number;
  private readonly rate: number;

  constructor(config: ConfigService) {
    this.batchLimit = positiveLimit(
      config,
      'CLEARINGHOUSE_MAX_BATCH_CLAIMS',
      100,
    );
    this.capacity = positiveLimit(config, 'CLEARINGHOUSE_CLAIM_BURST', 200);
    this.rate = positiveLimit(config, 'CLEARINGHOUSE_CLAIMS_PER_SECOND', 10);
    if (this.batchLimit > this.capacity)
      throw new Error('Claim burst must cover a full batch');
    this.redis = new Redis({
      host: config.get('CLEARINGHOUSE_REDIS_HOST') ?? '127.0.0.1',
      port: Number(config.get('CLEARINGHOUSE_REDIS_PORT') ?? 6379),
      password: config.get('CLEARINGHOUSE_REDIS_PASSWORD'),
      connectTimeout: 1500,
      commandTimeout: 2000,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
    });
    let unavailable = false;
    this.redis.on('error', () => {
      if (!unavailable)
        Logger.warn('Quota Redis unavailable', 'ClearinghouseRateLimits');
      unavailable = true;
    });
    this.redis.on('ready', () => {
      if (unavailable)
        Logger.log('Quota Redis restored', 'ClearinghouseRateLimits');
      unavailable = false;
    });
  }

  async auth(
    scope: 'login-ip' | 'token-ip' | 'login-account' | 'oauth-client',
    identity: string,
    limit: number,
  ) {
    const key = createHash('sha256').update(identity).digest('hex');
    await this.enforce(
      AUTH_WINDOW,
      'clh:auth:' + scope + ':' + key,
      limit,
      randomUUID(),
    );
  }

  assertBatchSize(count: number) {
    if (count > this.batchLimit)
      throw new PayloadTooLargeException(
        'تجاوز عدد المطالبات الحد المسموح للدفعة',
      );
  }

  async checkRedisHealth(): Promise<{
    status: 'up' | 'down';
    latencyMs: number;
  }> {
    const start = Date.now();
    try {
      const pong = await this.redis.ping();
      return {
        status: pong === 'PONG' ? 'up' : 'down',
        latencyMs: Date.now() - start,
      };
    } catch {
      return {
        status: 'down',
        latencyMs: Date.now() - start,
      };
    }
  }

  async claims(
    provider: number,
    operation: 'validate' | 'submit',
    count: number,
  ) {
    this.assertBatchSize(count);
    await this.enforce(
      CLAIM_BUCKET,
      'clh:claims:' + operation + ':' + provider,
      this.capacity,
      this.rate,
      count,
    );
  }

  private async enforce(
    script: string,
    key: string,
    ...args: (number | string)[]
  ) {
    let retryMs: number;
    try {
      retryMs = Number(await this.redis.eval(script, 1, key, ...args));
    } catch {
      throw new ServiceUnavailableException(
        'خدمة ضبط معدل الطلبات غير متاحة مؤقتًا',
      );
    }
    if (retryMs > 0) throw new QuotaExceeded(Math.ceil(retryMs / 1000));
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }
}

@Global()
@Module({
  providers: [
    ClearinghouseRateLimits,
    { provide: APP_FILTER, useClass: QuotaFilter },
  ],
  exports: [ClearinghouseRateLimits],
})
export class RateLimitModule {}
