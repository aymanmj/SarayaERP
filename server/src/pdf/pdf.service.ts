// src/pdf/pdf.service.ts

import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import * as puppeteer from 'puppeteer';
import * as handlebars from 'handlebars';
import * as fs from 'fs';
import * as path from 'path';
import * as QRCode from 'qrcode';

@Injectable()
export class PdfService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PdfService.name);
  private browser: puppeteer.Browser | null = null;
  private cachedCairoFontsCss: string | null = null;

  constructor() {
    this.registerHelpers();
  }

  private getCairoFontsCss(): string {
    if (this.cachedCairoFontsCss !== null) {
      return this.cachedCairoFontsCss;
    }

    const candidateDirs = [
      path.join(process.cwd(), 'src/pdf/fonts'),
      path.join(process.cwd(), 'dist/pdf/fonts'),
      path.join(__dirname, 'fonts'),
    ];
    const fontsDir = candidateDirs.find((dir) => fs.existsSync(dir));
    if (!fontsDir) {
      this.logger.warn(
        'Cairo PDF fonts directory not found; falling back to system fonts.',
      );
      this.cachedCairoFontsCss = '';
      return '';
    }

    const weights = [400, 500, 600, 700, 800];
    const rules: string[] = [];

    for (const weight of weights) {
      const arPath = path.join(fontsDir, `cairo-arabic-${weight}-normal.woff2`);
      const latPath = path.join(fontsDir, `cairo-latin-${weight}-normal.woff2`);

      if (fs.existsSync(arPath)) {
        const b64 = fs.readFileSync(arPath).toString('base64');
        rules.push(
          `@font-face{font-family:'Cairo';font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${b64}) format('woff2');unicode-range:U+0600-06FF,U+0750-077F,U+0870-089F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB1D-FB4F;}`,
        );
      }

      if (fs.existsSync(latPath)) {
        const b64 = fs.readFileSync(latPath).toString('base64');
        rules.push(
          `@font-face{font-family:'Cairo';font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${b64}) format('woff2');unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+FEFF,U+FFFD;}`,
        );
      }
    }

    this.cachedCairoFontsCss = rules.join('\n');
    return this.cachedCairoFontsCss;
  }

  // 1. تشغيل المتصفح مرة واحدة عند بدء تشغيل النظام
  async onModuleInit() {
    this.logger.log('🚀 Initializing PDF Service (Headless Chrome)...');
    await this.launchBrowser();
  }

  // 2. إغلاق المتصفح عند إيقاف النظام لتنظيف الموارد
  async onModuleDestroy() {
    if (this.browser) {
      await this.browser.close();
      this.logger.log('🛑 PDF Service stopped.');
    }
  }

  private resolveExecutablePath(): string | undefined {
    const candidates = [
      process.env.PUPPETEER_EXECUTABLE_PATH,
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      '/usr/bin/chromium',
      '/usr/bin/google-chrome',
    ].filter((p): p is string => Boolean(p && fs.existsSync(p)));

    return candidates[0];
  }

  private async launchBrowser() {
    try {
      const executablePath = this.resolveExecutablePath();
      this.browser = await puppeteer.launch({
        ...(executablePath ? { executablePath } : {}),
        headless: true, // الوضع الجديد
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage', // مهم جداً في بيئة Docker لتقليل استهلاك الذاكرة
          '--disable-gpu',
          '--no-first-run',
          '--no-zygote',
        ],
      });
      this.logger.log('✅ PDF Browser Instance Launched.');
    } catch (error) {
      this.logger.error('❌ Failed to launch browser', error);
    }
  }

  private registerHelpers() {
    handlebars.registerHelper('eq', (a, b) => a === b);
    handlebars.registerHelper('gt', (a, b) => Number(a) > Number(b));

    handlebars.registerHelper('formatCurrency', (val, currency = 'LYD') => {
      if (val === undefined || val === null) return '0.000';
      return (
        new Intl.NumberFormat('en-US', {
          style: 'decimal',
          minimumFractionDigits: 3,
          maximumFractionDigits: 3,
        }).format(Number(val)) +
        ' ' +
        currency
      );
    });

    handlebars.registerHelper('formatDate', (val: unknown) => {
      if (!val) return '-';
      const d =
        val instanceof Date
          ? val
          : typeof val === 'string' || typeof val === 'number'
            ? new Date(val)
            : new Date(NaN);
      if (isNaN(d.getTime())) return '-';
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${yyyy}/${mm}/${dd}`;
    });

    handlebars.registerHelper('formatDateTime', (val: unknown) => {
      if (!val) return '-';
      const d =
        val instanceof Date
          ? val
          : typeof val === 'string' || typeof val === 'number'
            ? new Date(val)
            : new Date(NaN);
      if (isNaN(d.getTime())) return '-';
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      const hh = String(d.getHours()).padStart(2, '0');
      const min = String(d.getMinutes()).padStart(2, '0');
      return `${yyyy}/${mm}/${dd} ${hh}:${min}`;
    });

    handlebars.registerHelper(
      'inc',
      (value: unknown) => parseInt(String(value), 10) + 1,
    );

    handlebars.registerHelper('formatMoney', (val) => {
      if (val === undefined || val === null) return '0.000';
      return new Intl.NumberFormat('en-US', {
        style: 'decimal',
        minimumFractionDigits: 3,
        maximumFractionDigits: 3,
      }).format(Number(val));
    });

    handlebars.registerHelper('toString', (val) => {
      if (val === null || val === undefined) return '';
      if (typeof val === 'object') return JSON.stringify(val);
      return String(val);
    });

    handlebars.registerHelper('toNumber', (val) => {
      if (val === null || val === undefined) return 0;
      return Number(val);
    });
  }

  /**
   * توليد QR Code بصيغة Base64
   */
  private async generateQRCode(text: string): Promise<string> {
    try {
      return await QRCode.toDataURL(text);
    } catch (err) {
      this.logger.error('Failed to generate QR', err);
      return '';
    }
  }

  /**
   * الدالة الرئيسية لتوليد PDF
   */
  async generatePdf(
    templateName: string,
    data: Record<string, unknown>,
  ): Promise<Buffer> {
    // إعادة تشغيل المتصفح إذا انهار لأي سبب
    if (!this.browser || !this.browser.isConnected()) {
      this.logger.warn('⚠️ Browser disconnected, relaunching...');
      await this.launchBrowser();
    }

    // 1. تجهيز البيانات والـ QR
    const qrContent = JSON.stringify({
      Hospital: data.hospitalName || 'Saraya Medical System',
      Date: data.invoiceDate || new Date().toISOString(),
      Ref: data.invoiceId || data.documentId,
      Total: data.netAmount || data.totalAmount,
    });

    const qrCodeImage = await this.generateQRCode(qrContent);
    const cairoFontsCss = this.getCairoFontsCss();

    // 2. قراءة القالب (Template)
    // تحسين مسار القوالب ليعمل في التطوير والإنتاج
    const templateFilename = `${templateName}.hbs`;
    const possiblePaths = [
      path.join(process.cwd(), 'src/pdf/templates', templateFilename), // Dev
      path.join(process.cwd(), 'dist/pdf/templates', templateFilename), // Prod
      path.join(__dirname, 'templates', templateFilename), // Fallback
    ];

    const templatePath = possiblePaths.find((p) => fs.existsSync(p));

    if (!templatePath) {
      this.logger.error(`Template not found: ${templateName}`);
      throw new Error(`Template ${templateName} not found`);
    }

    const templateHtml = fs.readFileSync(templatePath, 'utf8');
    const template = handlebars.compile(templateHtml);
    const finalHtml = template({
      ...data,
      qrCode: qrCodeImage,
      cairoFontsCss,
    });

    // 3. إنشاء صفحة جديدة داخل المتصفح المفتوح مسبقاً
    let page: puppeteer.Page | null = null;
    try {
      if (!this.browser) throw new Error('Browser not initialized');

      page = await this.browser.newPage();

      // تحسين الأداء: تعطيل تحميل الصور الخارجية والخطوط غير الضرورية إذا أردت
      // await page.setRequestInterception(true);
      // page.on('request', (req) => {
      //   if (['image', 'stylesheet', 'font'].includes(req.resourceType())) req.continue();
      //   else req.continue();
      // });

      await page.setContent(finalHtml, {
        waitUntil: 'load', // Changed from networkidle0 to load to speed up rendering.
        timeout: 15000, // Reduced timeout since 'load' is faster
      });
      // Pass string expression so Bytenode bytecode compilation does not strip function source.
      await page.evaluate('document.fonts.ready');

      // Define default options (A4 for invoices & receipts)
      let pdfOptions: puppeteer.PDFOptions = {
        format: 'A4',
        printBackground: true,
        margin: { top: '8mm', bottom: '12mm', left: '8mm', right: '8mm' },
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate: `
          <div style="font-size: 8px; width: 100%; margin: 0 24px; padding-top: 4px; border-top: 1px solid #cbd5e1; display: flex; justify-content: space-between; align-items: center; color: #475569; font-family: 'Noto Sans Arabic', 'Tahoma', 'Segoe UI', Arial, sans-serif;">
            <span>&#x0635;&#x0627;&#x062F;&#x0631; &#x0639;&#x0646; &#x0646;&#x0638;&#x0627;&#x0645; &#x0627;&#x0644;&#x0633;&#x0631;&#x0627;&#x064A;&#x0627; &#x0627;&#x0644;&#x0637;&#x0628;&#x064A; &bull; Generated by Saraya Medical System</span>
            <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
          </div>
        `,
      };

      // Override options if it's a thermal booking receipt (80mm width)
      if (templateName === 'booking-receipt') {
        pdfOptions = {
          width: '80mm',
          height: '200mm', // A typical length, though often continuous
          printBackground: true,
          margin: { top: '0', bottom: '0', left: '0', right: '0' },
          displayHeaderFooter: false,
        };
      }

      const pdfBuffer = await page.pdf(pdfOptions);

      return Buffer.from(pdfBuffer);
    } catch (error) {
      this.logger.error('Error generating PDF', error);
      throw error;
    } finally {
      // 4. إغلاق الصفحة فقط (وليس المتصفح) لتوفير الموارد
      if (page) await page.close();
    }
  }
}

// // src/pdf/pdf.service.ts

// import { Injectable, Logger } from '@nestjs/common';
// import * as puppeteer from 'puppeteer';
// import * as handlebars from 'handlebars';
// import * as fs from 'fs';
// import * as path from 'path';
// import * as QRCode from 'qrcode';

// @Injectable()
// export class PdfService {
//   private readonly logger = new Logger(PdfService.name);

//   constructor() {
//     this.registerHelpers();
//   }

//   private registerHelpers() {
//     handlebars.registerHelper('eq', (a, b) => a === b);
//     handlebars.registerHelper('gt', (a, b) => Number(a) > Number(b));

//     handlebars.registerHelper('formatMoney', (val) =>
//       this.formatCurrency(Number(val)),
//     );

//     handlebars.registerHelper('formatCurrency', (val, currency = '') => {
//       const formatted = this.formatCurrency(Number(val));
//       return currency ? `${formatted} ${currency}` : formatted;
//     });

//     handlebars.registerHelper('formatDate', (val) => {
//       if (!val) return '-';
//       const date = new Date(val);
//       if (isNaN(date.getTime())) return '-';
//       return date.toLocaleDateString('ar-LY', {
//         year: 'numeric',
//         month: 'long',
//         day: 'numeric',
//       });
//     });

//     handlebars.registerHelper('formatDateTime', (val) => {
//       if (!val) return '-';
//       const date = new Date(val);
//       if (isNaN(date.getTime())) return '-';
//       return date.toLocaleString('ar-LY', {
//         year: 'numeric',
//         month: '2-digit',
//         day: '2-digit',
//         hour: '2-digit',
//         minute: '2-digit',
//       });
//     });

//     handlebars.registerHelper('inc', (value) => parseInt(value) + 1);

//     // Helper to handle objects and convert to string
//     handlebars.registerHelper('toString', (val) => {
//       if (val === null || val === undefined) return '';
//       if (typeof val === 'object') return JSON.stringify(val);
//       return String(val);
//     });

//     // Helper to handle numbers and ensure they're numbers
//     handlebars.registerHelper('toNumber', (val) => {
//       if (val === null || val === undefined) return 0;
//       return Number(val);
//     });
//   }

//   // دالة مساعدة لتنسيق العملة
//   private formatCurrency(value: number) {
//     return new Intl.NumberFormat('en-US', {
//       style: 'decimal',
//       minimumFractionDigits: 3,
//       maximumFractionDigits: 3,
//     }).format(value);
//   }

//   /**
//    * توليد QR Code بصيغة Base64
//    */
//   private async generateQRCode(text: string): Promise<string> {
//     try {
//       return await QRCode.toDataURL(text);
//     } catch (err) {
//       this.logger.error('Failed to generate QR', err);
//       return '';
//     }
//   }

//   async generatePdf(templateName: string, data: any): Promise<Buffer> {
//     // 1. تجهيز بيانات QR Code
//     const qrContent = JSON.stringify({
//       Hospital: data.hospitalName,
//       Date: data.invoiceDate,
//       Total: data.netAmount,
//       InvoiceNo: data.invoiceId,
//     });

//     const qrCodeImage = await this.generateQRCode(qrContent);

//     // 2. إطلاق المتصفح
//     const browser = await puppeteer.launch({
//       headless: true,
//       args: ['--no-sandbox', '--disable-setuid-sandbox'],
//     });

//     try {
//       const page = await browser.newPage();

//       // Robust template path resolution
//       const templateFilename = `${templateName}.hbs`;
//       const possiblePaths = [
//         // 1. Relative to current file (standard for most builds)
//         path.join(__dirname, 'templates', templateFilename),
//         // 2. Relative to src/pdf (if __dirname is in dist/src/pdf)
//         path.join(process.cwd(), 'dist/src/pdf/templates', templateFilename),
//         // 3. Relative to dist/pdf (if src was flattened)
//         path.join(process.cwd(), 'dist/pdf/templates', templateFilename),
//         // 4. Source path (fallback for local dev / ts-node)
//         path.join(process.cwd(), 'src/pdf/templates', templateFilename),
//       ];

//       let templatePath = '';
//       for (const p of possiblePaths) {
//         if (fs.existsSync(p)) {
//           templatePath = p;
//           this.logger.log(`Found template at: ${templatePath}`);
//           break;
//         }
//       }

//       if (!templatePath) {
//         this.logger.error(`Template not found. Checked paths: ${JSON.stringify(possiblePaths)}`);
//         throw new Error(`Template file not found: ${templateFilename}`);
//       }

//       const templateHtml = fs.readFileSync(templatePath, 'utf8');
//       const template = handlebars.compile(templateHtml);

//       // Helpers are registered in constructor

//       // دمج البيانات مع صورة الـ QR
//       const finalHtml = template({
//         ...data,
//         qrCode: qrCodeImage,
//       });

//       await page.setContent(finalHtml, { waitUntil: 'networkidle0' });

//       const pdfBuffer = await page.pdf({
//         format: 'A4',
//         printBackground: true,
//         margin: { top: '10mm', bottom: '15mm', left: '10mm', right: '10mm' },
//         displayHeaderFooter: true,
//         headerTemplate: '<div></div>',
//         footerTemplate: `
//           <div style="font-size: 8px; width: 100%; text-align: center; color: #555; border-top: 1px solid #ddd; padding-top: 5px; font-family: sans-serif;">
//             Page <span class="pageNumber"></span> of <span class="totalPages"></span>
//             | System: Saraya ERP - Professional Healthcare Solutions
//           </div>
//         `,
//       });

//       // ✅ حل مشكلة Type 'Uint8Array' is missing properties from 'Buffer'
//       return Buffer.from(pdfBuffer);
//     } catch (error) {
//       this.logger.error('Error generating PDF', error);
//       throw error;
//     } finally {
//       if (browser) await browser.close();
//     }
//   }
// }
