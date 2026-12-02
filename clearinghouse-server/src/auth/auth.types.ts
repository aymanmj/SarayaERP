import { ActorType, UserRole } from '@prisma/client';

export type ClearinghouseJwtPayload = {
  sub: number | string;
  username?: string;
  clientId?: string;
  actorType: ActorType;
  role?: UserRole;
  providerOrgId?: number | null;
  payerOrgId?: number | null;
  scopes: string[];
  authKind: 'USER' | 'OAUTH_CLIENT';
};
