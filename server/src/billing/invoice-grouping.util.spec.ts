import { groupInvoiceCharges } from './invoice-grouping.util';

describe('groupInvoiceCharges', () => {
  it('groups charges by ServiceType in clinical priority order with Money totals', () => {
    const groups = groupInvoiceCharges([
      {
        id: 1,
        serviceItem: {
          name: 'Blood Cross Matching',
          code: 'LAB-1',
          type: 'LAB',
        },
        createdAt: '2026-03-29T10:09:00Z',
        quantity: 1,
        unitPrice: '40.0000',
        totalAmount: '40.000',
      },
      {
        id: 2,
        serviceItem: { name: 'CBC', code: 'LAB-2', type: 'LAB' },
        createdAt: '2026-03-29T17:16:00Z',
        quantity: 1,
        unitPrice: '15.0000',
        totalAmount: '15.000',
      },
      {
        id: 3,
        serviceItem: {
          name: 'Caesarean Section P1',
          code: 'SUR-1',
          type: 'SURGERY',
        },
        createdAt: '2026-03-29T18:00:00Z',
        quantity: 1,
        unitPrice: '904.5000',
        totalAmount: '904.500',
      },
      {
        id: 4,
        serviceItem: {
          name: 'Pharmacy Medicine',
          code: 'PHM-1',
          type: 'PHARMACY',
        },
        createdAt: '2026-03-29T09:46:00Z',
        quantity: 1,
        unitPrice: '50.0000',
        totalAmount: '50.000',
      },
      {
        id: 5,
        serviceItem: { name: 'إقامة غرفة زوجية', code: 'BED-1', type: 'BED' },
        createdAt: '2026-03-29T09:46:00Z',
        quantity: 1,
        unitPrice: '250.0000',
        totalAmount: '250.000',
      },
    ]);

    expect(groups.map((g) => g.type)).toEqual([
      'SURGERY',
      'BED',
      'PHARMACY',
      'LAB',
    ]);
    expect(groups[0].labelAr).toBe('عمليات جراحية');
    expect(groups[0].groupTotal).toBe('904.500');
    expect(groups[3].labelAr).toBe('تحاليل طبية');
    expect(groups[3].groupTotal).toBe('55.000');
    expect(groups[3].items).toHaveLength(2);
  });

  it('falls back unknown or missing types to OTHER', () => {
    const groups = groupInvoiceCharges([
      {
        id: 10,
        serviceItem: { name: 'فتح ملف إيواء', code: null, type: 'UNKNOWN_X' },
        quantity: 1,
        unitPrice: '15.0000',
        totalAmount: '15.000',
      },
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].type).toBe('OTHER');
    expect(groups[0].labelAr).toBe('خدمات أخرى');
    expect(groups[0].groupTotal).toBe('15.000');
  });
});
