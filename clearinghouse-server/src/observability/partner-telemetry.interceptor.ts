import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { ActorType } from '@prisma/client';
import type { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import { SlaMetricsService } from './sla-metrics.service';

type RequestWithActor = Request & { actor?: ClearinghouseJwtPayload };

function resolvePartnerKey(actor?: ClearinghouseJwtPayload): string {
  if (!actor) return 'PUBLIC';
  if (actor.actorType === ActorType.PROVIDER && actor.providerOrgId) {
    return `PROVIDER:${actor.providerOrgId}`;
  }
  if (actor.actorType === ActorType.PAYER && actor.payerOrgId) {
    return `PAYER:${actor.payerOrgId}`;
  }
  if (actor.actorType === ActorType.CLEARINGHOUSE_OPERATOR) return 'OPERATOR';
  if (actor.actorType === ActorType.REGULATOR) return 'REGULATOR';
  return 'PUBLIC';
}

@Injectable()
export class PartnerTelemetryInterceptor implements NestInterceptor {
  constructor(private readonly slaMetrics: SlaMetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const startMs = Date.now();
    const req = context.switchToHttp().getRequest<RequestWithActor>();
    const res = context.switchToHttp().getResponse<Response>();

    return next.handle().pipe(
      tap({
        next: () => {
          this.slaMetrics.recordRequest(
            resolvePartnerKey(req.actor),
            Date.now() - startMs,
            res.statusCode || 200,
          );
        },
        error: (err: unknown) => {
          const status =
            err instanceof HttpException ? err.getStatus() : 500;
          this.slaMetrics.recordRequest(
            resolvePartnerKey(req.actor),
            Date.now() - startMs,
            status,
          );
        },
      }),
    );
  }
}
