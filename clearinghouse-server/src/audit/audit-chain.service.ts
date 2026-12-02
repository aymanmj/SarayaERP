import { Global, Injectable, Module } from '@nestjs/common';
import { ActorType, Prisma } from '@prisma/client';
import {
  canonicalJsonStringify,
  sha256Hex,
} from '../common/utils/crypto.util';
import { PrismaService } from '../prisma/prisma.service';

export type AppendAuditInput = {
  actorType: ActorType;
  actorUserId?: number | null;
  actorClientId?: string | null;
  providerOrgId?: number | null;
  payerOrgId?: number | null;
  action: string;
  entityType: string;
  entityId: number;
  details: Record<string, unknown>;
};

@Injectable()
export class AuditChainService {
  constructor(private readonly prisma: PrismaService) {}

  async appendInTransaction(
    tx: Prisma.TransactionClient,
    input: AppendAuditInput,
  ) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('clh-audit-chain', 0))`;

    const latest = await tx.chainedAuditLog.findFirst({
      orderBy: { id: 'desc' },
      select: { entryHash: true },
    });

    const prevHash = latest?.entryHash ?? 'GENESIS';
    const createdAt = new Date();
    const material = canonicalJsonStringify({
      prevHash,
      actorType: input.actorType,
      actorUserId: input.actorUserId ?? null,
      actorClientId: input.actorClientId ?? null,
      providerOrgId: input.providerOrgId ?? null,
      payerOrgId: input.payerOrgId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      details: input.details,
      createdAt: createdAt.toISOString(),
    });
    const entryHash = sha256Hex(material);

    return tx.chainedAuditLog.create({
      data: {
        actorType: input.actorType,
        actorUserId: input.actorUserId ?? null,
        actorClientId: input.actorClientId ?? null,
        providerOrgId: input.providerOrgId ?? null,
        payerOrgId: input.payerOrgId ?? null,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        details: input.details as Prisma.InputJsonValue,
        prevHash,
        entryHash,
        createdAt,
      },
    });
  }

  async verifyChainIntegrity(limit = 5000) {
    const rows = await this.prisma.chainedAuditLog.findMany({
      orderBy: { id: 'asc' },
      take: limit,
    });

    let expectedPrevHash = 'GENESIS';
    for (const row of rows) {
      if (row.prevHash !== expectedPrevHash) {
        return {
          valid: false,
          checkedEntries: rows.length,
          brokenAtId: row.id,
          reason: 'PREV_HASH_MISMATCH',
        };
      }
      const material = canonicalJsonStringify({
        prevHash: row.prevHash,
        actorType: row.actorType,
        actorUserId: row.actorUserId,
        actorClientId: row.actorClientId,
        providerOrgId: row.providerOrgId,
        payerOrgId: row.payerOrgId,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        details: row.details,
        createdAt: row.createdAt.toISOString(),
      });
      const expectedEntryHash = sha256Hex(material);
      if (row.entryHash !== expectedEntryHash) {
        return {
          valid: false,
          checkedEntries: rows.length,
          brokenAtId: row.id,
          reason: 'ENTRY_HASH_MISMATCH',
        };
      }
      expectedPrevHash = row.entryHash;
    }

    return {
      valid: true,
      checkedEntries: rows.length,
      latestHash: rows.length ? rows[rows.length - 1].entryHash : 'GENESIS',
    };
  }
}

@Global()
@Module({
  providers: [AuditChainService],
  exports: [AuditChainService],
})
export class AuditModule {}
