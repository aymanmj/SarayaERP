import { buildContentDisposition } from './content-disposition.util';

describe('content-disposition.util (CAP12 RFC 5987)', () => {
  it('encodes Arabic Unicode filenames cleanly with printable ASCII fallback', () => {
    const header = buildContentDisposition(
      'attachment',
      'ترخيص_مزاولة_2026.pdf',
      'credential-12',
    );
    expect(header).toContain('attachment; filename="');
    expect(header).toContain("filename*=UTF-8''");
    expect(header).toContain(encodeURIComponent('ترخيص_مزاولة_2026.pdf'));
    // Ensure ASCII fallback portion has no non-ASCII characters (valid HTTP header)
    const fallbackMatch = /filename="([^"]+)"/.exec(header);
    expect(fallbackMatch).not.toBeNull();
    expect([...fallbackMatch![1]].every((c) => c.charCodeAt(0) <= 0x7e)).toBe(
      true,
    );
  });

  it('strips control characters, quotes, and path separators from header values', () => {
    const header = buildContentDisposition(
      'inline',
      '../report\r\n"2026";test.pdf',
      'version-5',
    );
    expect(header.startsWith('inline; filename="')).toBe(true);
    expect(header).not.toContain('\r');
    expect(header).not.toContain('\n');
    expect(header).toContain("filename*=UTF-8''");
  });

  it('recovers UTF-8 Arabic filename decoded as latin1 by multipart uploads', () => {
    const mojibake = Buffer.from('عقد_عمل_عمر_2026.pdf', 'utf8').toString(
      'latin1',
    );
    const header = buildContentDisposition(
      'attachment',
      mojibake,
      'document-1',
    );
    expect(header).toContain(
      `filename*=UTF-8''${encodeURIComponent('عقد_عمل_عمر_2026.pdf')}`,
    );
  });

  it('uses fallback name when originalName is missing or whitespace', () => {
    const header = buildContentDisposition('attachment', '   ', 'document-77');
    expect(header).toBe(
      `attachment; filename="document-77"; filename*=UTF-8''document-77`,
    );
  });
});
