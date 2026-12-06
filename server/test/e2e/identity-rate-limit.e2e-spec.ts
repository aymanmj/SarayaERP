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
  const getServer = () => app.getHttpServer() as Parameters<typeof request>[0];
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

  it('serves multiple staff behind a shared hospital NAT IP while enforcing per-account and NAT IP caps', async () => {
    const prevDisableThrottler = process.env.DISABLE_THROTTLER;
    const prevNatLimit = process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN;
    const staffUsers = Array.from(
      { length: 16 },
      (_, idx) => `rate-nat-${idx}`,
    );
    const password = 'Synthetic-staff-fixture';
    const helper = new AuthHelper(db, app.get(JwtService));
    for (const user of staffUsers) {
      await helper.createTestUser(user, password);
    }

    const sharedHospitalNatIp =
      '2001:db8::' + randomUUID().slice(0, 4) + ':' + randomUUID().slice(0, 4);
    const constrainedNatIp =
      '2001:db8::' + randomUUID().slice(0, 4) + ':' + randomUUID().slice(0, 4);

    try {
      process.env.DISABLE_THROTTLER = 'false';
      delete process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN;

      const loginFrom = (ipAddress: string, username: string) =>
        request(getServer())
          .post('/auth/login')
          .set('X-Forwarded-For', ipAddress)
          .send({ username, password });

      // 1) Shift-change burst: 8 distinct colleagues behind one shared hospital NAT IP succeed.
      for (let i = 0; i < 8; i++) {
        await loginFrom(sharedHospitalNatIp, staffUsers[i]).expect(200);
      }

      // 2) Single-account brute-force limit remains 5/min with Retry-After,
      //    without locking out another colleague sharing the exact same NAT IP.
      for (let i = 0; i < 4; i++) {
        await loginFrom(sharedHospitalNatIp, staffUsers[0]).expect(200);
      }
      const accountBlocked = await loginFrom(
        sharedHospitalNatIp,
        staffUsers[0],
      ).expect(429);
      const accountRetry = Number(accountBlocked.headers['retry-after']);
      expect(accountRetry).toBeGreaterThan(0);
      expect(accountRetry).toBeLessThanOrEqual(60);

      await loginFrom(sharedHospitalNatIp, staffUsers[8]).expect(200);

      // 3) Configurable shared-NAT IP ceiling still caps aggregate abuse from one NAT IP.
      process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN = '6';
      for (let i = 9; i < 15; i++) {
        await loginFrom(constrainedNatIp, staffUsers[i]).expect(200);
      }
      const natBlocked = await loginFrom(
        constrainedNatIp,
        staffUsers[15],
      ).expect(429);
      const natRetry = Number(natBlocked.headers['retry-after']);
      expect(natRetry).toBeGreaterThan(0);
      expect(natRetry).toBeLessThanOrEqual(60);
    } finally {
      if (prevDisableThrottler === undefined) {
        delete process.env.DISABLE_THROTTLER;
      } else {
        process.env.DISABLE_THROTTLER = prevDisableThrottler;
      }
      if (prevNatLimit === undefined) {
        delete process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN;
      } else {
        process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN = prevNatLimit;
      }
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
      request(getServer())
        .post('/patient-portal/v1/auth/verify-otp')
        .send({ mrn: patient.mrn, code });
    const responses = await Promise.all([confirm(), confirm()]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(
      await db.patientRefreshToken.count({ where: { patientId: patient.id } }),
    ).toBe(1);
  });
});
