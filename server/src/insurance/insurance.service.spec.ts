import { BadRequestException } from '@nestjs/common';
import { InvoiceStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PharmacyService } from '../pharmacy/pharmacy.service';
import { InsuranceService } from './insurance.service';

describe('InsuranceService — claims visibility & legacy null normalization', () => {
  it('queries both PENDING and null claimStatus (excluding CANCELLED) when filtering PENDING claims and normalizes output to PENDING', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 7,
        hospitalId: 1,
        patientId: 14,
        status: InvoiceStatus.PAID,
        totalAmount: '360.000',
        patientShare: '36.000',
        insuranceShare: '324.000',
        paidAmount: '36.000',
        insuranceProviderId: 3,
        claimStatus: null,
        createdAt: new Date('2026-12-11T06:30:00Z'),
        insuranceProvider: { id: 3, name: 'شركة ليبيا للتأمين' },
        patient: {
          id: 14,
          fullName: 'خالد عبد السلام الغرياني',
          mrn: 'MRN-2026-1004',
          insuranceMemberId: 'LIC-774501',
        },
        prepaidPrescription: null,
        claims: [],
        claimWithdrawal: null,
        adjustments: [],
        insuranceSettlementAllocations: [],
        insuranceClaimWriteOffs: [],
      },
    ]);

    const prismaMock = {
      invoice: { findMany },
    } as unknown as PrismaService;

    const service = new InsuranceService(prismaMock, {} as PharmacyService);

    const claims = await service.getClaims(1, { status: 'PENDING' });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          hospitalId: 1,
          insuranceShare: { gt: 0 },
          status: { not: InvoiceStatus.CANCELLED },
          AND: expect.arrayContaining([
            expect.objectContaining({
              OR: [{ claimStatus: 'PENDING' }, { claimStatus: null }],
            }),
          ]) as unknown[],
        }) as unknown,
      }),
    );

    expect(claims).toHaveLength(1);
    expect(claims[0].claimStatus).toBe('PENDING');
    expect(claims[0].settlementEffectiveShare).toBe('324.000');
  });

  it('blocks disabling an insurance provider when legacy claimStatus=null pending invoices exist', async () => {
    const count = jest.fn().mockResolvedValue(1);
    const prismaMock = {
      insuranceProvider: {
        findFirst: jest.fn().mockResolvedValue({ id: 3, hospitalId: 1 }),
      },
      invoice: { count },
    } as unknown as PrismaService;

    const service = new InsuranceService(prismaMock, {} as PharmacyService);

    await expect(service.softDeleteProvider(1, 3)).rejects.toThrow(
      BadRequestException,
    );
    expect(count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { claimStatus: { in: ['PENDING', 'SUBMITTED', 'PARTIALLY_PAID'] } },
            { claimStatus: null },
          ],
        }) as unknown,
      }),
    );
  });
});
