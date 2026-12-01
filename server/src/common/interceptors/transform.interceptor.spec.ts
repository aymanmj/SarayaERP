import {
  Controller,
  Get,
  INestApplication,
  StreamableFile,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { LocalizationInterceptor } from './localization.interceptor';
import { TransformInterceptor } from './transform.interceptor';

const attachment = Buffer.from([0x00, 0xff, 0x25, 0x50, 0x44, 0x46]);

@Controller('response-fixture')
class ResponseFixtureController {
  @Get()
  json() {
    return { id: 1, titleAr: 'اختبار', titleEn: 'Fixture' };
  }

  @Get('download')
  download() {
    return new StreamableFile(attachment, {
      type: 'application/pdf',
      disposition: 'attachment; filename="fixture.pdf"',
    });
  }
}

describe('TransformInterceptor HTTP responses', () => {
  let app: INestApplication<Server>;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ResponseFixtureController],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalInterceptors(
      new TransformInterceptor(),
      new LocalizationInterceptor(app.get(Reflector)),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('delivers the original download bytes and headers', async () => {
    const res = await request(app.getHttpServer())
      .get('/response-fixture/download')
      .expect(200)
      .expect('Content-Type', 'application/pdf')
      .expect('Content-Disposition', 'attachment; filename="fixture.pdf"');

    expect(res.body).toEqual(attachment);
  });

  it('retains the JSON response envelope', async () => {
    await request(app.getHttpServer())
      .get('/response-fixture')
      .set('Accept-Language', 'en')
      .expect(200, {
        success: true,
        statusCode: 200,
        data: { id: 1, title: 'Fixture' },
      });
  });
});
