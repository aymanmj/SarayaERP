import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ActorType } from '@prisma/client';
import type { ClearinghouseJwtPayload } from './auth.types';

export const ACTOR_SCOPES_KEY = 'clh_actor_scopes';
export const PUBLIC_ROUTE_KEY = 'clh_public_route';

export const ActorScopes = (...actors: ActorType[]) =>
  SetMetadata(ACTOR_SCOPES_KEY, actors);

export const PublicRoute = () => SetMetadata(PUBLIC_ROUTE_KEY, true);

export const CurrentActor = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ClearinghouseJwtPayload => {
    const req = ctx.switchToHttp().getRequest();
    return req.user as ClearinghouseJwtPayload;
  },
);

@Injectable()
export class ClearinghouseAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(
      PUBLIC_ROUTE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const authHeader = String(request.headers?.authorization ?? '');
    if (!authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('رمز المصادقة (Bearer Token) مفقود');
    }
    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new UnauthorizedException('رمز المصادقة فارغ');
    }

    let payload: ClearinghouseJwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<ClearinghouseJwtPayload>(
        token,
      );
    } catch {
      throw new UnauthorizedException('رمز المصادقة غير صالح أو منتهي الصلاحية');
    }

    if (!payload?.actorType) {
      throw new UnauthorizedException('هوية الطرف في الرمز غير مكتملة');
    }

    request.user = payload;

    const requiredActors = this.reflector.getAllAndOverride<ActorType[]>(
      ACTOR_SCOPES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (requiredActors && requiredActors.length > 0) {
      if (!requiredActors.includes(payload.actorType)) {
        throw new ForbiddenException(
          `عزل الأطراف الوطنية: هذه البوابة مخصصة لـ [${requiredActors.join(', ')}] فقط`,
        );
      }
    }

    return true;
  }
}
