/**
 * Builds an RFC 5987 Content-Disposition header value with a printable ASCII
 * fallback so Unicode/Arabic filenames never trigger Node HTTP invalid-header errors.
 */
function stripControlAndSeparators(input: string): string {
  let out = '';
  for (const ch of input) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      code < 0x20 ||
      code === 0x7f ||
      ch === '/' ||
      ch === '\\' ||
      ch === '"' ||
      ch === ';'
    ) {
      out += '_';
    } else {
      out += ch;
    }
  }
  return out.trim();
}

function toPrintableAscii(input: string): string {
  let out = '';
  for (const ch of input) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      code >= 0x20 &&
      code <= 0x7e &&
      ch !== '"' &&
      ch !== '\\' &&
      ch !== ';'
    ) {
      out += ch;
    } else {
      out += '_';
    }
  }
  return out.replace(/_+/g, '_').replace(/^_+|_+$/g, '');
}

function repairMulterLatin1Filename(input: string): string {
  let hasExtendedLatin = false;
  for (const ch of input) {
    const code = ch.codePointAt(0) ?? 0;
    if (code > 0xff) {
      return input;
    }
    if (code >= 0x80) {
      hasExtendedLatin = true;
    }
  }
  if (!hasExtendedLatin) {
    return input;
  }
  const decoded = Buffer.from(input, 'latin1').toString('utf8');
  if (decoded.includes('\uFFFD')) {
    return input;
  }
  return decoded;
}

export function buildContentDisposition(
  disposition: 'attachment' | 'inline',
  originalName?: string | null,
  fallbackName = 'document',
): string {
  const safeFallback = toPrintableAscii(fallbackName) || 'document';
  const raw =
    typeof originalName === 'string'
      ? repairMulterLatin1Filename(originalName.trim())
      : '';
  const cleaned = stripControlAndSeparators(raw) || safeFallback;

  const asciiCandidate = toPrintableAscii(cleaned);
  const safeAscii =
    asciiCandidate &&
    /[A-Za-z0-9]/.test(asciiCandidate) &&
    !asciiCandidate.startsWith('.')
      ? asciiCandidate
      : safeFallback;

  const rfc5987Encoded = encodeURIComponent(cleaned).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return `${disposition}; filename="${safeAscii}"; filename*=UTF-8''${rfc5987Encoded}`;
}
