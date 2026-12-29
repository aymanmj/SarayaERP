import { EventEmitter2 } from '@nestjs/event-emitter';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import { AuthService } from './auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { VaultService } from '../common/vault/vault.service';
import { LicenseService } from '../licensing/license.service';
import type { JwtPayload } from './jwt-payload.type';

interface MockActiveSessionRow {
  id: string;
  userId: number;
  workstationId: string | null;
  lastSeenAt: Date;
  createdAt: Date;
  expiresAt: Date;
  user: {
    username: string;
    fullName: string;
    userRoles: { role: { name: string } }[];
  };
}

interface MockTx {
  $queryRaw: jest.Mock;
  staffSession: {
    findMany: jest.Mock;
    findFirst: jest.Mock;
    create: jest.Mock;
    updateMany: jest.Mock;
  };
  refreshToken: {
    create: jest.Mock;
    updateMany: jest.Mock;
  };
}

describe('AuthService concurrent workstation limit (WP-PKG-5)', () => {
  const PASSWORD = 'securePass123';
  let passwordHash: string;
  let service: AuthService;
  let licenseService: { getMaxWorkstations: jest.Mock };
  let activeSessions: MockActiveSessionRow[];
  let mockPrisma: {
    $transaction: (run: (tx: MockTx) => Promise<unknown>) => Promise<unknown>;
    $queryRaw: jest.Mock;
    user: { findUnique: jest.Mock };
    staffSession: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      create: jest.Mock;
      updateMany: jest.Mock;
    };
    refreshToken: {
      create: jest.Mock;
      updateMany: jest.Mock;
    };
  };

  const makeUser = (id: number, username: string, roleName: string) => ({
    id,
    username,
    fullName: `${username} Full`,
    passwordHash,
    authVersion: 0,
    isActive: true,
    isDeleted: false,
    mfaEnabled: false,
    mfaSecret: null,
    hospitalId: 1,
    hospital: {
      id: 1,
      code: 'HOSP-01',
      name: 'Saraya Hospital',
      displayName: 'Saraya Hospital',
      isActive: true,
      organizationId: 1,
      organization: { id: 1, code: 'ORG-01', name: 'Saraya' },
    },
    userRoles: [
      {
        role: {
          name: roleName,
          rolePermissions: [{ permission: { code: 'VIEW_PATIENTS' } }],
        },
      },
    ],
    accessibleHospitals: [
      {
        isDefault: true,
        hospital: {
          id: 1,
          code: 'HOSP-01',
          name: 'Saraya Hospital',
          displayName: 'Saraya Hospital',
          isActive: true,
        },
      },
    ],
  });

  const makeSessionRow = (
    overrides: Partial<MockActiveSessionRow> & { roleName?: string },
  ): MockActiveSessionRow => ({
    id: overrides.id ?? randomUUID(),
    userId: overrides.userId ?? 10,
    workstationId:
      overrides.workstationId !== undefined
        ? overrides.workstationId
        : `ws-${randomUUID().slice(0, 8)}`,
    lastSeenAt: overrides.lastSeenAt ?? new Date(),
    createdAt: overrides.createdAt ?? new Date(),
    expiresAt: overrides.expiresAt ?? new Date(Date.now() + 60 * 60 * 1000),
    user: overrides.user ?? {
      username: `staff-${overrides.userId ?? 10}`,
      fullName: `Staff ${overrides.userId ?? 10}`,
      userRoles: [{ role: { name: overrides.roleName ?? 'NURSE' } }],
    },
  });

  beforeAll(async () => {
    passwordHash = await bcrypt.hash(PASSWORD, 10);
  });

  beforeEach(async () => {
    activeSessions = [];
    licenseService = {
      getMaxWorkstations: jest.fn().mockReturnValue(2),
    };

    const staffSession = {
      findMany: jest.fn().mockImplementation(
        (args: {
          where?: {
            lastSeenAt?: { gte?: Date };
          };
        }) => {
          const gte = args?.where?.lastSeenAt?.gte;
          const filtered = gte
            ? activeSessions.filter((row) => row.lastSeenAt >= gte)
            : activeSessions;
          return Promise.resolve(filtered);
        },
      ),
      findFirst: jest.fn(),
      create: jest.fn().mockImplementation((args: { data: object }) =>
        Promise.resolve({
          id: randomUUID(),
          branchVersion: 0,
          ...args.data,
        }),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };

    const refreshToken = {
      create: jest.fn().mockResolvedValue({ id: 99 }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };

    const queryRaw = jest.fn((sql: TemplateStringsArray) => {
      if (sql[0].includes('FROM "Hospital"')) {
        return Promise.resolve([makeUser(10, 'nurse1', 'NURSE').hospital]);
      }
      return Promise.resolve([makeUser(10, 'nurse1', 'NURSE')]);
    });

    mockPrisma = {
      $transaction: (run: (tx: MockTx) => Promise<unknown>) =>
        run({ $queryRaw: queryRaw, staffSession, refreshToken }),
      $queryRaw: queryRaw,
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValue(makeUser(10, 'nurse1', 'NURSE')),
      },
      staffSession,
      refreshToken,
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: mockPrisma },
        {
          provide: JwtService,
          useValue: { signAsync: jest.fn().mockResolvedValue('jwt-token') },
        },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        {
          provide: VaultService,
          useValue: {
            getActiveKeyId: jest.fn().mockReturnValue('k1'),
            getKeyOrSecret: jest.fn().mockResolvedValue('secret'),
          },
        },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        { provide: LicenseService, useValue: licenseService },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('allows regular staff login within limit + 2 burst buffer and blocks when exhausted', async () => {
    // limit = 2, burstLimit = 4
    activeSessions = [
      makeSessionRow({ workstationId: 'ws-desk-0001' }),
      makeSessionRow({ workstationId: 'ws-desk-0002' }),
      makeSessionRow({ workstationId: 'ws-desk-0003' }),
    ];

    // 4th workstation is allowed (within +2 burst buffer)
    const allowed = await service.login(
      'nurse1',
      PASSWORD,
      undefined,
      'ws-desk-0004',
    );
    expect(allowed.accessToken).toBe('jwt-token');

    // Once 4 distinct active non-admin workstations exist, a 5th is blocked
    activeSessions.push(makeSessionRow({ workstationId: 'ws-desk-0004' }));
    await expect(
      service.login('nurse1', PASSWORD, undefined, 'ws-desk-0005'),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Idle session cleanup ran before rejecting
    expect(mockPrisma.staffSession.updateMany).toHaveBeenCalledTimes(2);
    // The 1st call revoked same-workstation prior session on allowed login;
    // the 2nd call evicted idle sessions when rejecting ws-desk-0005.
    const secondCallArg = mockPrisma.staffSession.updateMany.mock.calls[1] as [
      { where: { lastSeenAt: { lt: Date } }; data: { revokedAt: Date } },
    ];
    expect(secondCallArg[0].where.lastSeenAt.lt).toBeInstanceOf(Date);
    expect(secondCallArg[0].data.revokedAt).toBeInstanceOf(Date);
  });

  it('does not consume an extra slot on re-login from the same workstationId and supersedes prior session', async () => {
    activeSessions = [
      makeSessionRow({ workstationId: 'ws-desk-0001' }),
      makeSessionRow({ workstationId: 'ws-desk-0002' }),
      makeSessionRow({ workstationId: 'ws-desk-0003' }),
      makeSessionRow({ workstationId: 'ws-desk-0004' }),
    ];

    const result = await service.login(
      'nurse1',
      PASSWORD,
      undefined,
      'ws-desk-0002',
    );
    expect(result.accessToken).toBe('jwt-token');
    const revokeCall = mockPrisma.staffSession.updateMany.mock.calls[0] as [
      {
        where: {
          userId: number;
          activeBranchId: number;
          workstationId: string;
          revokedAt: null;
        };
      },
    ];
    expect(revokeCall[0].where).toEqual({
      userId: 10,
      activeBranchId: 1,
      workstationId: 'ws-desk-0002',
      revokedAt: null,
    });
  });

  it('ignores idle sessions older than 45 minutes when counting active workstations', async () => {
    const staleDate = new Date(Date.now() - 46 * 60 * 1000);
    activeSessions = [
      makeSessionRow({ workstationId: 'ws-desk-0001', lastSeenAt: staleDate }),
      makeSessionRow({ workstationId: 'ws-desk-0002', lastSeenAt: staleDate }),
      makeSessionRow({ workstationId: 'ws-desk-0003' }),
      makeSessionRow({ workstationId: 'ws-desk-0004' }),
    ];

    const result = await service.login(
      'nurse1',
      PASSWORD,
      undefined,
      'ws-desk-0005',
    );
    expect(result.accessToken).toBe('jwt-token');
  });

  it.each(['ADMIN', 'SUPER_ADMIN'])(
    'exempts %s from the concurrent workstation limit even when full',
    async (role) => {
      const adminUser = makeUser(1, 'sysadmin', role);
      mockPrisma.user.findUnique.mockResolvedValue(adminUser);
      mockPrisma.$queryRaw.mockImplementation((sql: TemplateStringsArray) =>
        Promise.resolve(
          sql[0].includes('FROM "Hospital"')
            ? [adminUser.hospital]
            : [adminUser],
        ),
      );
      activeSessions = [
        makeSessionRow({ workstationId: 'ws-desk-0001' }),
        makeSessionRow({ workstationId: 'ws-desk-0002' }),
        makeSessionRow({ workstationId: 'ws-desk-0003' }),
        makeSessionRow({ workstationId: 'ws-desk-0004' }),
      ];

      const result = await service.login(
        'sysadmin',
        PASSWORD,
        undefined,
        'ws-admin-999',
      );
      expect(result.accessToken).toBe('jwt-token');
    },
  );

  it('restricts listActiveWorkstations and revokeWorkstationSession to ADMIN/SUPER_ADMIN scoped to active branch', async () => {
    const nurseActor: JwtPayload = {
      sid: randomUUID(),
      branchVersion: 0,
      authVersion: 0,
      sub: 10,
      username: 'nurse1',
      roles: ['NURSE'],
      hospitalId: 1,
      permissions: [],
    };
    await expect(
      service.listActiveWorkstations(nurseActor),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.revokeWorkstationSession(nurseActor, randomUUID()),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const adminActor: JwtPayload = {
      ...nurseActor,
      sub: 1,
      username: 'admin',
      roles: ['ADMIN'],
    };
    activeSessions = [
      makeSessionRow({ workstationId: 'ws-desk-0001', roleName: 'NURSE' }),
      makeSessionRow({ workstationId: 'ws-desk-0001', roleName: 'CASHIER' }),
      makeSessionRow({ workstationId: 'ws-admin-0001', roleName: 'ADMIN' }),
    ];

    const list = await service.listActiveWorkstations(adminActor);
    expect(list.activeCount).toBe(1); // deduplicated by workstationId and excludes ADMIN
    expect(list.limit).toBe(2);
    expect(list.burstLimit).toBe(4);
    const findManyCall = mockPrisma.staffSession.findMany.mock.calls[0] as [
      { where: { activeBranchId: number } },
    ];
    expect(findManyCall[0].where.activeBranchId).toBe(1);

    // Revoking unknown session in another branch fails
    mockPrisma.staffSession.findFirst.mockResolvedValue(null);
    await expect(
      service.revokeWorkstationSession(adminActor, randomUUID()),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Revoking existing session in active branch succeeds
    const targetId = randomUUID();
    mockPrisma.staffSession.findFirst.mockResolvedValue({
      id: targetId,
      userId: 10,
    });
    await service.revokeWorkstationSession(adminActor, targetId);
    expect(mockPrisma.staffSession.findFirst).toHaveBeenCalledWith({
      where: { id: targetId, activeBranchId: 1 },
      select: { id: true, userId: true },
    });
    const revokeUpdateCall = mockPrisma.staffSession.updateMany.mock
      .calls[0] as [
      {
        where: { id: string; userId: number; revokedAt: null };
        data: { revokedAt: Date };
      },
    ];
    expect(revokeUpdateCall[0].where).toEqual({
      id: targetId,
      userId: 10,
      revokedAt: null,
    });
    expect(revokeUpdateCall[0].data.revokedAt).toBeInstanceOf(Date);
    expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 10, sessionId: targetId, revoked: false },
      data: { revoked: true },
    });
  });
});
