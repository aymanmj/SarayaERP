import {
  buildCryoStrawLabelZpl,
  buildPatientWristbandZpl,
  buildPharmacyLabelZpl,
  buildSpecimenLabelZpl,
  sanitizeZplField,
} from './zpl-label.util';

describe('ZPL-II label builders & sanitization', () => {
  it('strips ZPL control characters to prevent command injection', () => {
    const safe = sanitizeZplField('Ali^XZ~JA^XA\r\nPatient');
    expect(safe).not.toContain('^');
    expect(safe).not.toContain('~');
    expect(safe).not.toContain('\r');
    expect(safe).not.toContain('\n');
    expect(safe).toBe('Ali XZ JA XA Patient');
  });

  it('generates valid 50x25mm lab specimen tube ZPL with Code128 barcode', () => {
    const zpl = buildSpecimenLabelZpl({
      hospitalName: 'Saraya Hospital',
      patientName: 'سالم علي',
      mrn: 'MRN-2026-10',
      barcode: 'SP-2026-991',
      specimenType: 'BLOOD_EDTA',
      testName: 'CBC',
      collectedAt: '2026-12-23 14:00',
    });

    expect(zpl.startsWith('^XA')).toBe(true);
    expect(zpl.endsWith('^XZ')).toBe(true);
    expect(zpl).toContain('^CI28');
    expect(zpl).toContain('^PW400');
    expect(zpl).toContain('^BCN,54,Y,N,N^FDSP-2026-991^FS');
    expect(zpl).toContain('MRN-2026-10');
  });

  it('generates patient wristband ZPL with allergy alert box and barcode/QR', () => {
    const withAllergy = buildPatientWristbandZpl({
      hospitalName: 'Saraya Hospital',
      patientName: 'Fatima Omar',
      mrn: 'MRN-55',
      dob: '1992-03-11',
      gender: 'FEMALE',
      allergyAlert: 'Penicillin (SEVERE)',
    });
    expect(withAllergy).toContain('ALLERGY: Penicillin (SEVERE)');
    expect(withAllergy).toContain('^BQN,2,4^FDQA,MRN-55^FS');

    const withoutAllergy = buildPatientWristbandZpl({
      hospitalName: 'Saraya Hospital',
      patientName: 'Omar Ali',
      mrn: 'MRN-56',
    });
    expect(withoutAllergy).toContain('ALLERGY: NONE RECORDED');
  });

  it('generates valid 60x40mm pharmacy medication label ZPL', () => {
    const zpl = buildPharmacyLabelZpl({
      hospitalName: 'Saraya Hospital',
      patientName: 'Khalid Salem',
      mrn: 'MRN-100',
      drugName: 'Amoxicillin',
      strength: '500mg',
      dose: '1 Capsule',
      route: 'ORAL',
      frequency: 'TID',
      durationDays: 7,
      quantity: 21,
      notes: 'After meals',
      rxCode: 'RX-12-44',
      issuedDate: '2026-12-23',
    });

    expect(zpl.startsWith('^XA')).toBe(true);
    expect(zpl.endsWith('^XZ')).toBe(true);
    expect(zpl).toContain('^PW480');
    expect(zpl).toContain('Amoxicillin 500mg');
    expect(zpl).toContain('^BCN,56,Y,N,N^FDRX-12-44^FS');
    expect(zpl).toContain('After meals');
  });

  it('generates valid 40x15mm cryo straw label ZPL with barcode and QR', () => {
    const zpl = buildCryoStrawLabelZpl({
      hospitalName: 'Saraya IVF',
      patientName: 'Layla Salem',
      mrn: 'MRN-F-9',
      barcodeCode: 'CRYO-1-42',
      itemType: 'EMBRYO_D5',
      tankCode: 'TANK-01',
      canisterCode: 'CAN-A',
      caneCode: 'C1',
      gobletColor: 'Blue',
      freezeDate: '2027-01-01',
    });
    expect(zpl.startsWith('^XA')).toBe(true);
    expect(zpl.endsWith('^XZ')).toBe(true);
    expect(zpl).toContain('^PW320');
    expect(zpl).toContain('^FDCRYO-1-42^FS');
    expect(zpl).toContain('^BQN,2,3^FDQA,CRYO-1-42^FS');
    expect(zpl).toContain('TANK-01/CAN-A/C1/Blue');
  });
});
