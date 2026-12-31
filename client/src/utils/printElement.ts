// client/src/utils/printElement.ts
// Isolated hidden-iframe A4 RTL print engine immune to active app themes (clinical-emerald / dark / light).

function escapeHtml(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Strips any leading "فقط " from tafqeetArabic output so UI labels can safely
 * prefix "فقط وقدره: " without duplicating the word "فقط".
 */
export function normalizeTafqeetPhrase(phrase: string): string {
  return String(phrase ?? "")
    .trim()
    .replace(/^فقط\s+/, "");
}

/**
 * Prints the innerHTML of an isolated light-paper document inside a hidden iframe.
 * Because the iframe <html> element has NO `data-theme` attribute, global theme
 * neutral-inversion CSS rules never bleed into printed pages or PDF exports.
 */
export function printElement(
  element: HTMLElement | null,
  title: string = "وثيقة رسمية — نظام السرايا الطبي",
  orientation: "portrait" | "landscape" = "portrait",
): void {
  if (!element) {
    return;
  }

  const existing = document.getElementById("saraya-print-iframe");
  if (existing) {
    existing.remove();
  }

  const iframe = document.createElement("iframe");
  iframe.id = "saraya-print-iframe";
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.visibility = "hidden";

  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  const doc = win?.document;
  if (!win || !doc) {
    iframe.remove();
    window.print();
    return;
  }

  // Copy only @font-face declarations so bundled Cairo/Tajawal fonts load offline
  // without pulling theme variable inversions into the isolated print document.
  const fontFaceRules: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = sheet.cssRules;
      if (!rules) continue;
      for (const rule of Array.from(rules)) {
        if (rule.cssText.startsWith("@font-face")) {
          fontFaceRules.push(rule.cssText);
        }
      }
    } catch {
      // Ignore cross-origin stylesheets
    }
  }

  doc.open();
  doc.write(`<!DOCTYPE html>
<html dir="rtl" lang="ar">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    <style>
      ${fontFaceRules.join("\n")}
      @page {
        size: A4 ${orientation};
        margin: ${orientation === "landscape" ? "8mm 9mm" : "10mm 11mm"};
      }
      * {
        box-sizing: border-box;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
        color-adjust: exact !important;
      }
      html, body {
        margin: 0;
        padding: 0;
        background: #ffffff !important;
        color: #1e293b !important;
        font-family: 'Cairo', 'Tajawal', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        font-size: 11.5px;
        line-height: 1.45;
        direction: rtl;
        -webkit-font-smoothing: antialiased;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        page-break-inside: auto;
      }
      thead {
        display: table-header-group;
      }
      tfoot {
        display: table-footer-group;
      }
      tr {
        page-break-inside: avoid;
        page-break-after: auto;
      }
      th, td {
        font-variant-numeric: tabular-nums;
      }
      .no-print {
        display: none !important;
      }
    </style>
  </head>
  <body>
    ${element.innerHTML}
  </body>
</html>`);
  doc.close();

  const cleanup = () => {
    setTimeout(() => {
      if (document.body.contains(iframe)) {
        iframe.remove();
      }
    }, 1000);
  };

  win.onafterprint = cleanup;

  setTimeout(() => {
    try {
      win.focus();
      win.print();
    } catch {
      window.print();
    } finally {
      setTimeout(() => {
        if (document.body.contains(iframe)) {
          iframe.remove();
        }
      }, 60_000);
    }
  }, 180);
}
