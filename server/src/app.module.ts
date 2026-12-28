import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler'; // ✅ Rate Limiting

import { AiCodingModule } from './clinical/ai-coding/ai-coding.module';
import { TelehealthModule } from './clinical/telehealth/telehealth.module';
import { RegistriesModule } from './clinical/registries/registries.module';
import { SchedulingModule } from './clinical/scheduling/scheduling.module';
import { AuthModule } from './auth/auth.module';
import { AdmissionModule } from './admission/admission.module';
import { PatientsModule } from './patients/patients.module';
import { EncountersModule } from './encounters/encounters.module';
import { VisitsModule } from './visits/visits.module';
import { OrdersModule } from './orders/orders.module';
import { BedsModule } from './beds/beds.module';
import { BillingModule } from './billing/billing.module';
import { PharmacyModule } from './pharmacy/pharmacy.module';
import { AuditModule } from './audit/audit.module';
import { AppointmentsModule } from './appointments/appointments.module';
import { LabModule } from './labs/labs.module';
import { BloodBankModule } from './blood-bank/blood-bank.module';
import { RadiologyModule } from './radiology/radiology.module';
import { LabOrdersModule } from './lab-orders/lab-orders.module';
import { CashierModule } from './cashier/cashier.module';
import { PaymentGatewayModule } from './payment-gateway/payment-gateway.module';
import { FinancialYearsModule } from './financial-years/financial-years.module';
import { SettingsModule } from './settings/settings.module';
import { AccountingModule } from './accounting/accounting.module';
import { VouchersModule } from './accounting/vouchers/vouchers.module';
import { SuppliersModule } from './suppliers/suppliers.module';
import { PurchasesModule } from './purchases/purchases.module';
import { InventoryModule } from './inventory/inventory.module';
import { CronModule } from './cron/cron.module';
import { DiagnosisModule } from './diagnosis/diagnosis.module';
import { VitalsModule } from './vitals/vitals.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { ServicesModule } from './services/services.module';
import { UsersModule } from './users/users.module';
import { PayrollModule } from './payroll/payroll.module';
import { AttendanceModule } from './attendance/attendance.module';
import { InsuranceModule } from './insurance/insurance.module';
import { HealthModule } from './health/health.module';
import { NursingModule } from './nursing/nursing.module';
import { HrModule } from './hr/hr.module';
import { SurgeryModule } from './surgery/surgery.module';
import { AssetsModule } from './assets/assets.module';
import { ReportsModule } from './reports/reports.module';
import { PriceListsModule } from './price-lists/price-lists.module';
import { NotificationsModule } from './notifications/notifications.module';
import { IntegrationModule } from './integration/integration.module';
import { DeveloperModule } from './integration/developer/developer.module';
import { TriageModule } from './triage/triage.module';
import { DepartmentsModule } from './departments/departments.module';
import { SpecialtiesModule } from './specialties/specialties.module';
import { ClinicalModule } from './clinical/clinical.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { PatientPortalModule } from './patient-portal/patient-portal.module';
import { PdfModule } from './pdf/pdf.module';
import { CDSSModule } from './cdss/cdss.module'; // ✅ [NEW] نظام دعم القرار السريري
import { WebsocketModule } from './websocket/websocket.module'; // ✅ [NEW] WebSocket for real-time updates
import { ObGynModule } from './modules/obgyn/obgyn.module'; // ✅ [NEW] Obstetric Module
import { ConsentFormsModule } from './modules/clinical/consent-forms/consent-forms.module'; // ✅ [NEW] Consent Forms
import { CommissionModule } from './commission/commission.module'; // ✅ [NEW] Commission Rules
import { AuditInterceptor } from './audit/audit.interceptor';
import { StaffRealtimeBus } from './websocket/staff-realtime.bus';
import { ClsModule } from 'nestjs-cls';
import { VaultModule } from './common/vault/vault.module';
import { EncryptionModule } from './common/encryption/encryption.module';
import vaultLoader from './common/vault/vault.loader';

// Services & Controllers
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { SoftDeleteService } from './common/soft-delete.service';
import { LicensingModule } from './licensing/licensing.module';
import { EventsGateway } from './events/events.gateway';
import { JwtService } from '@nestjs/jwt';
import { PrometheusModule } from '@willsoto/nestjs-prometheus'; // ✅ Monitoring
import { BackupModule } from './backup/backup.module';
import { SystemSettingsModule } from './system-settings/system-settings.module';
import { ClinicalNotesModule } from './clinical-notes/clinical-notes.module';
import { ReferralModule } from './referral/referral.module';
import { NoteTemplatesModule } from './note-templates/note-templates.module';
import { TransfersModule } from './transfers/transfers.module';
import { IcuModule } from './icu/icu.module';
import { ClinicalProfileModule } from './clinical-profile/clinical-profile.module';
import { DischargeSummaryModule } from './discharge-summary/discharge-summary.module';
import { OrderSetsModule } from './order-sets/order-sets.module'; // ✅ [NEW] Phase 3: Order Sets
import { ClinicalPathwaysModule } from './clinical-pathways/clinical-pathways.module'; // ✅ [NEW] Phase 3: Clinical Pathways
import { TerminologyModule } from './terminology/terminology.module'; // ✅ [NEW] Terminology Service
import { TenantModule } from './common/tenant/tenant.module'; // ✅ [NEW] Phase 1: Multi-Tenancy
import { RcmModule } from './rcm/rcm.module'; // ✅ [NEW] Phase 1: Revenue Cycle Management
import { NphiesModule } from './integration/nphies/nphies.module'; // ✅ [NEW] Phase 1: NPHIES (Saudi eClaims)
import { StartupSecurityValidator } from './common/security/startup-security.validator';
import { CsrfOriginGuard } from './common/security/csrf-origin.guard'; // ✅ [NEW] Security Guard
import { SarayaThrottlerGuard } from './common/security/sensitive-throttle';
import { RedisThrottlerStorage } from './common/security/redis-throttler.storage';
import { ConnectivityModule } from './common/services/connectivity.module'; // ✅ [NEW] Offline-First: Internet Connectivity Monitor
import { QualityModule } from './quality/quality.module'; // ✅ [NEW] Quality & Patient Safety — Incident/CAPA
import { ArchiveModule } from './archive/archive.module'; // ✅ [NEW] Electronic Archiving & Official Correspondence DMS

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: process.env.NODE_ENV === 'test',
      load: [vaultLoader],
    }),
    ClsModule.forRoot({
      global: true,
      middleware: {
        mount: true,
        setup: (
          cls,
          req: {
            headers?: Record<string, string | string[] | undefined>;
            ip?: string;
            connection?: { remoteAddress?: string };
            socket?: { remoteAddress?: string };
          },
        ) => {
          const forwardedHeader = req.headers?.['x-forwarded-for'];
          const forwarded = Array.isArray(forwardedHeader)
            ? forwardedHeader[0]
            : forwardedHeader;
          cls.set(
            'ipAddress',
            forwarded
              ? forwarded.split(',')[0].trim()
              : req.ip ||
                  req.connection?.remoteAddress ||
                  req.socket?.remoteAddress ||
                  'unknown',
          );
        },
      },
    }),
    PrismaModule,
    EventEmitterModule.forRoot(),
    ConnectivityModule, // ✅ [NEW] Offline-First: Internet status monitoring
    ScheduleModule.forRoot(),
    PrometheusModule.register(), // ✅ Expose /metrics
    VaultModule,
    EncryptionModule,
    TenantModule, // ✅ [NEW] Phase 1: Multi-Tenancy & Organization Management

    // ✅ Rate Limiting Configuration (Redis-backed across replicas with local fallback)
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        storage: new RedisThrottlerStorage(config),
        skipIf: () =>
          process.env.DISABLE_THROTTLER === 'true' &&
          process.env.NODE_ENV !== 'production',
        throttlers: [
          {
            name: 'short',
            ttl: 1000, // 1 second
            limit:
              process.env.DISABLE_THROTTLER === 'true' &&
              process.env.NODE_ENV !== 'production'
                ? 9999999
                : 100,
          },
          {
            name: 'medium',
            ttl: 10000, // 10 seconds
            limit:
              process.env.DISABLE_THROTTLER === 'true' &&
              process.env.NODE_ENV !== 'production'
                ? 9999999
                : 200,
          },
          {
            name: 'long',
            ttl: 60000, // 1 minute
            limit:
              process.env.DISABLE_THROTTLER === 'true' &&
              process.env.NODE_ENV !== 'production'
                ? 9999999
                : 1000,
          },
        ],
      }),
    }),

    // Core Modules
    HealthModule,
    SettingsModule,
    AuthModule,
    AuditModule,

    // Medical & Clinical
    AiCodingModule,
    TelehealthModule,
    RegistriesModule,
    SchedulingModule,
    AdmissionModule,
    PatientsModule,
    EncountersModule,
    VisitsModule,
    AppointmentsModule,
    DiagnosisModule,
    VitalsModule,
    NursingModule,
    SurgeryModule,
    TriageModule,

    // Services
    OrdersModule,
    LabModule,
    BloodBankModule,
    LabOrdersModule,
    RadiologyModule,
    BedsModule,
    ServicesModule,
    PdfModule,
    LicensingModule,

    // Inventory & Pharmacy
    PharmacyModule,
    InventoryModule,
    SuppliersModule,
    PurchasesModule,

    // Finance & Billing
    BillingModule,
    CashierModule,
    PaymentGatewayModule,
    AccountingModule,
    VouchersModule,
    FinancialYearsModule,
    PayrollModule,
    InsuranceModule,
    AssetsModule,
    PriceListsModule,
    RcmModule, // ✅ [NEW] Phase 1: Revenue Cycle Management

    // HR
    AttendanceModule,
    UsersModule,
    HrModule,

    ClinicalModule,
    CDSSModule, // ✅ [NEW] نظام دعم القرار السريري
    ObGynModule,
    ConsentFormsModule, // ✅ [NEW] Consent Forms
    ClinicalNotesModule, // ✅ [NEW] Clinical Notes
    ClinicalProfileModule, // ✅ [NEW] Patient Clinical Profile (EMR)
    OrderSetsModule, // ✅ [NEW] Phase 3: Order Sets
    ClinicalPathwaysModule, // ✅ [NEW] Phase 3: Clinical Pathways
    TerminologyModule, // ✅ [NEW] Phase 2: Terminology Service

    // Departments & Specialties
    DepartmentsModule,
    SpecialtiesModule,

    // Reports
    ReportsModule,
    CommissionModule, // ✅ [NEW] Doctor Commission Rules
    ReferralModule, // ✅ [NEW] Doctor Referral System
    NoteTemplatesModule, // ✅ [NEW] Clinical Note Templates

    // Real-time Communication
    WebsocketModule, // ✅ [NEW] WebSocket for real-time nursing updates

    // System
    CronModule,
    DashboardModule,
    NotificationsModule,
    IntegrationModule,
    DeveloperModule,
    NphiesModule, // ✅ [NEW] Phase 1: NPHIES Saudi eClaims Integration
    AnalyticsModule,
    BackupModule, // ✅ [NEW] Backup & Restore
    PatientPortalModule,
    SystemSettingsModule,
    TransfersModule,
    IcuModule,
    DischargeSummaryModule, // 👈 Phase 5: Patient Access
    QualityModule, // ✅ [NEW] Quality & Patient Safety — Clinical Incident / CAPA
    ArchiveModule, // ✅ [NEW] Electronic Archiving & Correspondence DMS
  ],
  controllers: [AppController],
  providers: [
    AppService,
    SoftDeleteService,
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditInterceptor,
    },
    // ✅ Rate Limiting Guard (global)
    {
      provide: APP_GUARD,
      useClass: SarayaThrottlerGuard,
    },
    // ✅ CSRF Origin / Sec-Fetch-Site Guard for cookie-authenticated mutations
    {
      provide: APP_GUARD,
      useClass: CsrfOriginGuard,
    },
    EventsGateway,
    StaffRealtimeBus,
    JwtService,
    StartupSecurityValidator, // ✅ Validates secrets on startup
  ],
})
export class AppModule {}
