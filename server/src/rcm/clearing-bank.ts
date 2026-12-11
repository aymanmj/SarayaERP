import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const clearingBankScope = (hospitalId: number) =>
  ({
    hospitalId,
    isActive: true,
    account: { hospitalId, isActive: true, type: 'ASSET' },
    currency: { hospitalId, isActive: true, code: 'LYD', decimalPlaces: 3 },
  }) satisfies Prisma.BankAccountWhereInput;

export function maskedAccountNumber(value: string | null) {
  return value && value.length > 4 ? '••••' + value.slice(-4) : '••••';
}

export async function requireStatementAccount(
  tx: Prisma.TransactionClient,
  hospitalId: number,
  ledgerAccountId: number,
  line: {
    bankAccountId: number;
    ledgerAccountId: number;
    accountNumber: string | null;
  },
) {
  if (
    line.ledgerAccountId !== ledgerAccountId ||
    !line.accountNumber ||
    !(await tx.bankAccount.findFirst({
      where: {
        ...clearingBankScope(hospitalId),
        id: line.bankAccountId,
        accountId: ledgerAccountId,
        accountNumber: line.accountNumber,
      },
      select: { id: true },
    }))
  ) {
    throw new ConflictException(
      'حساب كشف البنك غير نشط أو لا يطابق حساب القيد المحاسبي',
    );
  }
}
