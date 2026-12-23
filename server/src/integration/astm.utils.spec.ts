import {
  ASTM_ETB,
  ASTM_ETX,
  ASTM_STX,
  buildAstmFrames,
  buildAstmOrderMessage,
  computeAstmChecksum,
  parseAstmMessage,
  verifyAstmFrame,
} from './astm.utils';

describe('ASTM E1381 / E1394 protocol utilities', () => {
  it('computes checksum and verifies valid single & corrupt frames', () => {
    const body = `1H|\\^&|||MINDRAY^BC5000|||||SARAYA||P|1|20261223120000\r${String.fromCharCode(ASTM_ETX)}`;
    const cs = computeAstmChecksum(body);
    const frame = Buffer.concat([
      Buffer.from([ASTM_STX]),
      Buffer.from(body, 'utf8'),
      Buffer.from(`${cs}\r\n`, 'ascii'),
    ]);

    const ok = verifyAstmFrame(frame);
    expect(ok.valid).toBe(true);
    expect(ok.frameNumber).toBe(1);
    expect(ok.isIntermediate).toBe(false);
    expect(ok.payload).toContain('MINDRAY^BC5000');

    const bad = Buffer.from(frame);
    bad[bad.length - 4] = bad[bad.length - 4] === 0x30 ? 0x31 : 0x30;
    const rejected = verifyAstmFrame(bad);
    expect(rejected.valid).toBe(false);
    expect(rejected.error).toContain('Checksum mismatch');
  });

  it('chunks long records into rolling ETB/ETX frames that verify cleanly', () => {
    const longRecord = `R|1|^^^CBC|${'A'.repeat(520)}|g/dL|12-16|N`;
    const frames = buildAstmFrames(
      ['H|\\^&|||SARAYA', longRecord, 'L|1|N'],
      120,
    );

    expect(frames.length).toBeGreaterThan(4);
    let reassembled = '';
    const verifiedFlags: boolean[] = [];

    for (const f of frames) {
      const check = verifyAstmFrame(f);
      expect(check.valid).toBe(true);
      verifiedFlags.push(check.isIntermediate);
      reassembled += check.payload;
    }

    expect(verifiedFlags.some((flag) => flag)).toBe(true);
    expect(frames[1][frames[1].length - 5]).toBe(ASTM_ETB);
    expect(reassembled).toContain(longRecord);
  });

  it('parses Mindray/Cobas style ASTM E1394 result payloads with specimen barcodes', () => {
    const raw = [
      'H|\\^&|||COBAS6000^ROCHE|||||SARAYA||P|1|20261223123000',
      'P|1|MRN-2026-009|||Ali^Hassan||19900101|M',
      'O|1|SP-2026-0001^1|42|^^^GLU\\^^^WBC|R',
      'R|1|^^^GLU|180.5|mg/dL|70-110|H||F',
      'R|2|^^^WBC|6.4|10^3/uL|4.0-10.0|N||F',
      'L|1|N',
    ].join('\r');

    const parsed = parseAstmMessage(raw);
    expect(parsed.senderName).toBe('COBAS6000');
    expect(parsed.patientMrn).toBe('MRN-2026-009');
    expect(parsed.orders).toHaveLength(1);
    expect(parsed.orders[0].specimenId).toBe('SP-2026-0001');
    expect(parsed.orders[0].fillerOrderId).toBe('42');
    expect(parsed.orders[0].results).toEqual([
      {
        code: 'GLU',
        value: '180.5',
        unit: 'mg/dL',
        range: '70-110',
        flag: 'H',
      },
      {
        code: 'WBC',
        value: '6.4',
        unit: '10^3/uL',
        range: '4.0-10.0',
        flag: 'N',
      },
    ]);
  });

  it('builds outbound ASTM E1394 order message with specimen barcode and tests', () => {
    const msg = buildAstmOrderMessage({
      receiverName: 'SYSMEX-XN',
      patientMrn: 'MRN-77',
      patientName: 'سالم علي',
      dobYyyyMmDd: '19880512',
      gender: 'MALE',
      specimenBarcode: 'SP-9911',
      orderId: 55,
      tests: [{ code: 'CBC' }, { code: 'HGB' }],
    });

    const parsed = parseAstmMessage(msg);
    expect(parsed.senderName).toBe('SARAYA');
    expect(parsed.patientMrn).toBe('MRN-77');
    expect(parsed.orders[0].specimenId).toBe('SP-9911');
    expect(parsed.orders[0].fillerOrderId).toBe('55');
    expect(msg).toContain('^^^CBC\\^^^HGB');
    expect(msg.endsWith('L|1|N')).toBe(true);
  });
});
