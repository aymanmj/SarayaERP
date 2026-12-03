import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { JwtService } from '@nestjs/jwt';
import { AuthHelper } from '../auth-helper';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import Redis from 'ioredis';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { RedisThrottlerStorage } from '../../src/common/security/redis-throttler.storage';
import { resetDatabase } from '../db-reset';

describe('Distributed identity limits and single-use patient sessions', () => {
  let app: NestExpressApplication;
  let db: PrismaService;
  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = mod.createNestApplication<NestExpressApplication>();
    app.set('trust proxy', 'loopback');
    await app.init();
    db = app.get(PrismaService);
    await resetDatabase(db);
  });
  afterAll(async () => {
    await app?.close();
  });

  it('admits exactly the quota across two independent Redis clients', async () => {
    const clients = [0, 1].map(
      () =>
        new Redis({
          host: process.env.REDIS_HOST,
          port: Number(process.env.REDIS_PORT || 6379),
          password: process.env.REDIS_PASSWORD,
          lazyConnect: true,
        }),
    );
    const stores = clients.map(
      (client) => new RedisThrottlerStorage(undefined, client),
    );
    try {
      await Promise.all(clients.map((client) => client.connect()));
      const key = 'identity:' + randomUUID();
      const calls = Array.from({ length: 5 }, (_, index) =>
        stores[index % 2].increment(key, 60000, 3, 60000, 'short'),
      );
      const decisions = await Promise.all(calls);
      expect(decisions.filter((result) => !result.isBlocked)).toHaveLength(3);
      expect(await clients[0].zcard('saraya:throttle:short:' + key)).toBe(3);
    } finally {
      stores.forEach((store) => store.onModuleDestroy());
    }
  });

  it('serves staff on a shared address and returns a standard retry deadline at its configured limit', async () => {
    const previous = process.env.DISABLE_THROTTLER;
    const users = ['rate-fixture-a', 'rate-fixture-b'];
    const password = 'Synthetic-staff-fixture';
    const helper = new AuthHelper(db, app.get(JwtService));
    for (const user of users) await helper.createTestUser(user, password);
    const address =
      '2001:db8::' + randomUUID().slice(0, 4) + ':' + randomUUID().slice(0, 4);
    try {
      process.env.DISABLE_THROTTLER = 'false';
      const login = (username: string) =>
        request(app.getHttpServer())
          .post('/auth/login')
          .set('X-Forwarded-For', address)
          .send({ username, password });
      for (let i = 0; i < 5; i++)
        await login(users[i % users.length]).expect(200);
      const response = await login(users[0]).expect(429);
      const retry = Number(response.headers['retry-after']);
      expect(retry).toBeGreaterThan(0);
      expect(retry).toBeLessThanOrEqual(60);
    } finally {
      if (previous === undefined) delete process.env.DISABLE_THROTTLER;
      else process.env.DISABLE_THROTTLER = previous;
    }
  });

  it('issues just one persisted session for simultaneous valid confirmations', async () => {
    const hospital = await db.hospital.create({
      data: { code: 'OTP_TEST', name: 'Synthetic site' },
    });
    const patient = await db.patient.create({
      data: {
        hospitalId: hospital.id,
        mrn: 'OTP-TEST-01',
        fullName: 'Synthetic Patient',
        gender: 'MALE',
      },
    });
    const code = '283941';
    await db.patientOtp.create({
      data: {
        patientId: patient.id,
        code: await bcrypt.hash(code, 10),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const confirm = () =>
      request(app.getHttpServer())
        .post('/patient-portal/v1/auth/verify-otp')
        .send({ mrn: patient.mrn, code });
    const responses = await Promise.all([confirm(), confirm()]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(
      await db.patientRefreshToken.count({ where: { patientId: patient.id } }),
    ).toBe(1);
  });
});
