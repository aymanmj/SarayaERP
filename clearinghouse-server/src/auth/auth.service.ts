import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ClearinghouseRateLimits } from '../common/rate-limit';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { ActorType } from '@prisma/client';
import { AuditChainService } from '../audit/audit-chain.service';
import { safeEqualString, sha256Hex } from '../common/utils/crypto.util';
import { PrismaService } from '../prisma/prisma.service';
import type { ClearinghouseJwtPayload } from './auth.types';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly audit: AuditChainService,
    private readonly limits: ClearinghouseRateLimits,
  ) {}

  async loginUser(usernameOrEmail: string, password: string) {
    const identifier = (usernameOrEmail ?? '').trim();
    if (!identifier || !password) {
      throw new BadRequestException('يلزم إدخال اسم المستخدم وكلمة المرور');
    }

    const user = await this.prisma.clearinghouseUser.findFirst({
      where: {
        OR: [{ username: identifier }, { email: identifier }],
        isActive: true,
      },
      include: {
        provider: {
          select: { id: true, code: true, nameAr: true, hisVendor: true },
        },
        payer: {
          select: { id: true, code: true, nameAr: true, payerType: true },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException('بيانات الدخول غير صحيحة');
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('بيانات الدخول غير صحيحة');
    }

    const payload: ClearinghouseJwtPayload = {
      sub: user.id,
      username: user.username,
      actorType: user.actorType,
      role: user.role,
      providerOrgId: user.providerOrgId,
      payerOrgId: user.payerOrgId,
      scopes: [`actor:${user.actorType}`, `role:${user.role}`],
      authKind: 'USER',
    };

    const accessToken = await this.jwtService.signAsync(payload);

    await this.prisma.$transaction(async (tx) => {
      await this.audit.appendInTransaction(tx, {
        actorType: user.actorType,
        actorUserId: user.id,
        providerOrgId: user.providerOrgId,
        payerOrgId: user.payerOrgId,
        action: 'CLEARINGHOUSE_USER_LOGIN',
        entityType: 'ClearinghouseUser',
        entityId: user.id,
        details: { username: user.username, role: user.role },
      });
    });

    return {
      accessToken,
      tokenType: 'Bearer',
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        actorType: user.actorType,
        role: user.role,
        providerOrgId: user.providerOrgId,
        payerOrgId: user.payerOrgId,
        provider: user.provider,
        payer: user.payer,
      },
    };
  }

  async getActorProfile(actor: ClearinghouseJwtPayload) {
    if (actor.authKind === 'USER' && typeof actor.sub === 'number') {
      const user = await this.prisma.clearinghouseUser.findUnique({
        where: { id: actor.sub },
        select: {
          id: true,
          username: true,
          fullName: true,
          actorType: true,
          role: true,
          providerOrgId: true,
          payerOrgId: true,
          provider: {
            select: { id: true, code: true, nameAr: true, hisVendor: true },
          },
          payer: {
            select: { id: true, code: true, nameAr: true, payerType: true },
          },
        },
      });
      if (user) {
        return user;
      }
    }
    return {
      sub: actor.sub,
      clientId: actor.clientId ?? null,
      actorType: actor.actorType,
      providerOrgId: actor.providerOrgId ?? null,
      payerOrgId: actor.payerOrgId ?? null,
      scopes: actor.scopes,
      authKind: actor.authKind,
    };
  }

  async issueOAuthClientToken(params: {
    clientId: string;
    clientSecret: string;
    scope?: string;
    mtlsVerifyHeader?: string;
    mtlsSubjectDnHeader?: string;
  }) {
    const clientId = (params.clientId ?? '').trim();
    const clientSecret = (params.clientSecret ?? '').trim();
    if (!clientId || !clientSecret) {
      throw new BadRequestException('يلزم تمرير client_id و client_secret');
    }

    const client = await this.prisma.integrationClient.findFirst({
      where: { clientId, isActive: true },
    });
    if (!client) {
      throw new UnauthorizedException('معرف عميل التكامل غير موجود أو معطل');
    }

    const secretHash = sha256Hex(clientSecret);
    if (!safeEqualString(client.clientSecretHash, secretHash)) {
      throw new UnauthorizedException('مفتاح عميل التكامل غير صحيح');
    }

    if (client.mtlsSubjectDn) {
      const verify = (params.mtlsVerifyHeader ?? '').trim().toUpperCase();
      const subjectDn = (params.mtlsSubjectDnHeader ?? '').trim();
      if (
        verify !== 'SUCCESS' ||
        !subjectDn ||
        !safeEqualString(client.mtlsSubjectDn, subjectDn)
      ) {
        throw new ForbiddenException(
          'رفض mTLS: شهادة العميل المقدمة لا تطابق البصمة المسجلة في المنصة الوطنية',
        );
      }
    }

    await this.limits.auth('oauth-client', client.clientId, 10);
    const allowed = client.allowedScopes
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    let grantedScopes = allowed;
    if (params.scope?.trim()) {
      const requested = params.scope
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const unauthorized = requested.filter((s) => !allowed.includes(s));
      if (unauthorized.length > 0) {
        throw new ForbiddenException(
          `نطاق OAuth2 غير مصرح به: ${unauthorized.join(', ')}`,
        );
      }
      grantedScopes = requested;
    }

    const payload: ClearinghouseJwtPayload = {
      sub: client.clientId,
      clientId: client.clientId,
      actorType: client.actorType as ActorType,
      providerOrgId: client.providerOrgId,
      payerOrgId: client.payerOrgId,
      scopes: grantedScopes,
      authKind: 'OAUTH_CLIENT',
    };

    const accessToken = await this.jwtService.signAsync(payload, {
      expiresIn: '3600s',
    });

    await this.prisma.$transaction(async (tx) => {
      await this.audit.appendInTransaction(tx, {
        actorType: client.actorType,
        actorClientId: client.clientId,
        providerOrgId: client.providerOrgId,
        payerOrgId: client.payerOrgId,
        action: 'OAUTH_CLIENT_TOKEN_ISSUED',
        entityType: 'IntegrationClient',
        entityId: client.id,
        details: {
          clientId: client.clientId,
          mtlsVerified: Boolean(client.mtlsSubjectDn),
          scopes: grantedScopes,
        },
      });
    });

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 3600,
      scope: grantedScopes.join(' '),
      actorType: client.actorType,
      providerOrgId: client.providerOrgId,
      payerOrgId: client.payerOrgId,
    };
  }
}
