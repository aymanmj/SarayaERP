// src/notifications/notifications.listener.ts

import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { NotificationsService } from './notifications.service';
import { MessagingHubService } from './messaging-hub.service';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionService } from '../common/encryption/encryption.service';
import { InvoiceIssuedEvent } from '../billing/events/invoice-issued.event';
import { DispenseCompletedEvent } from '../pharmacy/events/dispense-completed.event';
// ✅ الاستيرادات الجديدة
import { LabOrderCreatedEvent } from '../labs/events/lab-order-created.event';
import { RadiologyOrderCreatedEvent } from '../radiology/events/radiology-order-created.event';

interface LabResultVerifiedEvent {
  hospitalId: number;
  labOrderId: number;
  patientId: number;
  testCode: string;
  value: number;
  unit: string;
  verifiedAt: Date;
}

interface ClinicalVarianceCdssEvent {
  hospitalId: number;
  patientId: number;
  alertId: number;
  alertType: string;
  severity: string;
  acknowledgedById: number;
  overrideReason: string;
}

const LAB_DEDUP_TTL_MS = 10 * 60 * 1000;

@Injectable()
export class NotificationListener {
  private readonly logger = new Logger(NotificationListener.name);
  private readonly recentLabOrderAlerts = new Map<string, number>();

  constructor(
    private readonly notifications: NotificationsService,
    private readonly messagingHub: MessagingHubService,
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
  ) {}

  private shouldNotifyLabOrder(
    hospitalId: number,
    labOrderId: number,
  ): boolean {
    const now = Date.now();
    for (const [key, expiresAt] of this.recentLabOrderAlerts.entries()) {
      if (expiresAt <= now) {
        this.recentLabOrderAlerts.delete(key);
      }
    }
    const dedupKey = `${hospitalId}:${labOrderId}`;
    if (this.recentLabOrderAlerts.has(dedupKey)) {
      return false;
    }
    this.recentLabOrderAlerts.set(dedupKey, now + LAB_DEDUP_TTL_MS);
    return true;
  }

  @OnEvent('invoice.issued')
  async handleInvoiceIssued(event: InvoiceIssuedEvent) {
    await this.notifications.notifyRoles(
      event.hospitalId,
      ['ACCOUNTANT', 'ADMIN', 'CASHIER'],
      'فاتورة جديدة',
      `تم إصدار فاتورة جديدة للمريض بمبلغ ${event.totalAmount}`,
      `/billing/invoices/${event.invoiceId}`,
    );
  }

  @OnEvent('pharmacy.dispense_completed')
  async handleDispense(event: DispenseCompletedEvent) {
    if (event.partialClosureInvoiceId == null) return;
    await this.notifications.notifyRoles(
      event.hospitalId,
      ['ACCOUNTANT', 'ADMIN'],
      'تصحيح فاتورة وصفة مصروفة جزئيًا',
      `راجع الكميات المسلّمة وأرسل طلب التصحيح للفاتورة #${event.partialClosureInvoiceId}`,
      `/billing/invoices/${event.partialClosureInvoiceId}`,
    );
  }

  // ✅ 3. تنبيه عند طلب تحليل جديد
  @OnEvent('lab.order_created')
  async handleLabOrder(event: LabOrderCreatedEvent) {
    await this.notifications.notifyRoles(
      event.hospitalId,
      ['LAB_TECH', 'ADMIN'], // إشعار لفني المختبر
      'طلب تحليل جديد',
      `طلب د. ${event.doctorName} عدد ${event.testsCount} تحليل للمريض ${event.patientName}`,
      '/lab', // رابط لصفحة المعمل
    );
  }

  // ✅ 4. تنبيه عند طلب أشعة جديد
  @OnEvent('radiology.order_created')
  async handleRadiologyOrder(event: RadiologyOrderCreatedEvent) {
    await this.notifications.notifyRoles(
      event.hospitalId,
      ['CASHIER', 'ACCOUNTANT', 'ADMIN'],
      'طلب أشعة جديد',
      `طلب د. ${event.doctorName} فحص (${event.studyName}) للمريض ${event.patientName}`,
      '/cashier',
    );
  }

  // ✅ 5. تنبيه الجودة - الإبلاغ عن حادث
  @OnEvent('quality.incident_reported')
  async handleIncidentReported(event: {
    hospitalId: number;
    incidentId: number;
    incidentNumber: string;
    severity: string;
    isAnonymous?: boolean;
    reporterName?: string;
  }) {
    const reporterLabel = event.isAnonymous
      ? 'بلاغ مجهول الهوية'
      : event.reporterName || 'مستخدم النظام';
    await this.notifications.notifyRoles(
      event.hospitalId,
      ['QUALITY_MANAGER', 'ADMIN'],
      'حادثة سريرية جديدة',
      `تم الإبلاغ عن حادثة (${event.incidentNumber}) بخطورة ${event.severity} بواسطة ${reporterLabel}`,
      '/quality?tab=incidents&incidentId=' + event.incidentId,
    );
  }

  // ✅ 6. تنبيه الجودة - تكليف CAPA
  @OnEvent('quality.capa_added')
  async handleCapaAdded(event: {
    hospitalId: number;
    assignedToName: string;
    incidentId: number;
  }) {
    await this.notifications.notifyRoles(
      event.hospitalId,
      ['QUALITY_MANAGER', 'ADMIN'],
      'إجراء CAPA جديد',
      `تم تكليف ${event.assignedToName} بإجراء تصحيحي لحادثة ${event.incidentId}`,
      '/quality?tab=my-capa&incidentId=' + event.incidentId,
    );
  }

  // ✅ 7. إشعار اعتماد نتائج المختبر (مع منع التكرار لكل طلب + حماية خصوصية المريض PHI)
  @OnEvent('lab.result_verified')
  async handleLabResultVerified(event: LabResultVerifiedEvent) {
    try {
      if (!this.shouldNotifyLabOrder(event.hospitalId, event.labOrderId)) {
        return;
      }

      const [patient, labOrder] = await Promise.all([
        this.prisma.patient.findFirst({
          where: { id: event.patientId, hospitalId: event.hospitalId },
          select: {
            fullName: true,
            email: true,
            phone: true,
            telegramChatId: true,
          },
        }),
        this.prisma.labOrder.findUnique({
          where: { id: event.labOrderId },
          select: {
            id: true,
            order: {
              select: {
                hospitalId: true,
                orderedById: true,
              },
            },
          },
        }),
      ]);

      if (
        labOrder?.order &&
        labOrder.order.hospitalId === event.hospitalId &&
        labOrder.order.orderedById
      ) {
        await this.notifications.create(
          event.hospitalId,
          labOrder.order.orderedById,
          'اعتماد نتيجة تحليل مخبري',
          `تم اعتماد نتائج طلب المختبر رقم #${event.labOrderId}.`,
          '/lab',
        );
      }

      if (!patient) {
        return;
      }

      const email = patient.email
        ? this.encryption.decrypt(patient.email)
        : null;
      const phone = patient.phone
        ? this.encryption.decrypt(patient.phone)
        : null;

      await this.messagingHub.dispatchClinicalEventToEnabledChannels(
        event.hospitalId,
        {
          subject: 'نتائج التحاليل المخبرية جاهزة — نظام السرايا الطبي',
          body: 'مرحباً، نتائج التحاليل المخبرية الخاصة بك جاهزة الآن ويمكنك مراجعتها عبر بوابة المريض أو المستشفى.',
          eventType: 'LAB_RESULT_VERIFIED',
          metadata: { labOrderId: event.labOrderId },
          email,
          phone,
          telegramChatId: patient.telegramChatId,
        },
      );
    } catch (err) {
      this.logger.warn(
        `Failed to dispatch lab.result_verified notification: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  // ✅ 8. تنبيه تجاوز قرار سريري حرج (CDSS Override — بدون بيانات تعريف المريض PHI)
  @OnEvent('clinical.variance.cdss')
  async handleCdssVariance(event: ClinicalVarianceCdssEvent) {
    try {
      const title = 'تجاوز تنبيه سريري حرج (CDSS)';
      const message = `تم تجاوز تنبيه سريري رقم #${event.alertId} (${event.alertType}) بدرجة خطورة ${event.severity}.`;

      await this.notifications.notifyRoles(
        event.hospitalId,
        ['ADMIN', 'QUALITY_MANAGER'],
        title,
        message,
        '/quality',
      );

      await this.messagingHub.dispatchClinicalEventToEnabledChannels(
        event.hospitalId,
        {
          subject: title,
          body: message,
          eventType: 'CDSS_CRITICAL_OVERRIDE',
          metadata: {
            alertId: event.alertId,
            alertType: event.alertType,
            severity: event.severity,
          },
          allowDefaultOpsChat: true,
        },
      );
    } catch (err) {
      this.logger.warn(
        `Failed to dispatch clinical.variance.cdss notification: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
