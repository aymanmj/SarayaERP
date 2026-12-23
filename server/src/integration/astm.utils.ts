// server/src/integration/astm.utils.ts
// ASTM E1381 (Low-Level TCP Framing) & E1394 (High-Level LIS Message Format)

export const ASTM_ENQ = 0x05;
export const ASTM_ACK = 0x06;
export const ASTM_NAK = 0x15;
export const ASTM_STX = 0x02;
export const ASTM_ETX = 0x03;
export const ASTM_ETB = 0x17;
export const ASTM_EOT = 0x04;
export const ASTM_CR = 0x0d;
export const ASTM_LF = 0x0a;

export interface AstmFrameVerification {
  valid: boolean;
  frameNumber: number;
  payload: string;
  isIntermediate: boolean;
  error?: string;
}

export interface AstmResultEntry {
  code: string;
  value: string;
  unit: string;
  range: string;
  flag: string;
}

export interface AstmOrderEntry {
  specimenId: string;
  fillerOrderId: string;
  results: AstmResultEntry[];
}

export interface ParsedAstmMessage {
  senderName: string;
  patientMrn: string;
  orders: AstmOrderEntry[];
}

export interface BuildAstmOrderInput {
  senderName?: string;
  receiverName: string;
  patientMrn: string;
  patientName: string;
  dobYyyyMmDd?: string;
  gender?: string;
  specimenBarcode?: string | null;
  orderId: number;
  tests: Array<{ code: string; name?: string }>;
}

/**
 * Computes ASTM E1381 checksum: sum of bytes mod 256 as 2 uppercase hex digits.
 * Input must be `[frameNumber][payload][ETX|ETB]` (excluding leading STX and trailing CS+CRLF).
 */
export function computeAstmChecksum(frameContent: string | Buffer): string {
  const buf = Buffer.isBuffer(frameContent)
    ? frameContent
    : Buffer.from(frameContent, 'latin1');
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    sum = (sum + buf[i]) & 0xff;
  }
  return sum.toString(16).toUpperCase().padStart(2, '0');
}

/**
 * Verifies a single ASTM E1381 frame:
 * `<STX><FN><TEXT><ETX|ETB><C1><C2><CR><LF>`
 */
export function verifyAstmFrame(raw: Buffer | string): AstmFrameVerification {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'latin1');
  if (buf.length < 7) {
    return {
      valid: false,
      frameNumber: -1,
      payload: '',
      isIntermediate: false,
      error: 'Frame too short',
    };
  }
  if (buf[0] !== ASTM_STX) {
    return {
      valid: false,
      frameNumber: -1,
      payload: '',
      isIntermediate: false,
      error: 'Missing leading STX',
    };
  }
  if (buf[buf.length - 2] !== ASTM_CR || buf[buf.length - 1] !== ASTM_LF) {
    return {
      valid: false,
      frameNumber: -1,
      payload: '',
      isIntermediate: false,
      error: 'Missing trailing CRLF',
    };
  }

  const fnChar = String.fromCharCode(buf[1]);
  if (!/^[0-7]$/.test(fnChar)) {
    return {
      valid: false,
      frameNumber: -1,
      payload: '',
      isIntermediate: false,
      error: `Invalid frame number: ${fnChar}`,
    };
  }

  const terminator = buf[buf.length - 5];
  if (terminator !== ASTM_ETX && terminator !== ASTM_ETB) {
    return {
      valid: false,
      frameNumber: Number(fnChar),
      payload: '',
      isIntermediate: false,
      error: 'Missing ETX/ETB terminator',
    };
  }

  const providedChecksum = buf
    .subarray(buf.length - 4, buf.length - 2)
    .toString('ascii')
    .toUpperCase();
  const contentForChecksum = buf.subarray(1, buf.length - 4);
  const expectedChecksum = computeAstmChecksum(contentForChecksum);
  if (providedChecksum !== expectedChecksum) {
    return {
      valid: false,
      frameNumber: Number(fnChar),
      payload: '',
      isIntermediate: terminator === ASTM_ETB,
      error: `Checksum mismatch (expected ${expectedChecksum}, got ${providedChecksum})`,
    };
  }

  const payload = buf.subarray(2, buf.length - 5).toString('utf8');
  return {
    valid: true,
    frameNumber: Number(fnChar),
    payload,
    isIntermediate: terminator === ASTM_ETB,
  };
}

/**
 * Encodes ASTM E1394 records into ASTM E1381 TCP frames with rolling frame numbers (1..7, 0..7).
 */
export function buildAstmFrames(
  records: string[],
  maxChunkSize = 240,
): Buffer[] {
  const frames: Buffer[] = [];
  let frameNo = 1;
  const safeChunkSize = Math.max(16, maxChunkSize);

  for (const record of records) {
    const clean = record.replace(/[\r\n]+$/, '');
    const withCr = `${clean}\r`;
    let offset = 0;

    while (offset < withCr.length) {
      const remaining = withCr.length - offset;
      const isIntermediate = remaining > safeChunkSize;
      const chunk = withCr.slice(
        offset,
        isIntermediate ? offset + safeChunkSize : withCr.length,
      );
      offset += chunk.length;

      const terminator = String.fromCharCode(
        isIntermediate ? ASTM_ETB : ASTM_ETX,
      );
      const body = `${frameNo}${chunk}${terminator}`;
      const checksum = computeAstmChecksum(body);
      const frame = Buffer.concat([
        Buffer.from([ASTM_STX]),
        Buffer.from(body, 'utf8'),
        Buffer.from(`${checksum}\r\n`, 'ascii'),
      ]);
      frames.push(frame);
      frameNo = (frameNo + 1) % 8;
    }
  }

  return frames;
}

function firstComponent(value?: string): string {
  return (value ?? '').split('^')[0].trim();
}

function extractUniversalTestCode(rawTestId?: string): string {
  if (!rawTestId) return '';
  const components = rawTestId.split('^').map((c) => c.trim());
  // ASTM E1394 standard Universal Test ID puts analyzer test code in the 4th component (^^^CODE)
  if (components[3]) return components[3];
  for (let i = components.length - 1; i >= 0; i--) {
    if (components[i]) return components[i];
  }
  return '';
}

/**
 * Parses ASTM E1394 record payloads (H, P, O, R, L) received from analyzers
 * such as Mindray, Sysmex, Roche Cobas, Dirui, and Erba.
 */
export function parseAstmMessage(rawMessage: string): ParsedAstmMessage {
  const lines = rawMessage
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean);

  let senderName = '';
  let patientMrn = '';
  const orders: AstmOrderEntry[] = [];
  let currentOrder: AstmOrderEntry | null = null;

  for (const line of lines) {
    const fields = line.split('|');
    const recordTag = (fields[0] ?? '').replace(/^\d+/, '').toUpperCase();

    if (recordTag === 'H') {
      senderName = firstComponent(fields[4]);
    } else if (recordTag === 'P') {
      patientMrn = firstComponent(fields[2]) || firstComponent(fields[3]);
    } else if (recordTag === 'O') {
      currentOrder = {
        specimenId: firstComponent(fields[2]),
        fillerOrderId: firstComponent(fields[3]),
        results: [],
      };
      orders.push(currentOrder);
    } else if (recordTag === 'R') {
      const code = extractUniversalTestCode(fields[2]);
      const value = (fields[3] ?? '').trim();
      const unit = (fields[4] ?? '').trim();
      const range = (fields[5] ?? '').trim();
      const flag = (fields[6] ?? '').trim();

      if (!currentOrder) {
        currentOrder = { specimenId: '', fillerOrderId: '', results: [] };
        orders.push(currentOrder);
      }
      if (code || value) {
        currentOrder.results.push({ code, value, unit, range, flag });
      }
    }
  }

  return { senderName, patientMrn, orders };
}

function astmTimestamp(date = new Date()): string {
  return date
    .toISOString()
    .replace(/[-T:.Z]/g, '')
    .slice(0, 14);
}

/**
 * Builds an outbound ASTM E1394 order message (`H|P|O|L`) joined by CR (`\r`).
 */
export function buildAstmOrderMessage(input: BuildAstmOrderInput): string {
  const sender = input.senderName ?? 'SARAYA^LIS';
  const ts = astmTimestamp();
  const h = `H|\\^&|||${sender}|||||${input.receiverName}||P|1|${ts}`;

  const genderCode =
    input.gender === 'MALE' ? 'M' : input.gender === 'FEMALE' ? 'F' : 'U';
  const safeName = input.patientName.replace(/[\r\n|^\\&]/g, ' ').trim();
  const p = `P|1|${input.patientMrn}|||${safeName}||${input.dobYyyyMmDd ?? ''}|${genderCode}`;

  const specimenId = (input.specimenBarcode || String(input.orderId)).trim();
  const testIds = input.tests.map((t) => `^^^${t.code}`).join('\\');
  const o = `O|1|${specimenId}|${input.orderId}|${testIds}|R|${ts}|||||||||`;

  const l = 'L|1|N';
  return [h, p, o, l].join('\r');
}
