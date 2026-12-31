// src/payroll/payroll-regulatory.util.spec.ts
import {
  evaluateMedicalRegulatoryHold,
  isMedicalOrAlliedStaff,
} from './payroll-regulatory.util';

describe('Payroll Regulatory Holds (Medical Credentials)', () => {
  const checkDate = new Date('2026-11-30T23:59:59.999Z');

  it('skips administrative and support staff', () => {
    expect(
      isMedicalOrAlliedStaff({
        staffCategory: 'ADMINISTRATIVE',
        isDoctor: false,
      }),
    ).toBe(false);
    expect(
      evaluateMedicalRegulatoryHold(
        { staffCategory: 'ADMINISTRATIVE', isDoctor: false },
        [],
        checkDate,
      ),
    ).toEqual({ isHold: false, holdReason: null });
  });

  it('holds medical staff missing practice license or health certificate', () => {
    const missingLic = evaluateMedicalRegulatoryHold(
      { staffCategory: 'MEDICAL', isDoctor: true },
      [],
      checkDate,
    );
    expect(missingLic.isHold).toBe(true);
    expect(missingLic.holdReason).toContain('مزاولة');

    const missingHealth = evaluateMedicalRegulatoryHold(
      { staffCategory: 'NURSING', isDoctor: false },
      [
        {
          credentialType: 'PRACTICE_LICENSE',
          title: 'إذن مزاولة',
          expiryDate: new Date('2027-06-01T00:00:00.000Z'),
          status: 'ACTIVE',
        },
      ],
      checkDate,
    );
    expect(missingHealth.isHold).toBe(true);
    expect(missingHealth.holdReason).toContain('الشهادة الصحية');
  });

  it('holds expired or suspended credentials and passes valid renewed credentials', () => {
    const expired = evaluateMedicalRegulatoryHold(
      { staffCategory: 'PHARMACY', isDoctor: false },
      [
        {
          credentialType: 'PRACTICE_LICENSE',
          title: 'إذن مزاولة صيدلي',
          expiryDate: new Date('2026-10-01T00:00:00.000Z'),
          status: 'ACTIVE',
        },
        {
          credentialType: 'HEALTH_CERTIFICATE',
          title: 'شهادة صحية',
          expiryDate: new Date('2027-01-01T00:00:00.000Z'),
          status: 'ACTIVE',
        },
      ],
      checkDate,
    );
    expect(expired.isHold).toBe(true);
    expect(expired.holdReason).toContain('2026-10-01');

    const valid = evaluateMedicalRegulatoryHold(
      { staffCategory: 'PHARMACY', isDoctor: false },
      [
        {
          credentialType: 'PRACTICE_LICENSE',
          title: 'إذن مزاولة صيدلي',
          expiryDate: new Date('2027-10-01T00:00:00.000Z'),
          status: 'ACTIVE',
        },
        {
          credentialType: 'HEALTH_CERTIFICATE',
          title: 'شهادة صحية',
          expiryDate: new Date('2027-01-01T00:00:00.000Z'),
          status: 'ACTIVE',
        },
      ],
      checkDate,
    );
    expect(valid).toEqual({ isHold: false, holdReason: null });
  });
});
