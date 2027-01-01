import {
  Injectable,
  ConflictException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { ConsentFormType, ConsentStatus } from '@prisma/client';

@Injectable()
export class ConsentFormsService {
  constructor(private prisma: PrismaService) {}

  async create(data: {
    hospitalId: number;
    patientId: number;
    encounterId?: number;
    doctorId?: number;
    formType: ConsentFormType;
    validUntil?: string;
    title: string;
    content: string;
  }) {
    const { hospitalId, patientId, doctorId, encounterId } = data;
    if (
      !Number.isInteger(patientId) ||
      !(await this.prisma.patient.findFirst({
        where: { id: patientId, hospitalId, isDeleted: false },
      })) ||
      (encounterId != null &&
        !(await this.prisma.encounter.findFirst({
          where: { id: encounterId, hospitalId, patientId, isDeleted: false },
        }))) ||
      (doctorId != null &&
        !(await this.prisma.user.findFirst({
          where: { id: doctorId, hospitalId, isDeleted: false, isActive: true },
        })))
    )
      throw new BadRequestException('علاقات الموافقة غير صالحة');
    const validUntil = data.validUntil ? new Date(data.validUntil) : null;
    if (validUntil && !(validUntil.getTime() > Date.now()))
      throw new BadRequestException('صلاحية الموافقة غير صحيحة');
    return this.prisma.consentForm.create({
      data: {
        hospitalId: data.hospitalId,
        patientId: data.patientId,
        encounterId: data.encounterId,
        doctorId: data.doctorId,
        formType: data.formType,
        title: data.title,
        content: data.content,
        status: ConsentStatus.DRAFT,
        validUntil,
      },
      include: {
        doctor: {
          select: { id: true, fullName: true, specialty: true },
        },
      },
    });
  }

  async findByPatient(patientId: number, hospitalId: number) {
    return this.prisma.consentForm.findMany({
      where: {
        patientId,
        hospitalId,
        isDeleted: false,
      },
      include: {
        doctor: {
          select: { id: true, fullName: true, specialty: true },
        },
        encounter: {
          select: { id: true, type: true, status: true, admissionDate: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(hospitalId: number, id: number) {
    const form = await this.prisma.consentForm.findUnique({
      where: { id, hospitalId, isDeleted: false },
      include: {
        doctor: {
          select: { id: true, fullName: true, specialty: true },
        },
        patient: {
          select: {
            id: true,
            mrn: true,
            fullName: true,
            dateOfBirth: true,
            gender: true,
          },
        },
      },
    });

    if (!form || form.isDeleted) {
      throw new NotFoundException(`Consent form with ID ${id} not found`);
    }

    return form;
  }

  async sign(
    hospitalId: number,
    id: number,
    signDto: { signature: string; signedByRef: string },
  ) {
    const before = await this.findOne(hospitalId, id);
    if (before.usedAt) throw new ConflictException('الموافقة مستخدمة بالفعل');

    if (
      typeof signDto.signature !== 'string' ||
      !signDto.signature.trim() ||
      typeof signDto.signedByRef !== 'string' ||
      !signDto.signedByRef.trim()
    )
      throw new BadRequestException('التوقيع وهوية الموقّع مطلوبان');
    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.consentForm.updateMany({
        where: {
          id,
          hospitalId,
          isDeleted: false,
          usedAt: null,
          status: { in: ['DRAFT', 'PENDING_SIGNATURE'] },
          OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }],
        },
        data: {
          signature: signDto.signature,
          signedByRef: signDto.signedByRef,
          status: ConsentStatus.SIGNED,
          signedAt: new Date(),
        },
      });
      if (!changed.count)
        throw new BadRequestException(
          'الموافقة غير متاحة للتوقيع أو منتهية الصلاحية',
        );
      return tx.consentForm.findUniqueOrThrow({ where: { hospitalId, id } });
    });
  }

  async revoke(hospitalId: number, id: number) {
    await this.findOne(hospitalId, id);

    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.consentForm.updateMany({
        where: {
          id,
          hospitalId,
          isDeleted: false,
          usedAt: null,
          status: { not: ConsentStatus.REVOKED },
        },
        data: { status: ConsentStatus.REVOKED },
      });
      if (!changed.count)
        throw new ConflictException('الموافقة مستخدمة أو مسحوبة بالفعل');
      return tx.consentForm.findUniqueOrThrow({ where: { hospitalId, id } });
    });
  }
}
