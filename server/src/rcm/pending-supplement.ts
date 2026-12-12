import { Prisma } from '@prisma/client';

export const pendingSupplement = {
  originalDisbursementNumber: { not: null },
  OR: [
    { decidedAt: null },
    {
      approvedDelta: { gt: '0' },
      OR: [
        { supplement: null },
        { supplement: { era: { status: { not: 'RECONCILED' } } } },
      ],
    },
  ],
} satisfies Prisma.NationalClaimAppealWhereInput;
