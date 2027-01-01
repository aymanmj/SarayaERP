// server/src/integration/zpl-label.util.ts
// ZPL-II (Zebra Programming Language) label builders at 203 DPI (8 dots/mm)

export interface SpecimenLabelInput {
  hospitalName: string;
  patientName: string;
  mrn: string;
  barcode: string;
  specimenType: string;
  testName: string;
  collectedAt: string;
}

export interface PatientWristbandInput {
  hospitalName: string;
  patientName: string;
  mrn: string;
  dob?: string | null;
  gender?: string | null;
  allergyAlert?: string | null;
}

export interface PharmacyLabelInput {
  hospitalName: string;
  patientName: string;
  mrn: string;
  drugName: string;
  strength?: string | null;
  dose: string;
  route?: string | null;
  frequency: string;
  durationDays?: number | null;
  quantity?: number | null;
  notes?: string | null;
  rxCode: string;
  issuedDate: string;
}

/**
 * Strips ZPL command prefixes and control characters (`^`, `~`, CR/LF, ASCII controls)
 * to prevent ZPL command injection on thermal printers.
 */
export function sanitizeZplField(value?: string | null, maxLen = 64): string {
  if (!value) return '';
  const cleaned = value
    .replace(/[\^~]/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .split('')
    .filter((ch) => ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

/**
 * 50mm x 25mm lab specimen tube label (400 x 200 dots @ 203 DPI)
 */
export function buildSpecimenLabelZpl(input: SpecimenLabelInput): string {
  const hospital = sanitizeZplField(input.hospitalName, 36);
  const patient = sanitizeZplField(input.patientName, 34);
  const mrn = sanitizeZplField(input.mrn, 24);
  const barcode = sanitizeZplField(input.barcode, 32);
  const specType = sanitizeZplField(input.specimenType, 24);
  const testName = sanitizeZplField(input.testName, 30);
  const collected = sanitizeZplField(input.collectedAt, 22);

  return [
    '^XA',
    '^CI28',
    '^PW400',
    '^LL200',
    '^LH0,0',
    `^FO16,10^A0N,18,18^FD${hospital}^FS`,
    `^FO16,32^A0N,20,20^FD${patient}^FS`,
    `^FO16,56^A0N,16,16^FDMRN: ${mrn}  |  ${specType}^FS`,
    `^FO16,78^BY2,2,54^BCN,54,Y,N,N^FD${barcode}^FS`,
    `^FO16,158^A0N,16,16^FD${testName}^FS`,
    `^FO16,178^A0N,14,14^FD${collected}^FS`,
    '^XZ',
  ].join('\n');
}

/**
 * 250mm x 25mm patient wristband label (1000 x 200 dots printable area @ 203 DPI)
 */
export function buildPatientWristbandZpl(input: PatientWristbandInput): string {
  const hospital = sanitizeZplField(input.hospitalName, 44);
  const patient = sanitizeZplField(input.patientName, 42);
  const mrn = sanitizeZplField(input.mrn, 28);
  const dob = sanitizeZplField(input.dob ?? '', 18) || '-';
  const gender = sanitizeZplField(input.gender ?? '', 12) || '-';
  const allergy = sanitizeZplField(input.allergyAlert ?? '', 46);

  const lines = [
    '^XA',
    '^CI28',
    '^PW1000',
    '^LL200',
    '^LH0,0',
    `^FO24,14^A0N,20,20^FD${hospital}^FS`,
    `^FO24,42^A0N,28,28^FD${patient}^FS`,
    `^FO24,78^A0N,20,20^FDMRN: ${mrn}   DOB: ${dob}   SEX: ${gender}^FS`,
    allergy
      ? `^FO24,112^GB520,34,34^FS\n^FO34,119^A0N,20,20^FR^FDALLERGY: ${allergy}^FS`
      : '^FO24,114^A0N,18,18^FDALLERGY: NONE RECORDED^FS',
    `^FO24,158^A0N,16,16^FDSaraya Medical System^FS`,
    `^FO600,32^BY2,2,88^BCN,88,Y,N,N^FD${mrn}^FS`,
    `^FO860,26^BQN,2,4^FDQA,${mrn}^FS`,
    '^XZ',
  ];

  return lines.join('\n');
}

/**
 * 60mm x 40mm pharmacy dispensing medication label (480 x 320 dots @ 203 DPI)
 */
export function buildPharmacyLabelZpl(input: PharmacyLabelInput): string {
  const hospital = sanitizeZplField(input.hospitalName, 42);
  const patient = sanitizeZplField(input.patientName, 36);
  const mrn = sanitizeZplField(input.mrn, 24);
  const drugTitle = sanitizeZplField(
    [input.drugName, input.strength].filter(Boolean).join(' '),
    42,
  );
  const doseLine = sanitizeZplField(
    [input.dose, input.route, input.frequency].filter(Boolean).join(' | '),
    46,
  );
  const metaLine = sanitizeZplField(
    [
      input.durationDays ? `${input.durationDays} days` : '',
      input.quantity ? `Qty: ${input.quantity}` : '',
      input.issuedDate,
    ]
      .filter(Boolean)
      .join('  •  '),
    46,
  );
  const notes = sanitizeZplField(input.notes ?? '', 46);
  const rxCode = sanitizeZplField(input.rxCode, 28);

  const lines = [
    '^XA',
    '^CI28',
    '^PW480',
    '^LL320',
    '^LH0,0',
    `^FO16,12^A0N,20,20^FD${hospital}^FS`,
    '^FO16,38^GB448,2,2^FS',
    `^FO16,48^A0N,22,22^FD${patient}^FS`,
    `^FO16,76^A0N,18,18^FDMRN: ${mrn}^FS`,
    `^FO16,104^A0N,24,24^FD${drugTitle}^FS`,
    `^FO16,136^A0N,20,20^FD${doseLine}^FS`,
    `^FO16,164^A0N,18,18^FD${metaLine}^FS`,
    ...(notes ? [`^FO16,190^A0N,16,16^FDNote: ${notes}^FS`] : []),
    `^FO16,222^BY2,2,56^BCN,56,Y,N,N^FD${rxCode}^FS`,
    '^XZ',
  ];

  return lines.join('\n');
}

export interface CryoStrawLabelInput {
  hospitalName: string;
  patientName: string;
  mrn: string;
  barcodeCode: string;
  itemType: string;
  tankCode: string;
  canisterCode: string;
  caneCode?: string | null;
  gobletColor?: string | null;
  freezeDate: string;
}

/**
 * 40mm x 15mm cryogenic straw/cane label (320 x 120 dots @ 203 DPI)
 */
export function buildCryoStrawLabelZpl(input: CryoStrawLabelInput): string {
  const hospital = sanitizeZplField(input.hospitalName, 26);
  const patient = sanitizeZplField(input.patientName, 26);
  const mrn = sanitizeZplField(input.mrn, 18);
  const barcode = sanitizeZplField(input.barcodeCode, 30);
  const itemType = sanitizeZplField(input.itemType, 18);
  const loc = sanitizeZplField(
    [input.tankCode, input.canisterCode, input.caneCode, input.gobletColor]
      .filter(Boolean)
      .join('/'),
    28,
  );
  const freezeDate = sanitizeZplField(input.freezeDate, 12);

  return [
    '^XA',
    '^CI28',
    '^PW320',
    '^LL120',
    '^LH0,0',
    `^FO8,6^A0N,14,14^FD${hospital} | ${freezeDate}^FS`,
    `^FO8,22^A0N,16,16^FD${patient} (${mrn})^FS`,
    `^FO8,40^A0N,14,14^FD${itemType} | ${loc}^FS`,
    `^FO8,58^BY1,2,42^BCN,42,Y,N,N^FD${barcode}^FS`,
    `^FO242,40^BQN,2,3^FDQA,${barcode}^FS`,
    '^XZ',
  ].join('\n');
}
