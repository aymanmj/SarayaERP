import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { appendChainedAuditInTransaction } from '../../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../../audit/siem.logger';
import { PrismaService } from '../../prisma/prisma.service';
import { ConfirmWaitlistContactDto, JoinWaitlistDto } from './waitlist.dto';

const waitlistOrder = [
  { priority: 'asc' },
  { requestedDate: 'asc' },
  { id: 'asc' },
] satisfies Prisma.WaitlistOrderByWithRelationInput[];

function eligiblePatient(hospitalId: number) {
  return {
    hospitalId,
    isDeleted: false,
    isDeceased: false,
    mergedIntoPatientId: null,
  };
}

function localReferences(hospitalId: number): Prisma.WaitlistWhereInput {
  return {
    hospitalId,
    patient: eligiblePatient(hospitalId),
    AND: [
      { OR: [{ resourceId: null }, { resource: { hospitalId } }] },
      { OR: [{ departmentId: null }, { department: { hospitalId } }] },
      { OR: [{ doctorId: null }, { doctor: { hospitalId } }] },
      {
        OR: [
          { followUpBookingId: null },
          { followUpBooking: { resource: { hospitalId } } },
        ],
      },
    ],
  };
}

@Injectable()
export class WaitlistService {
  constructor(private readonly prisma: PrismaService) {}

  async joinWaitlist(hospitalId: number, dto: JoinWaitlistDto) {
    const { patientId, resourceId, departmentId, doctorId, priority, notes } =
      dto;
    return this.prisma.$transaction(async (tx) => {
      const patient = await tx.patient.findFirst({
        where: { id: patientId, ...eligiblePatient(hospitalId) },
        select: { id: true },
      });
      if (!patient) throw new NotFoundException('المريض غير متاح في المنشأة');

      const resource =
        resourceId == null
          ? null
          : await tx.resource.findFirst({
              where: { id: resourceId, hospitalId, isActive: true },
              select: { departmentId: true },
            });
      if (resourceId != null && !resource)
        throw new NotFoundException('المورد غير متاح في المنشأة');
      const effectiveDepartmentId = resource?.departmentId ?? departmentId;
      for (const id of new Set([departmentId, effectiveDepartmentId])) {
        if (
          id != null &&
          !(await tx.department.findFirst({
            where: { id, hospitalId, isDeleted: false, isActive: true },
            select: { id: true },
          }))
        )
          throw new NotFoundException('القسم غير متاح في المنشأة');
      }
      if (
        resource?.departmentId != null &&
        departmentId != null &&
        departmentId !== resource.departmentId
      ) {
        throw new BadRequestException('القسم المحدد لا يطابق قسم المورد');
      }
      if (
        doctorId != null &&
        !(await tx.user.findFirst({
          where: {
            id: doctorId,
            hospitalId,
            isDoctor: true,
            isActive: true,
            isDeleted: false,
          },
          select: { id: true },
        }))
      )
        throw new NotFoundException('الطبيب غير متاح في المنشأة');

      return tx.waitlist.create({
        data: {
          hospitalId,
          patientId,
          resourceId,
          departmentId: effectiveDepartmentId,
          doctorId,
          priority,
          notes: notes?.trim() || null,
          requestedDate: new Date(),
          status: 'WAITING',
        },
      });
    });
  }

  async getWaitlistForHospital(hospitalId: number) {
    return this.prisma.$transaction(
      (tx) =>
        tx.waitlist.findMany({
          where: {
            ...localReferences(hospitalId),
            status: { in: ['WAITING', 'FOLLOW_UP_REQUIRED', 'NOTIFIED'] },
          },
          orderBy: waitlistOrder,
          select: {
            id: true,
            patientId: true,
            priority: true,
            status: true,
            notes: true,
            createdAt: true,
            requestedDate: true,
            notifiedAt: true,
            notificationChannel: true,
            patient: { select: { id: true, fullName: true, mrn: true } },
            department: { select: { id: true, name: true } },
            doctor: { select: { id: true, fullName: true } },
            resource: { select: { id: true, name: true } },
            followUpBooking: {
              select: {
                id: true,
                scheduledStart: true,
                scheduledEnd: true,
                resource: { select: { name: true } },
              },
            },
          },
        }),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async queueFollowUp(
    tx: Prisma.TransactionClient,
    hospitalId: number,
    booking: {
      id: number;
      resourceId: number;
      scheduledEnd: Date;
      resource: { departmentId: number | null; isActive: boolean };
    },
  ) {
    if (!booking.resource.isActive || booking.scheduledEnd <= new Date())
      return;
    const lock = `waitlist-follow-up:${hospitalId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
    const where = { ...localReferences(hospitalId), status: 'WAITING' };
    const lookup = { orderBy: waitlistOrder, select: { id: true } };
    const candidate =
      (await tx.waitlist.findFirst({
        ...lookup,
        where: { ...where, resourceId: booking.resourceId },
      })) ??
      (booking.resource.departmentId == null
        ? null
        : await tx.waitlist.findFirst({
            ...lookup,
            where: {
              ...where,
              resourceId: null,
              departmentId: booking.resource.departmentId,
            },
          }));
    if (!candidate) return;
    await tx.waitlist.update({
      where: { id: candidate.id, hospitalId, status: 'WAITING' },
      data: { status: 'FOLLOW_UP_REQUIRED', followUpBookingId: booking.id },
    });
  }

  async confirmContact(
    hospitalId: number,
    id: number,
    userId: number,
    dto: ConfirmWaitlistContactDto,
  ) {
    const reference = dto.reference.trim();
    if (!reference)
      throw new BadRequestException('يلزم مرجع يوثق التواصل مع المريض');
    const { entry, audit } = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.waitlist.findFirst({
        where: { ...localReferences(hospitalId), id },
        select: { id: true, status: true },
      });
      if (!existing)
        throw new NotFoundException('طلب الانتظار غير متاح في المنشأة');
      const updated = await tx.waitlist.updateMany({
        where: {
          ...localReferences(hospitalId),
          id,
          status: 'FOLLOW_UP_REQUIRED',
        },
        data: {
          status: 'NOTIFIED',
          notificationChannel: dto.channel,
          notificationReference: reference,
          notifiedAt: new Date(),
        },
      });
      if (updated.count !== 1)
        throw new ConflictException('الطلب ليس بانتظار تأكيد التواصل');
      const audit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'WAITLIST_CONTACT_CONFIRMED',
        entity: 'Waitlist',
        entityId: id,
        details: { channel: dto.channel, reference },
      });
      return { entry: { id, status: 'NOTIFIED' }, audit };
    });
    publishCommittedCriticalAudit(audit);
    return entry;
  }
}
