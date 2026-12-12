import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { validateNationalDecision } from './national-preauth-lines';

describe('National service decision verification', () => {
  const lines = ['A', 'B'].map((serviceCode, i) => ({
    preAuthorizationId: 7,
    sequence: i + 1,
    serviceCode,
    requestedAmount: new Prisma.Decimal('2.005'),
    approvedAmount: null,
  }));
  const serviceLines = lines.map((line, i) => ({
    sequence: line.sequence,
    serviceCode: line.serviceCode,
    requestedAmount: '2.005',
    approvedAmount: i ? '0.000' : '1.005',
  }));
  const payload = { serviceLines, approvedAmount: '1.005' };
  const verify = (input: Record<string, unknown>) =>
    validateNationalDecision(lines, input, 'PARTIALLY_APPROVED');
  it('matches by sequence when the signed list arrives in a different order', () => {
    expect(
      verify({ ...payload, serviceLines: [...serviceLines].reverse() }),
    ).toEqual([
      { sequence: 1, approvedAmount: '1.005' },
      { sequence: 2, approvedAmount: '0.000' },
    ]);
  });
  it.each([
    { approvedAmount: '1.006' },
    { serviceLines: [] },
    { serviceLines: [serviceLines[0], serviceLines[0]] },
    ...[
      { requestedAmount: '2.004' },
      { approvedAmount: '1.0051' },
      { approvedAmount: '2.006' },
      { serviceCode: 'X' },
    ].map((change) => ({
      serviceLines: [{ ...serviceLines[0], ...change }, serviceLines[1]],
    })),
  ])('rejects mismatched or imprecise decisions %#', (change) => {
    expect(() => verify({ ...payload, ...change })).toThrow(
      BadRequestException,
    );
  });
  it('rejects a changed allocation on replay even if the total is unchanged', () => {
    const saved = lines.map((l, i) => ({
      ...l,
      approvedAmount: new Prisma.Decimal(i ? '1.005' : '0.000'),
    }));
    expect(() =>
      validateNationalDecision(saved, payload, 'PARTIALLY_APPROVED'),
    ).toThrow(ConflictException);
  });
  it('requires the status to match the total', () => {
    expect(() => validateNationalDecision(lines, payload, 'APPROVED')).toThrow(
      BadRequestException,
    );
  });
});
