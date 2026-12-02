import { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { registerAppBodyParsers } from '../../src/common/http/body-parsers.config';
import { createAppValidationPipe } from '../../src/common/http/validation-pipe.config';
import { LocalizationInterceptor } from '../../src/common/interceptors/localization.interceptor';
import { TransformInterceptor } from '../../src/common/interceptors/transform.interceptor';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuthHelper } from '../auth-helper';
import { resetDatabase } from '../db-reset';

interface ApiEnvelope<T> {
  success: boolean;
  statusCode: number;
  data: T;
}

function buildBinaryPdf(marker: string, binaryTag: number): Buffer {
  const header = Buffer.from('%PDF-1.4\n%', 'ascii');
  const nonUtf8Bytes = Buffer.from([
    0xe2,
    0xe3,
    0xcf,
    0xd3,
    binaryTag & 0xff,
    0xff,
    0x00,
    0x8a,
    0x9b,
    0x0a,
  ]);
  const body = Buffer.from(
    `1 0 obj << /Title (${marker}) >> endobj\n%%EOF\n`,
    'utf8',
  );
  return Buffer.concat([header, nonUtf8Bytes, body]);
}

function parseBinaryResponse(
  res: request.Response,
  callback: (err: Error | null, body: Buffer) => void,
): void {
  const chunks: Buffer[] = [];
  const stream = res as unknown as NodeJS.ReadableStream;
  stream.on('data', (chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  stream.on('end', () => callback(null, Buffer.concat(chunks)));
  stream.on('error', (err: Error) => callback(err, Buffer.alloc(0)));
}

describe('CAP12 Full-App Bilingual Binary Downloads (ar & en with Transform + Localization interceptors)', () => {
  let app: INestApplication<Server>;
  let db: PrismaService;
  let auth: AuthHelper;
  let tmpRoot: string;
  let prevHrRoot: string | undefined;
  let prevCredRoot: string | undefined;
  let prevArcRoot: string | undefined;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-cap12-bilingual-'));
    const hrDir = path.join(tmpRoot, 'hr');
    const credDir = path.join(tmpRoot, 'cred');
    const arcDir = path.join(tmpRoot, 'archive');
    fs.mkdirSync(hrDir, { recursive: true });
    fs.mkdirSync(credDir, { recursive: true });
    fs.mkdirSync(arcDir, { recursive: true });

    prevHrRoot = process.env.HR_DOCUMENT_ROOT;
    prevCredRoot = process.env.CREDENTIAL_ATTACHMENT_ROOT;
    prevArcRoot = process.env.ARCHIVE_DOCUMENT_ROOT;
    process.env.HR_DOCUMENT_ROOT = hrDir;
    process.env.CREDENTIAL_ATTACHMENT_ROOT = credDir;
    process.env.ARCHIVE_DOCUMENT_ROOT = arcDir;

    const mod = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = mod.createNestApplication({ bodyParser: false });
    registerAppBodyParsers(app);
    app.useGlobalPipes(createAppValidationPipe(true));
    app.useGlobalInterceptors(
      new TransformInterceptor(),
      new LocalizationInterceptor(app.get(Reflector)),
    );
    await app.init();

    db = app.get(PrismaService);
    auth = new AuthHelper(db, app.get(JwtService));
    await resetDatabase(db);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (prevHrRoot === undefined) delete process.env.HR_DOCUMENT_ROOT;
    else process.env.HR_DOCUMENT_ROOT = prevHrRoot;
    if (prevCredRoot === undefined)
      delete process.env.CREDENTIAL_ATTACHMENT_ROOT;
    else process.env.CREDENTIAL_ATTACHMENT_ROOT = prevCredRoot;
    if (prevArcRoot === undefined) delete process.env.ARCHIVE_DOCUMENT_ROOT;
    else process.env.ARCHIVE_DOCUMENT_ROOT = prevArcRoot;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('serves exact binary bytes and RFC 5987 Content-Disposition for HR documents, staff credentials, and archive versions in both ar and en', async () => {
    const staff = await auth.createTestUser(
      'cap12-bilingual-user',
      'synthetic',
      {
        permissions: [
          'hr:view',
          'hr:manage',
          'hr:employees:view',
          'hr:employees:manage',
          'hr:credentials:view',
          'hr:credentials:manage',
          'archive:view',
          'archive:manage',
        ],
      },
    );
    const hospitalId = staff.user.hospitalId;
    await db.user.update({
      where: { id: staff.user.id },
      data: { isDoctor: true },
    });

    const server = app.getHttpServer();

    // 1. HR Employee Document
    const empRes = await request(server)
      .post('/hr/employees')
      .auth(staff.accessToken, { type: 'bearer' })
      .send({
        firstNameAr: 'عمر',
        lastNameAr: 'المصراتي',
        firstNameEn: 'Omar',
        lastNameEn: 'Al-Misrati',
        staffCategory: 'MEDICAL',
        annualLeaveBalance: 21,
      })
      .expect(201);
    const employeeId = (empRes.body as ApiEnvelope<{ id: number }>).data.id;

    const hrBytes = buildBinaryPdf('HR-CONTRACT-BINARY-V1', 0x41);
    const hrFilename = 'عقد_عمل_عمر_2026.pdf';
    const hrDocRes = await request(server)
      .post(`/hr/employees/${employeeId}/documents`)
      .auth(staff.accessToken, { type: 'bearer' })
      .field('title', 'عقد العمل')
      .attach('file', hrBytes, {
        filename: hrFilename,
        contentType: 'application/pdf',
      })
      .expect(201);
    const hrDocId = (hrDocRes.body as ApiEnvelope<{ id: number }>).data.id;

    // 2. Staff Credential Document (with Arabic filename)
    const credRes = await request(server)
      .post('/hr/credentials')
      .auth(staff.accessToken, { type: 'bearer' })
      .send({
        userId: staff.user.id,
        staffCategory: 'MEDICAL',
        credentialType: 'PRACTICE_LICENSE',
        title: 'إذن مزاولة مهنة',
        licenseNumber: `LY-CAP12-DL-${Date.now()}`,
        issuingAuthority: 'النقابة العامة للأطباء',
        issueDate: '2026-01-01T00:00:00.000Z',
        expiryDate: '2028-01-01T00:00:00.000Z',
      })
      .expect(201);
    const credId = (credRes.body as ApiEnvelope<{ id: number }>).data.id;

    const credBytes = buildBinaryPdf('CREDENTIAL-PERMIT-BINARY', 0x7b);
    const credFilename = 'ترخيص_مزاولة_2026.pdf';
    await request(server)
      .post(`/hr/credentials/${credId}/document`)
      .auth(staff.accessToken, { type: 'bearer' })
      .attach('file', credBytes, {
        filename: credFilename,
        contentType: 'application/pdf',
      })
      .expect(201);

    // 3. Archive Document v1 + v2 (distinct binary payloads)
    const v1Bytes = buildBinaryPdf('ARCHIVE-VERSION-1', 0x11);
    const v2Bytes = buildBinaryPdf('ARCHIVE-VERSION-2', 0x99);
    expect(v1Bytes.equals(v2Bytes)).toBe(false);

    const cat = await db.archiveCategory.create({
      data: {
        hospitalId,
        code: `CAP12-ARC-${Date.now()}`,
        name: 'وثائق التراخيص',
      },
    });

    const arcDocRes = await request(server)
      .post('/archive/documents')
      .auth(staff.accessToken, { type: 'bearer' })
      .field('title', 'ملف الاعتماد الرسمي')
      .field('categoryId', String(cat.id))
      .attach('file', v1Bytes, {
        filename: 'تقرير_اعتماد_نسخة1.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);
    const arcDocData = (
      arcDocRes.body as ApiEnvelope<{
        id: number;
        versions: Array<{ id: number; versionNumber: number }>;
      }>
    ).data;
    const arcDocId = arcDocData.id;
    const v1Id = arcDocData.versions[0].id;

    await request(server)
      .post(`/archive/documents/${arcDocId}/versions`)
      .auth(staff.accessToken, { type: 'bearer' })
      .field('notes', 'النسخة الثانية')
      .attach('file', v2Bytes, {
        filename: 'تقرير_اعتماد_نسخة2.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);

    const targets: Array<{
      url: string;
      expectedBytes: Buffer;
      expectedEncodedFilename: string;
    }> = [
      {
        url: `/hr/employees/${employeeId}/documents/${hrDocId}/download`,
        expectedBytes: hrBytes,
        expectedEncodedFilename: encodeURIComponent(hrFilename),
      },
      {
        url: `/hr/credentials/${credId}/document`,
        expectedBytes: credBytes,
        expectedEncodedFilename: encodeURIComponent(`credential-${credId}.pdf`),
      },
      {
        url: `/archive/documents/${arcDocId}/download`,
        expectedBytes: v2Bytes,
        expectedEncodedFilename: encodeURIComponent('تقرير_اعتماد_نسخة2.pdf'),
      },
      {
        url: `/archive/documents/${arcDocId}/versions/${v1Id}/download`,
        expectedBytes: v1Bytes,
        expectedEncodedFilename: encodeURIComponent('تقرير_اعتماد_نسخة1.pdf'),
      },
    ];

    for (const lang of ['ar', 'en'] as const) {
      for (const target of targets) {
        const dlRes = await request(server)
          .get(target.url)
          .auth(staff.accessToken, { type: 'bearer' })
          .set('Accept-Language', lang)
          .buffer(true)
          .parse(parseBinaryResponse)
          .expect(200);

        const bodyBuf = dlRes.body as Buffer;
        expect(Buffer.isBuffer(bodyBuf)).toBe(true);
        expect(bodyBuf.equals(target.expectedBytes)).toBe(true);
        expect(dlRes.headers['content-type']).toContain('application/pdf');
        expect(dlRes.headers['x-content-type-options']).toBe('nosniff');
        expect(dlRes.headers['cache-control']).toBe('private, no-store');

        const disposition = String(dlRes.headers['content-disposition'] ?? '');
        expect(disposition).toContain('filename="');
        expect(disposition).toContain(
          `filename*=UTF-8''${target.expectedEncodedFilename}`,
        );
      }
    }
  });
});
