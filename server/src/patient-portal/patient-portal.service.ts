/**
 * Patient Portal — Core Service Layer
 *
 * Enterprise business logic for all patient-facing operations.
 * Every method enforces patient-scoped data isolation.
 *
 * Architecture:
 * Controller → Service → PrismaService
 *              ↕
 *         PatientOtpService (Auth)
 *         FhirService (FHIR Export)
 */

import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { Prisma } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PatientOtpService } from './auth/patient-otp.service';
import { AppointmentsService } from '../appointments/appointments.service';
import { PatientJwtPayload } from './interfaces/patient-context.interface';
import { VaultService } from '../common/vault/vault.service';
import { Money } from '../common/utils/money.util';
import { resolveHospitalDisplayName } from '../common/utils/hospital-identity.util';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';

@Injectable()
export class PatientPortalService {
  private readonly logger = new Logger(PatientPortalService.name);

  // Token Configuration
  private readonly ACCESS_TOKEN_TTL = '15m';
  private readonly REFRESH_TOKEN_DAYS = 30;
  // Portal Policy: minimum hours before appointment to allow cancellation
  private readonly MIN_CANCEL_HOURS = 2;

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private configService: ConfigService,
    private otpService: PatientOtpService,
    private appointmentsService: AppointmentsService,
    private vaultService: VaultService,
  ) {}

  // ===========================================
  //  AUTH: OTP + Token Management
  // ===========================================

  async requestOtp(mrn: string, phone: string) {
    return this.otpService.requestOtp(mrn, phone);
  }

  async requestTelegramLink(patientId: number) {
    return this.otpService.createTelegramLink(patientId);
  }

  async verifyOtpAndLogin(mrn: string, code: string) {
    const patient = await this.otpService.verifyOtp(mrn, code);

    const hospital =
      patient.hospitalId && this.prisma.hospital?.findUnique
        ? await this.prisma.hospital.findUnique({
            where: { id: patient.hospitalId },
            select: {
              name: true,
              nameAr: true,
              displayName: true,
              displayNameAr: true,
            },
          })
        : null;
    const hospitalName = resolveHospitalDisplayName(hospital, 'ar');

    const accessToken = await this.generateAccessToken(patient);
    const refreshToken = await this.generateRefreshToken(patient.id);

    return {
      accessToken,
      refreshToken,
      patient: {
        id: patient.id,
        fullName: patient.fullName,
        mrn: patient.mrn,
        ...(hospitalName ? { hospitalName } : {}),
      },
    };
  }

  async refreshTokens(incomingRt: string) {
    if (!incomingRt) throw new ForbiddenException('Refresh token مطلوب');

    const [idStr, token] = incomingRt.split('.');
    const id = Number(idStr);
    if (isNaN(id) || !token) throw new ForbiddenException('صيغة غير صحيحة');

    const rtRecord = await this.prisma.patientRefreshToken.findUnique({
      where: { id },
      include: {
        patient: {
          select: {
            id: true,
            fullName: true,
            mrn: true,
            hospitalId: true,
            isActive: true,
          },
        },
      },
    });

    if (!rtRecord) throw new ForbiddenException('Token غير موجود');

    // Reuse detection
    if (rtRecord.revoked) {
      // Potential theft — revoke ALL patient tokens
      await this.prisma.patientRefreshToken.updateMany({
        where: { patientId: rtRecord.patientId },
        data: { revoked: true },
      });
      this.logger.warn(
        `🚨 Refresh token reuse detected for Patient/${rtRecord.patientId}`,
      );
      throw new ForbiddenException(
        'تم اكتشاف إعادة استخدام — تم تسجيل الخروج من جميع الأجهزة',
      );
    }

    // Verify hash
    const isMatch = await bcrypt.compare(token, rtRecord.hashedToken);
    if (!isMatch) throw new ForbiddenException('Token غير صالح');

    // Check expiry
    if (new Date() > rtRecord.expiresAt) {
      await this.prisma.patientRefreshToken.update({
        where: { id },
        data: { revoked: true },
      });
      throw new ForbiddenException('Token منتهي الصلاحية');
    }

    // Check patient is still active
    if (!rtRecord.patient.isActive) {
      throw new ForbiddenException('الحساب معطّل');
    }

    // Rotate: revoke old, generate new
    await this.prisma.patientRefreshToken.update({
      where: { id },
      data: { revoked: true, replacedByToken: 'ROTATED' },
    });

    const patient = rtRecord.patient;
    const newAccessToken = await this.generateAccessToken(patient);
    const newRefreshToken = await this.generateRefreshToken(patient.id);

    return { accessToken: newAccessToken, refreshToken: newRefreshToken };
  }

  async logout(patientId: number, refreshToken?: string) {
    if (refreshToken) {
      const [idStr] = refreshToken.split('.');
      const id = Number(idStr);
      if (!isNaN(id)) {
        await this.prisma.patientRefreshToken.updateMany({
          where: { id, patientId },
          data: { revoked: true },
        });
      }
    } else {
      // Revoke all sessions
      await this.prisma.patientRefreshToken.updateMany({
        where: { patientId },
        data: { revoked: true },
      });
    }
    return { message: 'تم تسجيل الخروج بنجاح' };
  }

  // ===========================================
  //  PROFILE
  // ===========================================

  /**
   * Get patient profile.
   * @param patientId from JWT sub
   * @param hospitalId from JWT hospitalId — validates multi-tenant ownership
   */
  async getProfile(patientId: number, hospitalId?: number) {
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
      select: {
        id: true,
        mrn: true,
        fullName: true,
        dateOfBirth: true,
        gender: true,
        phone: true,
        email: true,
        address: true,
        hospitalId: true,
        isActive: true,
        createdAt: true,
        telegramChatId: true,
        hospital: {
          select: {
            id: true,
            name: true,
            nameAr: true,
            displayName: true,
            displayNameAr: true,
          },
        },
        insurancePolicy: {
          select: {
            id: true,
            provider: { select: { id: true, name: true } },
            plan: { select: { id: true, name: true } },
          },
        },
        allergies: {
          select: { id: true, allergen: true, severity: true, reaction: true },
        },
      },
    });

    if (!patient) throw new NotFoundException('المريض غير موجود');

    // Multi-tenant verification: JWT hospitalId must match patient record
    if (hospitalId && patient.hospitalId !== hospitalId) {
      this.logger.warn(
        `🚫 Cross-hospital access attempt: JWT hospital=${hospitalId}, patient hospital=${patient.hospitalId}`,
      );
      throw new NotFoundException('المريض غير موجود');
    }

    const { telegramChatId, ...patientData } = patient;

    return {
      ...patientData,
      hasTelegramLinked: !!telegramChatId,
    };
  }

  // ===========================================
  //  MEDICAL RECORDS
  // ===========================================

  async getVitals(patientId: number, page = 1, limit = 20) {
    const skip = (page - 1) * limit;

    const where = { encounter: { patientId } };
    const [items, totalCount] = await this.prisma.$transaction([
      this.prisma.vitalSign.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          encounter: { select: { id: true, type: true, createdAt: true } },
        },
      }),
      this.prisma.vitalSign.count({ where }),
    ]);

    return {
      items,
      meta: {
        totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
      },
    };
  }

  async getVitalById(patientId: number, vitalId: number) {
    const vital = await this.prisma.vitalSign.findUnique({
      where: { id: vitalId },
      include: {
        encounter: { select: { id: true, patientId: true, type: true } },
      },
    });

    if (!vital || vital.encounter?.patientId !== patientId) {
      throw new NotFoundException('السجل غير موجود');
    }
    return vital;
  }

  async getLabResults(patientId: number, page = 1, limit = 20) {
    const skip = (page - 1) * limit;

    const where: Prisma.LabOrderWhereInput = {
      order: { encounter: { patientId } },
      resultStatus: 'COMPLETED',
    };

    const [items, totalCount] = await this.prisma.$transaction([
      this.prisma.labOrder.findMany({
        where,
        skip,
        take: limit,
        orderBy: { id: 'desc' },
        include: {
          test: { select: { id: true, name: true, code: true } },
          results: true,
          order: {
            select: {
              encounter: { select: { id: true, createdAt: true } },
            },
          },
        },
      }),
      this.prisma.labOrder.count({ where }),
    ]);

    return {
      items,
      meta: {
        totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
      },
    };
  }

  async getLabResultById(patientId: number, labOrderId: number) {
    const labOrder = await this.prisma.labOrder.findUnique({
      where: { id: labOrderId },
      include: {
        test: true,
        results: true,
        order: {
          select: {
            encounter: { select: { id: true, patientId: true } },
          },
        },
      },
    });

    if (!labOrder || labOrder.order?.encounter?.patientId !== patientId) {
      throw new NotFoundException('النتيجة غير موجودة');
    }
    return labOrder;
  }

  async getMedications(patientId: number) {
    return this.prisma.prescription.findMany({
      where: {
        patientId,
        status: { notIn: ['CANCELLED', 'DRAFT'] },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                genericName: true,
                strength: true,
                form: true,
              },
            },
          },
        },
        doctor: { select: { id: true, fullName: true } },
      },
    });
  }

  async getAllergies(patientId: number) {
    return this.prisma.patientAllergy.findMany({
      where: { patientId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getDiagnoses(patientId: number) {
    return this.prisma.patientProblem.findMany({
      where: { patientId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getEncounters(patientId: number, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const where = {
      patientId,
      status: { not: 'CANCELLED' as const }, // Hide cancelled encounters from patient view
    };

    const [items, totalCount] = await this.prisma.$transaction([
      this.prisma.encounter.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          doctor: { select: { id: true, fullName: true } },
          department: { select: { id: true, name: true } },
        },
      }),
      this.prisma.encounter.count({ where }),
    ]);

    return {
      items,
      meta: {
        totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
      },
    };
  }

  async getEncounterById(patientId: number, encounterId: number) {
    const encounter = await this.prisma.encounter.findUnique({
      where: { id: encounterId },
      include: {
        doctor: { select: { id: true, fullName: true } },
        department: { select: { id: true, name: true } },
        vitalSigns: { orderBy: { createdAt: 'desc' } },
      },
    });

    if (!encounter || encounter.patientId !== patientId) {
      throw new NotFoundException('الزيارة غير موجودة');
    }
    return encounter;
  }

  // ===========================================
  //  APPOINTMENTS
  // ===========================================

  async getAppointments(patientId: number, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const where = { patientId };

    const [items, totalCount] = await this.prisma.$transaction([
      this.prisma.appointment.findMany({
        where,
        skip,
        take: limit,
        orderBy: { scheduledStart: 'desc' },
        include: {
          doctor: { select: { id: true, fullName: true } },
          department: { select: { id: true, name: true } },
        },
      }),
      this.prisma.appointment.count({ where }),
    ]);

    return {
      items,
      meta: {
        totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
      },
    };
  }

  async getAppointmentById(patientId: number, appointmentId: number) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: {
        doctor: { select: { id: true, fullName: true } },
        department: { select: { id: true, name: true } },
      },
    });

    if (!appointment || appointment.patientId !== patientId) {
      throw new NotFoundException('الموعد غير موجود');
    }
    return appointment;
  }

  /**
   * Book appointment — DELEGATES to AppointmentsService.
   *
   * Inherits ALL business rules:
   * - Doctor work days validation
   * - Daily appointment limits
   * - Queue number allocation
   * - Overbook policy
   * - Auto encounter + invoice creation
   */
  async bookAppointment(
    patientId: number,
    hospitalId: number,
    dto: {
      doctorId: number;
      departmentId?: number;
      scheduledStart: string;
      reason?: string;
    },
  ) {
    const scheduledStart = new Date(dto.scheduledStart);

    // Portal policy: must be at least 1 hour in the future
    const minBookTime = new Date(Date.now() + 60 * 60 * 1000);
    if (scheduledStart <= minBookTime) {
      throw new BadRequestException(
        'يجب حجز الموعد قبل ساعة على الأقل من الوقت المطلوب',
      );
    }

    // Calculate default slot duration (30 minutes)
    const scheduledEnd = new Date(scheduledStart.getTime() + 30 * 60 * 1000);

    // Delegate to AppointmentsService — inherits work days, limits, queue, billing
    const result = await this.appointmentsService.createAppointment({
      hospitalId,
      patientId,
      doctorId: dto.doctorId,
      departmentId: dto.departmentId,
      scheduledStart,
      scheduledEnd,
      reason: dto.reason,
      notes: 'حجز من بوابة المريض',
      createdByUserId: 0, // System/Portal booking
    });

    this.logger.log(
      `📅 Appointment booked via Portal: Patient/${patientId} → Doctor/${dto.doctorId}`,
    );
    return result;
  }

  /**
   * Cancel appointment — with portal cancellation policy.
   *
   * Policy:
   * - Can only cancel own appointments
   * - Cannot cancel already cancelled or completed appointments
   * - Must cancel at least 2 hours before the appointment
   * - Cannot cancel if the patient has checked in
   *
   * Billing cleanup (encounter + invoices) is delegated to AppointmentsService.
   */
  async cancelAppointment(patientId: number, appointmentId: number) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
    });

    if (!appointment || appointment.patientId !== patientId) {
      throw new NotFoundException('الموعد غير موجود');
    }

    if (appointment.status === 'CANCELLED') {
      throw new BadRequestException('الموعد ملغى بالفعل');
    }

    if (appointment.status === 'COMPLETED') {
      throw new BadRequestException('لا يمكن إلغاء موعد مكتمل');
    }

    if (
      appointment.status === 'CHECKED_IN' ||
      appointment.status === 'CALLED'
    ) {
      throw new BadRequestException('لا يمكن إلغاء الموعد بعد تسجيل الحضور');
    }

    // Cancellation time policy
    const hoursUntilAppointment =
      (appointment.scheduledStart.getTime() - Date.now()) / (1000 * 60 * 60);

    if (hoursUntilAppointment < this.MIN_CANCEL_HOURS) {
      throw new BadRequestException(
        `لا يمكن إلغاء الموعد قبل أقل من ${this.MIN_CANCEL_HOURS} ساعة. يرجى التواصل مع الاستقبال.`,
      );
    }

    const result =
      await this.appointmentsService.cancelPatientAppointmentWithBillingCleanup(
        patientId,
        appointmentId,
      );

    this.logger.log(
      `Portal cancellation: Appointment/${appointmentId} patient=${patientId}`,
    );

    return result;
  }

  // ===========================================
  //  DASHBOARD (Phase 4: single-call summary)
  // ===========================================

  /**
   * Patient Dashboard — single endpoint for all summary data.
   * Reduces mobile app round-trips from 5+ calls to 1.
   * @param hospitalId — optional multi-tenant verification
   */
  async getDashboard(patientId: number, hospitalId?: number) {
    const now = new Date();

    const [
      profile,
      nextAppointment,
      recentLabResults,
      outstandingBalance,
      activeAllergies,
      activeMedications,
      unreadMessages,
      pendingRefills,
    ] = await Promise.all([
      // Profile
      this.prisma.patient.findUnique({
        where: { id: patientId },
        select: {
          id: true,
          mrn: true,
          fullName: true,
          dateOfBirth: true,
          gender: true,
          hospitalId: true,
          insurancePolicy: {
            select: {
              provider: { select: { name: true } },
              plan: { select: { name: true } },
            },
          },
        },
      }),

      // Next upcoming appointment
      this.prisma.appointment.findFirst({
        where: {
          patientId,
          scheduledStart: { gte: now },
          status: { in: ['REQUESTED', 'CONFIRMED'] },
        },
        orderBy: { scheduledStart: 'asc' },
        include: {
          doctor: { select: { id: true, fullName: true } },
          department: { select: { id: true, name: true } },
        },
      }),

      // Last 3 lab results
      this.prisma.labOrder.findMany({
        where: {
          order: { encounter: { patientId } },
          resultStatus: 'COMPLETED',
        },
        take: 3,
        orderBy: { id: 'desc' },
        include: {
          test: { select: { name: true } },
        },
      }),

      // Outstanding balance
      this.prisma.invoice.findMany({
        where: {
          patientId,
          status: { in: ['ISSUED', 'PARTIALLY_PAID'] },
        },
        select: { totalAmount: true, paidAmount: true },
      }),

      // Active allergies
      this.prisma.patientAllergy.findMany({
        where: { patientId },
        select: { allergen: true, severity: true },
      }),

      // Active medications (last 5)
      this.prisma.prescription.findMany({
        where: {
          patientId,
          status: { notIn: ['CANCELLED', 'DRAFT'] },
        },
        take: 5,
        orderBy: { createdAt: 'desc' },
        include: {
          items: {
            include: {
              product: { select: { name: true, genericName: true } },
            },
          },
        },
      }),

      // Unread messages count
      this.prisma.patientMessage.count({
        where: {
          patientId,
          direction: 'DOCTOR_TO_PATIENT',
          isRead: false,
        },
      }),

      // Pending refill requests count
      this.prisma.medicationRefillRequest.count({
        where: {
          patientId,
          status: 'PENDING',
        },
      }),
    ]);

    // Calculate balance using Money
    const totalOutstanding = Money.toDb(
      outstandingBalance.reduce(
        (sum, inv) =>
          Money.addDecimal(
            sum,
            Money.subtractDecimal(inv.totalAmount, inv.paidAmount),
          ),
        Money.decimal(0),
      ),
    );

    // Multi-tenant verification
    if (hospitalId && profile && profile.hospitalId !== hospitalId) {
      this.logger.warn(
        `🚫 Dashboard cross-hospital attempt: JWT=${hospitalId}, patient=${profile.hospitalId}`,
      );
      throw new NotFoundException('المريض غير موجود');
    }

    return {
      profile,
      nextAppointment,
      recentLabResults,
      financial: {
        outstandingBalance: totalOutstanding,
        currency: 'LYD',
        unpaidInvoices: outstandingBalance.length,
      },
      allergies: activeAllergies,
      activeMedications: activeMedications.length,
      messaging: {
        unreadCount: unreadMessages,
      },
      refills: {
        pendingCount: pendingRefills,
      },
      insurance: profile?.insurancePolicy
        ? {
            provider: profile.insurancePolicy.provider?.name,
            plan: profile.insurancePolicy.plan?.name,
          }
        : null,
    };
  }

  // ===========================================
  //  FINANCIAL
  // ===========================================

  async getInvoices(patientId: number, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const where = { patientId };

    const [items, totalCount] = await this.prisma.$transaction([
      this.prisma.invoice.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          status: true,
          totalAmount: true,
          paidAmount: true,
          currency: true,
          createdAt: true,
          encounter: { select: { id: true, type: true } },
        },
      }),
      this.prisma.invoice.count({ where }),
    ]);

    return {
      items,
      meta: {
        totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
      },
    };
  }

  async getInvoiceById(patientId: number, invoiceId: number) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        payments: true,
        charges: {
          include: {
            serviceItem: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!invoice || invoice.patientId !== patientId) {
      throw new NotFoundException('الفاتورة غير موجودة');
    }
    return invoice;
  }

  async getOutstandingBalance(patientId: number) {
    const invoices = await this.prisma.invoice.findMany({
      where: {
        patientId,
        status: { in: ['ISSUED', 'PARTIALLY_PAID'] },
      },
      select: {
        id: true,
        totalAmount: true,
        paidAmount: true,
        status: true,
      },
    });

    const totalOutstanding = Money.toDb(
      invoices.reduce(
        (sum, inv) =>
          Money.addDecimal(
            sum,
            Money.subtractDecimal(inv.totalAmount, inv.paidAmount),
          ),
        Money.decimal(0),
      ),
    );

    return {
      totalOutstanding,
      currency: 'LYD',
      invoiceCount: invoices.length,
      invoices,
    };
  }

  async getPayments(patientId: number, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const where = { invoice: { patientId } };

    const [items, totalCount] = await this.prisma.$transaction([
      this.prisma.payment.findMany({
        where,
        skip,
        take: limit,
        orderBy: { paidAt: 'desc' },
        select: {
          id: true,
          amount: true,
          method: true,
          paidAt: true,
          invoice: { select: { id: true, totalAmount: true } },
        },
      }),
      this.prisma.payment.count({ where }),
    ]);

    return {
      items,
      meta: {
        totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
      },
    };
  }

  async getInsuranceInfo(patientId: number) {
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
      select: {
        insurancePolicy: {
          include: {
            provider: {
              select: { id: true, name: true, phone: true, email: true },
            },
            plan: { select: { id: true, name: true } },
          },
        },
        insuranceMemberId: true,
      },
    });

    if (!patient) throw new NotFoundException('المريض غير موجود');

    return {
      hasInsurance: !!patient.insurancePolicy,
      memberId: patient.insuranceMemberId,
      policy: patient.insurancePolicy,
    };
  }

  // ===========================================
  //  DIRECTORY & SLOTS
  // ===========================================

  async getDepartments(hospitalId: number) {
    return this.prisma.department.findMany({
      where: {
        hospitalId,
        isActive: true,
        name: {
          notIn: ['الموارد البشرية', 'الحسابات', 'الاستقبال العام'],
        },
      },
      select: {
        id: true,
        name: true,
      },
      orderBy: { name: 'asc' },
    });
  }

  async getDoctors(hospitalId: number, departmentId?: number) {
    const where: Prisma.UserWhereInput = {
      hospitalId,
      userRoles: { some: { role: { name: 'DOCTOR' } } },
    };
    if (departmentId) {
      where.departmentId = departmentId;
    }

    return this.prisma.user.findMany({
      where,
      select: {
        id: true,
        fullName: true,
        specialty: true,
        department: { select: { id: true, name: true } },
      },
      orderBy: { fullName: 'asc' },
    });
  }

  async getDoctorAvailableSlots(
    hospitalId: number,
    doctorId: number,
    dateStr: string,
  ) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      throw new BadRequestException('تاريخ الموعد غير صالح');
    }

    const startOfDay = new Date(`${dateStr}T00:00:00Z`);
    const endOfDay = new Date(`${dateStr}T23:59:59.999Z`);
    if (Number.isNaN(startOfDay.getTime())) {
      throw new BadRequestException('تاريخ الموعد غير صالح');
    }

    // Verify doctor exists
    const doctor = await this.prisma.user.findFirst({
      where: {
        id: doctorId,
        hospitalId,
        userRoles: { some: { role: { name: 'DOCTOR' } } },
      },
    });
    if (!doctor) throw new NotFoundException('الطبيب غير موجود');

    // Evaluate real DoctorSchedule & approved LeaveRequest
    const schedule = await this.prisma.doctorSchedule?.findFirst?.({
      where: { hospitalId, doctorId },
      select: {
        workDays: true,
        startTime: true,
        endTime: true,
        slotDuration: true,
        maxPerDay: true,
      },
    });

    const workDays = (schedule?.workDays || '0,1,2,3,4')
      .split(',')
      .map((d) => Number(d.trim()))
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    if (!workDays.includes(startOfDay.getUTCDay())) {
      return [];
    }

    const onApprovedLeave = await this.prisma.leaveRequest?.findFirst?.({
      where: {
        hospitalId,
        userId: doctorId,
        status: 'APPROVED',
        startDate: { lte: endOfDay },
        endDate: { gte: startOfDay },
      },
      select: { id: true },
    });
    if (onApprovedLeave) {
      return [];
    }

    // Get existing appointments for the date
    const existingAppointments = await this.prisma.appointment.findMany({
      where: {
        hospitalId,
        doctorId,
        scheduledStart: { gte: startOfDay, lte: endOfDay },
        status: { in: ['REQUESTED', 'CONFIRMED', 'CHECKED_IN'] },
      },
      select: { scheduledStart: true, scheduledEnd: true },
    });

    if (
      schedule?.maxPerDay &&
      existingAppointments.length >= schedule.maxPerDay
    ) {
      return [];
    }

    const parseMinutes = (
      hhmm: string | null | undefined,
      fallback: number,
    ) => {
      if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm)) return fallback;
      const [h, m] = hhmm.split(':').map(Number);
      if (h < 0 || h > 23 || m < 0 || m > 59) return fallback;
      return h * 60 + m;
    };

    const startMinutes = parseMinutes(schedule?.startTime, 8 * 60);
    const endMinutes = parseMinutes(schedule?.endTime, 16 * 60);
    const slotDuration = Math.min(
      120,
      Math.max(10, schedule?.slotDuration ?? 30),
    );
    if (endMinutes <= startMinutes) {
      return [];
    }

    const bookedIntervals = existingAppointments.map((a) => {
      const s = a.scheduledStart.getTime();
      const e = a.scheduledEnd
        ? a.scheduledEnd.getTime()
        : s + slotDuration * 60_000;
      return { start: s, end: e };
    });

    const slots: { time: string; available: boolean }[] = [];
    const dayStartMs = startOfDay.getTime();

    for (
      let minute = startMinutes;
      minute + slotDuration <= endMinutes;
      minute += slotDuration
    ) {
      const slotStartMs = dayStartMs + minute * 60_000;
      const slotEndMs = slotStartMs + slotDuration * 60_000;

      if (slotStartMs <= Date.now()) continue;

      const overlaps = bookedIntervals.some(
        (b) => slotStartMs < b.end && slotEndMs > b.start,
      );
      if (!overlaps) {
        slots.push({
          time: new Date(slotStartMs).toISOString(),
          available: true,
        });
      }
    }

    return slots;
  }

  // ===========================================
  //  PAYMENTS PROCESSING (SIMULATED)
  // ===========================================

  processPayment(
    ...request: [
      patientId: number,
      invoiceId: number,
      amount: number,
      paymentMethod: string,
    ]
  ): Promise<never> {
    void request;
    // Only a verified settlement callback may record a payment.
    return Promise.reject(
      new BadRequestException(
        'الدفع الإلكتروني غير متاح حتى ربط مزود تحصيل معتمد. يرجى مراجعة الصندوق.',
      ),
    );
  }

  // ===========================================
  //  TOKEN HELPERS (Private)
  // ===========================================

  private async generateAccessToken(patient: {
    id: number;
    mrn: string;
    hospitalId: number;
  }) {
    const payload: PatientJwtPayload = {
      sub: patient.id,
      mrn: patient.mrn,
      hospitalId: patient.hospitalId,
      role: 'PATIENT',
      type: 'access',
      aud: 'patient-portal',
    };

    const kid = this.vaultService.getActiveKeyId();
    const secret = await this.vaultService.getKeyOrSecret(kid);

    return this.jwtService.signAsync(payload, {
      secret,
      expiresIn: this.ACCESS_TOKEN_TTL,
      issuer: 'saraya-patient', // Enforce Patient Token Segregation
      header: { kid, alg: 'HS256' },
    });
  }

  private async generateRefreshToken(patientId: number) {
    const token = crypto.randomBytes(32).toString('hex');
    const hash = await bcrypt.hash(token, 10);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + this.REFRESH_TOKEN_DAYS);

    const record = await this.prisma.patientRefreshToken.create({
      data: {
        patientId,
        hashedToken: hash,
        expiresAt,
      },
    });

    return `${record.id}.${token}`;
  }
}
