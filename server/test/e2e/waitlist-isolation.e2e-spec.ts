import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Gender } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuthHelper } from '../auth-helper';
import { resetDatabase } from '../db-reset';

describe('Waitlist isolation and contact follow-up', () => {
  let app: INestApplication<Server>;
  let prisma: PrismaService;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.init();
    prisma = app.get(PrismaService);
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('isolates related records, queues a cancellation once, and requires evidence to confirm contact', async () => {
    const auth = new AuthHelper(prisma, app.get(JwtService));
    async function site(code: string) {
      const { id: hospitalId } = await prisma.hospital.create({
        data: { name: code, code },
      });
      const { user, accessToken } = await auth.createTestUser(
        `waitlist-${code}`,
        'synthetic',
        {
          hospitalId,
          permissions: ['scheduling:view', 'scheduling:manage'],
        },
      );
      await prisma.user.update({
        where: { id: user.id },
        data: { isDoctor: true },
      });
      const department = await prisma.department.create({
        data: { hospitalId, name: `Dept ${code}` },
      });
      const resource = await prisma.resource.create({
        data: {
          hospitalId,
          departmentId: department.id,
          name: `Resource ${code}`,
          type: 'ROOM',
        },
      });
      const patient = await prisma.patient.create({
        data: {
          hospitalId,
          fullName: `Synthetic ${code}`,
          mrn: `WL-${code}`,
          gender: Gender.MALE,
        },
      });
      return {
        hospitalId,
        token: accessToken,
        departmentId: department.id,
        resourceId: resource.id,
        patientId: patient.id,
        doctorId: user.id,
      };
    }

    const local = await site('WL-A');
    const other = await site('WL-B');
    const { patientId, resourceId, departmentId, doctorId } = local;
    const entry = { patientId, resourceId, departmentId, doctorId };
    const base = '/clinical/scheduling';
    const server = app.getHttpServer();
    for (const key of [
      'patientId',
      'resourceId',
      'departmentId',
      'doctorId',
    ] as const) {
      await request(server)
        .post(`${base}/waitlist`)
        .auth(local.token, { type: 'bearer' })
        .send({ ...entry, [key]: other[key] })
        .expect(404);
      await expect(
        prisma.waitlist.create({
          data: { ...entry, [key]: other[key], hospitalId: local.hospitalId },
        }),
      ).rejects.toThrow('must belong to the waitlist hospital');
    }
    expect(
      await prisma.waitlist.count({ where: { hospitalId: local.hospitalId } }),
    ).toBe(0);
    await request(server)
      .post(`${base}/waitlist`)
      .auth(local.token, { type: 'bearer' })
      .send({ ...entry, hospitalId: other.hospitalId })
      .expect(400);

    const preferred = await request(server)
      .post(`${base}/waitlist`)
      .auth(local.token, { type: 'bearer' })
      .send({ ...entry, priority: 2 })
      .expect(201);
    const target = preferred.body as { id: number };
    const fallback = await request(server)
      .post(`${base}/waitlist`)
      .auth(local.token, { type: 'bearer' })
      .send({ patientId, departmentId, priority: 1 })
      .expect(201);
    const fallbackId = (fallback.body as { id: number }).id;

    const start = new Date(Date.now() + 3_600_000);
    const end = new Date(start.getTime() + 3_600_000);
    const booking = await prisma.resourceBooking.create({
      data: { resourceId, scheduledStart: start, scheduledEnd: end },
    });
    const cancel = () =>
      request(server)
        .post(`${base}/bookings/${booking.id}/cancel`)
        .auth(local.token, { type: 'bearer' });
    const cancellations = await Promise.all([cancel(), cancel()]);
    expect(cancellations.map((r) => r.status).sort()).toEqual([201, 409]);
    const listPath = `${base}/hospitals/${local.hospitalId}/waitlist`;
    const list = () =>
      request(server)
        .get(listPath)
        .auth(local.token, { type: 'bearer' })
        .expect(200);
    const queued = await list();
    const queuedRows = queued.body as { id: number }[];
    expect(queuedRows.find((row) => row.id === target.id)).toMatchObject({
      status: 'FOLLOW_UP_REQUIRED',
      notifiedAt: null,
      followUpBooking: { id: booking.id },
      patient: { id: patientId, fullName: 'Synthetic WL-A', mrn: 'WL-WL-A' },
    });
    expect(queuedRows.find((row) => row.id === fallbackId)).toMatchObject({
      status: 'WAITING',
    });
    await request(server)
      .get(listPath)
      .auth(other.token, { type: 'bearer' })
      .expect(403);

    const confirm = (id: number, token: string, reference: string) =>
      request(server)
        .post(`${base}/waitlist/${id}/confirm-contact`)
        .auth(token, { type: 'bearer' })
        .send({ channel: 'PHONE', reference });
    await confirm(target.id, other.token, 'SYN-REFERENCE').expect(404);
    await confirm(target.id, local.token, '   ').expect(400);
    await confirm(fallbackId, local.token, 'SYN-REFERENCE').expect(409);
    expect(
      await prisma.waitlist.findUnique({
        where: { id: target.id },
        select: { status: true },
      }),
    ).toEqual({ status: 'FOLLOW_UP_REQUIRED' });
    await confirm(target.id, local.token, 'SYN-REFERENCE').expect(201);
    await confirm(target.id, local.token, 'SYN-REFERENCE').expect(409);
    expect(
      await prisma.auditLog.count({
        where: {
          hospitalId: local.hospitalId,
          entityId: target.id,
          action: 'WAITLIST_CONTACT_CONFIRMED',
        },
      }),
    ).toBe(1);
    const confirmed = await list();
    expect(confirmed.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: target.id,
          status: 'NOTIFIED',
          notificationChannel: 'PHONE',
        }),
      ]),
    );
    const secondBooking = await prisma.resourceBooking.create({
      data: {
        resourceId,
        scheduledStart: end,
        scheduledEnd: new Date(end.getTime() + 3_600_000),
      },
    });
    await request(server)
      .post(`${base}/bookings/${secondBooking.id}/cancel`)
      .auth(local.token, { type: 'bearer' })
      .expect(201);
    expect(
      await prisma.waitlist.findUnique({ where: { id: fallbackId } }),
    ).toMatchObject({
      status: 'FOLLOW_UP_REQUIRED',
      followUpBookingId: secondBooking.id,
    });
    await prisma.patient.update({
      where: { id: patientId },
      data: { hospitalId: other.hospitalId },
    });
    const afterTransfer = await list();
    expect(afterTransfer.body).toEqual([]);
  });
});
