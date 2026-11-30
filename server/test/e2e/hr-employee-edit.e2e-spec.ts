import { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { createAppValidationPipe } from '../../src/common/http/validation-pipe.config';
import { LocalizationInterceptor } from '../../src/common/interceptors/localization.interceptor';
import { TransformInterceptor } from '../../src/common/interceptors/transform.interceptor';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuthHelper } from '../auth-helper';
import { resetDatabase } from '../db-reset';

describe('Employee edit HTTP contract', () => {
  let app: INestApplication<Server>;
  let db: PrismaService;
  let token: string;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(createAppValidationPipe(true));
    app.useGlobalInterceptors(
      new TransformInterceptor(),
      new LocalizationInterceptor(app.get(Reflector)),
    );
    await app.init();
    db = app.get(PrismaService);
    await resetDatabase(db);
    const auth = new AuthHelper(db, app.get(JwtService));
    const user = await auth.createTestUser('hr-edit-test', 'synthetic', {
      permissions: ['hr:employees:view', 'hr:employees:manage'],
    });
    token = user.accessToken;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('loads the stored name parts of an employee imported with an Arabic full name', async () => {
    const employeeNo = 'EDIT-IMPORT-01';
    const result = await request(app.getHttpServer())
      .post('/hr/employees/bulk-import')
      .auth(token, { type: 'bearer' })
      .send({
        employees: [{ employeeNo, fullName: 'هناء سالم علي حسن' }],
      })
      .expect(201);
    expect(result.body).toMatchObject({ data: { imported: 1, errors: [] } });
    const { id } = await db.employee.findFirstOrThrow({
      where: { employeeNo },
      select: { id: true },
    });
    const edit = await request(app.getHttpServer())
      .get(`/hr/employees/${id}`)
      .auth(token, { type: 'bearer' })
      .set('Accept-Language', 'en')
      .query({ bypassLocalize: true })
      .expect(200);
    expect(edit.body).toMatchObject({
      data: {
        id,
        firstNameAr: 'هناء',
        secondNameAr: 'سالم',
        thirdNameAr: 'علي',
        lastNameAr: 'حسن',
        firstNameEn: null,
      },
    });
  });

  it('round-trips the separate name fields and updates only the selected employee', async () => {
    const create = await request(app.getHttpServer())
      .post('/hr/employees')
      .auth(token, { type: 'bearer' })
      .send({
        firstNameAr: 'سلمى',
        firstNameEn: 'Salma',
        lastNameAr: 'حسن',
        phone: '000000',
        annualLeaveBalance: 0,
      })
      .expect(201);
    const id = (create.body as { data: { id: number } }).data.id;
    const path = `/hr/employees/${id}`;
    const display = await request(app.getHttpServer())
      .get(path)
      .set('Accept-Language', 'en')
      .auth(token, { type: 'bearer' })
      .expect(200);
    expect(display.body).toMatchObject({ data: { id, firstName: 'Salma' } });
    expect(display.body).not.toHaveProperty('data.firstNameAr');
    for (const language of ['ar', 'en']) {
      const detail = await request(app.getHttpServer())
        .get(path)
        .query({ bypassLocalize: true })
        .set('Accept-Language', language)
        .auth(token, { type: 'bearer' })
        .expect(200);
      expect(detail.body).toMatchObject({
        data: {
          id,
          firstNameAr: 'سلمى',
          firstNameEn: 'Salma',
          lastNameAr: 'حسن',
          phone: '000000',
        },
      });
    }
    await request(app.getHttpServer())
      .patch(path)
      .auth(token, { type: 'bearer' })
      .send({ firstNameEn: 'Selma' })
      .expect(200);
    expect(
      await db.employee.findUniqueOrThrow({ where: { id } }),
    ).toMatchObject({
      id,
      firstNameEn: 'Selma',
      firstNameAr: 'سلمى',
      lastNameAr: 'حسن',
      annualLeaveBalance: 0,
      phone: '000000',
    });
  });
});
