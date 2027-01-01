import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConsentFormType, Prisma } from '@prisma/client';

// One signed form per procedure. The conditional write serializes use and revocation.
export async function checkConsent(
  tx: Prisma.TransactionClient,
  hospitalId: number,
  patientId: number,
  formType: ConsentFormType,
  id?: number,
  encounterId?: number,
  consume = true,
) {
  if (!id) throw new BadRequestException('موافقة موقعة خاصة بالإجراء مطلوبة');
  const now = new Date();
  const where: Prisma.ConsentFormWhereInput = {
    id,
    hospitalId,
    patientId,
    formType,
    isDeleted: false,
    status: 'SIGNED',
    signedAt: { lte: now },
    signature: { not: null },
    signedByRef: { not: null },
    usedAt: null,
    AND: [
      { OR: [{ validUntil: null }, { validUntil: { gt: now } }] },
      {
        OR: [{ encounterId: null }, ...(encounterId ? [{ encounterId }] : [])],
      },
    ],
  };
  const form = await tx.consentForm.findFirst({
    where: { ...where, usedAt: undefined },
  });
  if (!form?.signature?.trim() || !form.signedByRef?.trim()) {
    throw new BadRequestException('الموافقة غير صالحة لهذا المريض أو الإجراء');
  }
  if (
    form.usedAt ||
    (consume &&
      (await tx.consentForm.updateMany({ where, data: { usedAt: now } }))
        .count !== 1)
  ) {
    throw new ConflictException(
      'سبق استخدام الموافقة أو تغيرت حالتها أثناء التنفيذ',
    );
  }
}
