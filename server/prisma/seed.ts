// prisma/seed.ts
import {obServices} from '../src/modules/obgyn/utils/ob-services';

import {
  PrismaClient,
  AccountType,
  ProductType,
  ServiceType,
  SystemAccountKey,
  ShiftType,
  TerminologySystem,
} from '@prisma/client';
import { readFile } from 'node:fs/promises';
import * as bcrypt from 'bcrypt';

import { seedCDSS } from './seeds/seed-cdss';
import { seedMedicalData } from './seeds/data/seed-medical-data';
import { seedLabRadiology } from './seeds/seed-lab-radiology';
import { seedTerminology } from './seed-terminology';

const prisma = new PrismaClient();
const isProduction =
  process.env.NODE_ENV === 'production' &&
  process.env.SARAYA_DEPLOYMENT_MODE !== 'demo';

async function bootstrapProduction() {
  await prisma.$transaction(
    async (tx) => {
      // Serialize first boot across application instances. A populated database
      // keeps its existing accounts and does not require the bootstrap secret.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('saraya.production-bootstrap', 0))`;
      if (await tx.user.findFirst({ select: { id: true } })) {
        return;
      }

      const passwordPath =
        process.env.SARAYA_BOOTSTRAP_PASSWORD_FILE ||
        '/app/data/keys/bootstrap-admin-password';
      let password: string;
      try {
        password = (await readFile(passwordPath, 'utf8')).trim();
      } catch {
        throw new Error(
          'First production startup requires a readable bootstrap password file.',
        );
      }
      if (
        Buffer.byteLength(password, 'utf8') < 20 ||
        Buffer.byteLength(password, 'utf8') > 72 ||
        /\s/.test(password)
      ) {
        throw new Error(
          'Bootstrap password must contain 20 to 72 UTF-8 bytes without whitespace.',
        );
      }
      const passwordHash = await bcrypt.hash(password, 12);
      const hospital = await main();
      const adminRole = await tx.role.findUniqueOrThrow({
        where: { name: 'ADMIN' },
        select: { id: true },
      });
      await tx.user.create({
        data: {
          hospitalId: hospital.id,
          fullName: 'System Administrator',
          username: 'admin',
          passwordHash,
          isActive: true,
          userRoles: { create: { roleId: adminRole.id } },
        },
      });
      console.log('Production bootstrap administrator created.');
    },
    { timeout: 600_000, maxWait: 10_000 },
  );
}

async function main() {
  console.log('🌱 Starting Enterprise Seeding for Saraya ERP...');

  // ====================================================
  // 1. الأساسيات (المستشفى، الأقسام، الأدوار)
  // ====================================================

  const hospital = await prisma.hospital.upsert({
    where: { code: 'MAIN' },
    update: {
      nameAr: 'مستشفى السرايا الدولي',
      nameEn: 'Saraya International Hospital',
      displayNameAr: 'مستشفى السرايا الدولي',
      displayNameEn: 'Saraya International Hospital',
      legalNameAr: 'مستشفى السرايا الدولي المساهمة',
      legalNameEn: 'Saraya International Hospital JSC',
    },
    create: {
      code: 'MAIN',
      name: 'مستشفى السرايا الدولي',
      nameAr: 'مستشفى السرايا الدولي',
      nameEn: 'Saraya International Hospital',
      displayName: 'Saraya International Hospital',
      displayNameAr: 'مستشفى السرايا الدولي',
      displayNameEn: 'Saraya International Hospital',
      legalNameAr: 'مستشفى السرايا الدولي المساهمة',
      legalNameEn: 'Saraya International Hospital JSC',
      isActive: true,
      printHeaderFooter: true,
    },
  });

  console.log('🏥 Hospital Setup: Done.');

  // ====================================================
  // 1.1. Terminology Starter Pack (Unified coding base)
  // ====================================================
  await seedTerminology(prisma);
  console.log('📚 Terminology Starter Pack: Done.');

  // الأقسام
  const depts = [
    { ar: 'الاستقبال العام', en: 'General Reception' },
    { ar: 'الطوارئ', en: 'Emergency Department' },
    { ar: 'العيادات الخارجية', en: 'Outpatient Clinic' },
    { ar: 'المختبر', en: 'Laboratory' },
    { ar: 'الأشعة', en: 'Radiology' },
    { ar: 'الصيدلية', en: 'Pharmacy' },
    { ar: 'العمليات', en: 'Operating Theatre' },
    { ar: 'العناية المركزة', en: 'Intensive Care Unit' },
    { ar: 'الموارد البشرية', en: 'Human Resources' },
    { ar: 'الحسابات', en: 'Finance & Accounts' },
  ];

  for (let idx = 0; idx < depts.length; idx++) {
    const d = depts[idx];
    const isClinical = !['Human Resources', 'Finance & Accounts'].includes(
      d.en,
    );
    await prisma.department.upsert({
      where: { id: idx + 1 },
      update: {
        name: d.ar,
        nameAr: d.ar,
        nameEn: d.en,
        type: isClinical ? 'CLINICAL' : 'ADMINISTRATIVE',
      },
      create: {
        hospitalId: hospital.id,
        name: d.ar,
        nameAr: d.ar,
        nameEn: d.en,
        type: isClinical ? 'CLINICAL' : 'ADMINISTRATIVE',
      },
    });
  }

  // الأدوار (Roles)
  const rolesData = [
    { name: 'ADMIN', description: 'System Administrator' },
    { name: 'DOCTOR', description: 'Medical Doctor' },
    { name: 'NURSE', description: 'Nursing Staff' },
    { name: 'RECEPTION', description: 'Receptionist' },
    { name: 'PHARMACIST', description: 'Pharmacist' },
    { name: 'ACCOUNTANT', description: 'Accountant' },
    { name: 'CASHIER', description: 'Cashier' },
    { name: 'STORE_KEEPER', description: 'Inventory Manager' },
    { name: 'HR', description: 'Human Resources' },
    { name: 'LAB_TECH', description: 'Lab Technician' },
    { name: 'RAD_TECH', description: 'Radiology Technician' },
    { name: 'IT_ADMIN', description: 'IT & Integration Admin' },
    { name: 'QUALITY_OFFICER', description: 'Quality & Safety Officer' },
    { name: 'RCM_MANAGER', description: 'Revenue Cycle Manager' },
  ];

  for (const r of rolesData) {
    await prisma.role.upsert({
      where: { name: r.name },
      update: {},
      create: { name: r.name, description: r.description, isSystem: true },
    });
  }

  // ====================================================
  // 2. تعريف الصلاحيات القياسية (System Permissions) ✅ [IMPROVED]
  // ====================================================
  const permissionsList = [
    { code: 'cashier:refunds:request', description: 'طلب استرداد مبلغ للمريض' },
    {
      code: 'cashier:refunds:approve',
      description: 'اعتماد أو رفض طلب استرداد',
    },
    {
      code: 'cashier:refunds:execute',
      description: 'تسجيل تنفيذ استرداد مثبت',
    },
    {
      code: 'cashier:sessions:approve',
      description: 'اعتماد فتح الصندوق وتسليم الخزينة وإقفال العد الفعلي',
    },
    {
      code: 'billing:adjustments:request',
      description: 'طلب تصحيح رسوم الإقامة النقدية',
    },
    {
      code: 'billing:adjustments:approve',
      description: 'اعتماد أو رفض تصحيح رسوم الإقامة النقدية',
    },
    // --- الشؤون الإدارية (Admin) ---
    { code: 'admin:dashboard:view', description: 'عرض لوحة تحكم الإدارة' },
    { code: 'admin:settings:manage', description: 'إدارة إعدادات النظام' },
    { code: 'admin:users:manage', description: 'إدارة المستخدمين والأدوار' },
    { code: 'admin:audit:view', description: 'عرض سجلات النظام' },

    // --- الاستقبال والعيادات (Clinical & Reception) ---
    {
      code: 'clinical:dashboard:view',
      description: 'عرض لوحة التحكم السريرية',
    },
    { code: 'clinical:appointments:view', description: 'عرض المواعيد' },
    {
      code: 'clinical:appointments:manage',
      description: 'إدارة وحجز المواعيد',
    },
    {
      code: 'clinical:appointments:status',
      description: 'تحديث حالة الموعد (حضور/إكمال)',
    },
    { code: 'clinical:patients:view', description: 'عرض ملفات المرضى' },
    { code: 'clinical:patients:manage', description: 'إدارة بيانات المرضى' },
    { code: 'clinical:encounters:view', description: 'عرض الزيارات الطبية' },
    { code: 'clinical:encounters:create', description: 'فتح زيارة جديدة' },
    { code: 'clinical:doctor:view', description: 'واجهة الطبيب' },
    { code: 'clinical:diagnoses:manage', description: 'إدارة التشخيصات' },
    { code: 'clinical:vitals:manage', description: 'تسجيل العلامات الحيوية' },

    // --- التمريض والأقسام (Nursing & Inpatient) ---
    {
      code: 'nursing:dashboard:view',
      description: 'عرض لوحة التحكم التمريضية',
    },
    { code: 'nursing:station:view', description: 'الدخول لمحطة التمريض' },
    { code: 'nursing:triage:manage', description: 'إدارة الفرز (Triage)' },
    { code: 'nursing:notes:manage', description: 'إدارة ملاحظات التمريض' },
    { code: 'adt:dashboard:view', description: 'عرض لوحة الدخول والخروج' },
    { code: 'adt:admissions:create', description: 'تسجيل دخول إيواء' },
    { code: 'adt:bed:view', description: 'عرض حالة الأسرة' },
    { code: 'adt:bed:manage', description: 'إدارة وتسكين الأسرة' },

    // --- المختبر (Lab) ---
    { code: 'lab:dashboard:view', description: 'عرض لوحة تحكم المختبر' },
    { code: 'labs:view', description: 'عرض قائمة ونتائج المختبر' },
    { code: 'labs:manage', description: 'إدارة عمليات وعينات المختبر' },
    {
      code: 'lab:specimens:collect',
      description: 'سحب ووسم عينات المختبر بالباركود',
    },
    {
      code: 'lab:specimens:receive',
      description: 'استلام ورفض وتشغيل عينات المختبر',
    },
    {
      code: 'blood-bank:view',
      description: 'عرض مخزون بنك الدم وسجلات التوافق ونقل الدم',
    },
    {
      code: 'blood-bank:inventory:manage',
      description: 'إدارة استلام وفحص وإتلاف وحدات بنك الدم',
    },
    {
      code: 'blood-bank:crossmatch:manage',
      description: 'إجراء واعتماد فحص التوافق وصرف وحدات الدم',
    },
    {
      code: 'blood-bank:transfusion:manage',
      description: 'التحقق المزدوج بجانب السرير وإدارة نقل الدم وتفاعلاته',
    },
    { code: 'lab:requests:view', description: 'عرض طلبات التحليل' },
    { code: 'lab:requests:create', description: 'إنشاء طلب تحليل جديد' },
    { code: 'lab:results:enter', description: 'إدخال نتائج التحاليل' },
    { code: 'lab:results:verify', description: 'اعتماد نتائج التحاليل' },
    { code: 'lab:settings:manage', description: 'إدارة إعدادات المختبر' },

    // --- الأشعة (Radiology) ---
    { code: 'rad:dashboard:view', description: 'عرض لوحة تحكم الأشعة' },
    { code: 'rad:requests:view', description: 'عرض طلبات الأشعة' },
    { code: 'rad:requests:create', description: 'إنشاء طلب أشعة جديد' },
    { code: 'rad:images:upload', description: 'رفع صور الأشعة' },
    { code: 'rad:reports:create', description: 'كتابة تقارير الأشعة' },
    { code: 'rad:settings:manage', description: 'إدارة إعدادات الأشعة' },

    {
      code: 'inventory:counts:post',
      description: 'اعتماد وترحيل الجرد باستقلال عن منفذ العد',
    },
    // --- الصيدلية (Pharmacy) ---
    {
      code: 'pharmacy:stock:adjust',
      description: 'تسوية مخزون الصيدلية بتكلفته المعتمدة',
    },
    {
      code: 'nursing:medications:administer',
      description: 'تنفيذ توثيق إعطاء الأدوية',
    },
    {
      code: 'nursing:medications:override',
      description: 'تجاوز دوائي طارئ موثق',
    },
    {
      code: 'surgery:source:manage',
      description: 'تعيين مخزن مستهلكات العمليات',
    },
    {
      code: 'pharmacy:source:manage',
      description: 'تعيين مخزن الصيدلية ومراجعة مصدر المخزون',
    },
    { code: 'pharmacy:dashboard:view', description: 'عرض لوحة تحكم الصيدلية' },
    { code: 'pharmacy:prescriptions:view', description: 'عرض الوصفات الطبية' },
    {
      code: 'pharmacy:prescriptions:replace',
      description: 'إصدار وصفة بديلة بعد إلغاء الوصفة الأصلية',
    },
    { code: 'pharmacy:dispense', description: 'صرف الأدوية' },
    { code: 'pharmacy:inventory:view', description: 'عرض مخزون الصيدلية' },
    { code: 'pharmacy:inventory:manage', description: 'إدارة مخزون الصيدلية' },
    { code: 'pharmacy:products:manage', description: 'إدارة قائمة الأدوية' },

    // --- العمليات (Surgery) ---
    { code: 'surgery:dashboard:view', description: 'عرض جدول العمليات' },
    { code: 'surgery:schedule:manage', description: 'جدولة العمليات' },
    { code: 'surgery:report:create', description: 'كتابة تقرير العملية' },

    // --- الموارد البشرية (HR) ---
    { code: 'hr:dashboard:view', description: 'عرض لوحة الموارد البشرية' },
    {
      code: 'hr:employees:view',
      description: 'عرض ملفات الموظفين والهيكل الوظيفي',
    },
    { code: 'hr:employees:manage', description: 'إدارة بيانات الموظفين' },
    { code: 'hr:shifts:manage', description: 'إدارة الورديات والمناوبات' },
    { code: 'hr:leave:manage', description: 'إدارة الإجازات' },
    { code: 'hr:leaves:request', description: 'تقديم طلب إجازة للموظف' },
    {
      code: 'hr:credentials:view',
      description: 'عرض تراخيص الكادر الطبي والشهادات الصحية',
    },
    {
      code: 'hr:credentials:manage',
      description: 'تسجيل وتجديد أذونات المزاولة والشهادات الصحية',
    },
    {
      code: 'hr:credentials:verify',
      description: 'اعتماد وتعليق وإلغاء تراخيص الكادر الطبي والشهادات الصحية',
    },
    { code: 'hr:payroll:manage', description: 'إدارة الرواتب' },
    { code: 'hr:attendance:manage', description: 'إدارة الحضور والانصراف' },

    // --- الأرشفة الإلكترونية والصادر والوارد (Archive DMS) ---
    { code: 'archive:view', description: 'عرض الأرشيف الإلكتروني والمراسلات' },
    {
      code: 'archive:manage',
      description: 'إدارة المستندات والإصدارات والتصنيفات',
    },
    {
      code: 'archive:correspondence:route',
      description: 'تسجيل وإحالة المراسلات الصادرة والواردة',
    },
    {
      code: 'archive:delete',
      description: 'حذف المستندات والتصنيفات المؤرشفة',
    },

    // --- الفوترة والحسابات (Billing & Accounting) ---
    {
      code: 'billing:dashboard:view',
      description: 'عرض لوحة الفوترة والإيرادات',
    },
    { code: 'billing:invoices:create', description: 'إصدار الفواتير' },
    { code: 'billing:invoices:view', description: 'عرض سجل الفواتير' },
    {
      code: 'billing:payments:collect',
      description: 'استلام المدفوعات (الكاشير)',
    },
    {
      code: 'billing:insurance:manage',
      description: 'إدارة التأمين والمطالبات',
    },
    {
      code: 'billing:manage',
      description: 'إلغاء وتعديل وإدارة الفواتير بالكامل',
    },

    // --- الكاشير والخزينة (Cashier) ---
    {
      code: 'cashier:view',
      description: 'عرض لوحة الخزينة وقائمة العمل للكاشير',
    },
    {
      code: 'cashier:manage',
      description: 'إجراءات الخزينة واستلام المدفوعات وتفاصيل الفواتير',
    },
    { code: 'acc:dashboard:view', description: 'عرض لوحة المحاسبة' },
    { code: 'acc:entries:view', description: 'عرض القيود المحاسبية' },
    { code: 'acc:entries:create', description: 'إنشاء قيود يومية' },
    { code: 'acc:reports:view', description: 'عرض التقارير المالية' },
    { code: 'acc:year:close', description: 'إقفال السنة المالية' },
    { code: 'acc:cost_centers:manage', description: 'إدارة مراكز التكلفة' },
    {
      code: 'acc:treasury:view',
      description: 'عرض العملات وأسعار الصرف والحسابات البنكية والتسويات',
    },
    {
      code: 'acc:treasury:manage',
      description: 'إدارة العملات وأسعار الصرف وإعداد التسويات البنكية',
    },
    {
      code: 'acc:treasury:approve',
      description:
        'اعتماد أسعار الصرف وإغلاق جلسات التسوية البنكية برقابة 4 عيون',
    },

    // --- المشتريات والمخزون (Purchases & Inventory) ---
    { code: 'purchases:dashboard:view', description: 'عرض لوحة المشتريات' },
    { code: 'purchases:suppliers:manage', description: 'إدارة الموردين' },
    { code: 'purchases:orders:create', description: 'إنشاء أوامر شراء' },
    {
      code: 'purchases:invoices:manage',
      description: 'إدارة فواتير المشتريات',
    },
    { code: 'inventory:dashboard:view', description: 'عرض لوحة المخزون' },
    { code: 'inventory:stock:view', description: 'عرض أرصدة المخزون' },
    { code: 'inventory:stock:manage', description: 'إدارة الجرد والتسويات' },
    {
      code: 'inventory:transfers:manage',
      description: 'إدارة التحويلات المخزنية',
    },

    // --- الأصول (Assets) ---
    { code: 'assets:dashboard:view', description: 'عرض إدارة الأصول' },
    { code: 'assets:manage', description: 'إضافة وإدارة الأصول' },
    { code: 'assets:maintenance:manage', description: 'إدارة الصيانة' },
    {
      code: 'assets:maintenance:report',
      description: 'الإبلاغ عن أعطال الأصول والأجهزة',
    },

    // --- التكامل (Integration) ---
    {
      code: 'integration:manage',
      description: 'إدارة الربط مع الأجهزة والأنظمة',
    },

    // --- الجودة والسلامة والحوكمة (Quality & Governance) ---
    { code: 'quality:view', description: 'عرض بيانات الجودة والسلامة' },
    { code: 'quality:manage', description: 'إدارة الجودة والسلامة' },
    { code: 'clinical-pathways:view', description: 'عرض المسارات السريرية' },
    {
      code: 'clinical-pathways:manage',
      description: 'إدارة المسارات السريرية',
    },
    { code: 'order-sets:view', description: 'عرض مجموعات الأوامر الطبية' },
    { code: 'order-sets:manage', description: 'إدارة مجموعات الأوامر الطبية' },
    { code: 'note-templates:view', description: 'عرض قوالب الملاحظات' },
    { code: 'note-templates:manage', description: 'إدارة قوالب الملاحظات' },
    { code: 'terminology:view', description: 'عرض التصنيفات الطبية' },
    { code: 'cdss:view', description: 'استعراض التنبيهات السريرية (CDSS)' },
    { code: 'cdss:manage', description: 'إدارة وتجاوز التنبيهات السريرية' },

    // --- العناية المركزة والتحويلات (ICU & Transfers) ---
    { code: 'icu:view', description: 'عرض العناية المركزة' },
    { code: 'icu:manage', description: 'إدارة العناية المركزة' },
    { code: 'transfers:view', description: 'عرض التحويلات الطبية' },
    { code: 'transfers:manage', description: 'إدارة التحويلات الطبية' },
    { code: 'clinical-profile:view', description: 'عرض السجل السريري' },
    { code: 'clinical-profile:manage', description: 'إدارة السجل السريري' },
    { code: 'clinical-notes:view', description: 'عرض الملاحظات السريرية' },
    {
      code: 'clinical-notes:manage',
      description: 'إنشاء وتعديل وتوقيع الملاحظات السريرية والملحقات',
    },
    {
      code: 'clinical-notes:cosign',
      description: 'التوقيع المشترك على الملاحظات السريرية',
    },
    { code: 'discharge:view', description: 'عرض ملخص الخروج' },
    { code: 'discharge:manage', description: 'إدارة ملخص الخروج' },
    {
      code: 'telehealth:waiting-room:enter',
      description: 'دخول غرفة انتظار الطب الاتصالي',
    },
    { code: 'patients:manage', description: 'إدارة السجل الوطني للمرضى (MPI)' },
    {
      code: 'patients:merge:request',
      description: 'طلب دمج ملفات المرضى المكررة',
    },
    {
      code: 'patients:merge:approve',
      description: 'اعتماد دمج وفك دمج ملفات المرضى',
    },
    { code: 'patients:death:record', description: 'توثيق وفاة المريض' },
    {
      code: 'patients:death:reverse',
      description: 'طلب واعتماد إلغاء توثيق الوفاة المسجّلة بالخطأ',
    },

    // --- المطالبات المالية (RCM) ---
    { code: 'claims:read', description: 'عرض المطالبات المالية' },
    { code: 'claims:create', description: 'إنشاء المطالبات المالية' },
    { code: 'claims:update', description: 'تعديل المطالبات المالية' },

    // --- الإشعارات ولوحة المتابعة وصلاحيات الكونترولر الشاملة ---
    { code: 'dashboard:view', description: 'عرض لوحة المتابعة الرئيسية' },
    { code: 'notifications:view', description: 'عرض الإشعارات والتنبيهات' },
    { code: 'notifications:manage', description: 'إدارة وقراءة الإشعارات' },
    { code: 'patients:view', description: 'عرض ملفات المرضى' },
    { code: 'encounters:view', description: 'عرض الزيارات والحالات الطبية' },
    {
      code: 'encounters:manage',
      description: 'إدارة الزيارات والحالات الطبية',
    },
    { code: 'appointments:view', description: 'عرض جدول المواعيد' },
    { code: 'appointments:manage', description: 'إدارة المواعيد' },
    { code: 'visits:view', description: 'عرض الزيارات الخارجية' },
    { code: 'visits:manage', description: 'إدارة الزيارات الخارجية' },
    { code: 'vitals:view', description: 'عرض العلامات الحيوية' },
    { code: 'vitals:manage', description: 'تسجيل العلامات الحيوية' },
    { code: 'orders:view', description: 'عرض الطلبات السريرية' },
    { code: 'orders:manage', description: 'إنشاء وإدارة الطلبات السريرية' },
    { code: 'diagnosis:view', description: 'عرض التشخيصات' },
    { code: 'diagnosis:manage', description: 'إدارة التشخيصات' },
    { code: 'triage:view', description: 'عرض فرز الطوارئ' },
    { code: 'triage:manage', description: 'تنفيذ فرز الطوارئ' },
    { code: 'nursing:view', description: 'عرض محطة التمريض' },
    { code: 'nursing:triage:view', description: 'عرض فرز التمريض' },
    { code: 'beds:view', description: 'عرض الأسرة والغرف' },
    { code: 'beds:manage', description: 'إدارة الأسرة والغرف' },
    { code: 'admission:view', description: 'عرض طلبات وسجلات الإيواء' },
    { code: 'admission:manage', description: 'إدارة الإيواء والتحويلات' },
    {
      code: 'inpatient:transfers:approve',
      description: 'اعتماد نقل المرضى الداخليين',
    },
    { code: 'INPATIENT_VIEW_MY_PATIENTS', description: 'عرض مرضاي الداخليين' },
    {
      code: 'INPATIENT_VIEW_ALL_PATIENTS',
      description: 'عرض جميع المرضى الداخليين',
    },
    {
      code: 'INPATIENT_VIEW_CARE_PLAN',
      description: 'عرض خطة الرعاية التمريضية',
    },
    { code: 'INPATIENT_ADD_ORDER', description: 'إضافة أمر علاجي داخلي' },
    { code: 'INPATIENT_EXECUTE_ORDER', description: 'تنفيذ أمر علاجي داخلي' },
    { code: 'INPATIENT_COMPLETE_ORDER', description: 'إكمال أمر علاجي داخلي' },
    { code: 'INPATIENT_VIEW_EXECUTIONS', description: 'عرض سجل تنفيذ الأوامر' },
    { code: 'INPATIENT_ADD_NOTE', description: 'إضافة ملاحظة جولة داخلية' },
    {
      code: 'INPATIENT_VIEW_NOTES',
      description: 'عرض ملاحظات الجولات الداخلية',
    },
    { code: 'lab:view', description: 'عرض المختبر وضبط الجودة' },
    { code: 'lab:manage', description: 'إدارة المختبر وضبط الجودة' },
    { code: 'lab-orders:view', description: 'عرض طلبات المختبر' },
    { code: 'lab-orders:manage', description: 'إدارة طلبات المختبر' },
    { code: 'radiology:view', description: 'عرض الأشعة والجرعات' },
    { code: 'radiology:manage', description: 'إدارة الأشعة وPACS' },
    { code: 'pharmacy:view', description: 'عرض الصيدلية والوصفات' },
    { code: 'pharmacy:manage', description: 'إدارة الصيدلية والصرف' },
    { code: 'surgery:view', description: 'عرض العمليات والسلامة الجراحية' },
    { code: 'surgery:manage', description: 'إدارة العمليات والحزم الجراحية' },
    { code: 'obgyn:view', description: 'عرض قسم النساء والولادة' },
    { code: 'obgyn:witness', description: 'الشهادة المستقلة لإجراءات بنك التجميد' },
    { code: 'obgyn:manage', description: 'إدارة قسم النساء والولادة' },
    { code: 'billing:view', description: 'عرض الفواتير والتعديلات' },
    {
      code: 'accounting:view',
      description: 'عرض المحاسبة والموازنات والسندات',
    },
    {
      code: 'accounting:manage',
      description: 'إدارة المحاسبة والموازنات والسندات',
    },
    {
      code: 'financial-years:manage',
      description: 'إدارة السنوات والفترات المالية',
    },
    { code: 'insurance:view', description: 'عرض شركات وبوالص التأمين' },
    { code: 'insurance:manage', description: 'إدارة شركات وبوالص التأمين' },
    { code: 'inventory:view', description: 'عرض المخزون والمستودعات' },
    { code: 'inventory:manage', description: 'إدارة المخزون والمستودعات' },
    {
      code: 'inventory:recall-disposal:review',
      description: 'مراجعة استدعاء وإتلاف المخزون',
    },
    {
      code: 'inventory:recall-disposal:post',
      description: 'اعتماد وترحيل إتلاف المخزون',
    },
    { code: 'purchases:manage', description: 'إدارة المشتريات والمرتجعات' },
    { code: 'purchases:invoice:create', description: 'إنشاء فواتير المشتريات' },
    {
      code: 'purchases:invoice:approve',
      description: 'اعتماد فواتير المشتريات',
    },
    { code: 'suppliers:manage', description: 'إدارة الموردين' },
    { code: 'assets:view', description: 'عرض الأصول الثابتة والصيانة' },
    { code: 'hr:view', description: 'عرض الموارد البشرية والاعتمادات' },
    { code: 'hr:manage', description: 'إدارة الموارد البشرية والاعتمادات' },
    { code: 'hr:self:view', description: 'عرض بوابة الخدمة الذاتية للموظف' },
    { code: 'hr:leaves:request', description: 'تقديم طلب إجازة شخصية' },
    { code: 'payroll:view', description: 'عرض الرواتب والأجور' },
    {
      code: 'payroll:prepare',
      description: 'إعداد مسودات الرواتب وإحالتها للإدارة المالية',
    },
    {
      code: 'payroll:approve',
      description: 'مراجعة واعتماد مسودات الرواتب أو إرجاعها للموارد البشرية',
    },
    {
      code: 'payroll:disburse',
      description: 'صرف الرواتب المعتمدة وتصدير حوافظ المصرف',
    },
    {
      code: 'payroll:reverse',
      description: 'عكس مسير الرواتب المعتمد غير المصروف',
    },
    {
      code: 'payroll:hold:release',
      description: 'فك تجميد مستحقات الكادر الطبي بعد تجديد التراخيص وصرفها',
    },
    {
      code: 'payroll:close',
      description: 'الإقفال النهائي لكشوف المرتبات المصروفة بالكامل',
    },
    { code: 'payroll:manage', description: 'إدارة الرواتب والأجور' },
    {
      code: 'attendance:manage',
      description: 'إدارة الحضور والانصراف والبصمة',
    },
    {
      code: 'quality:incidents:view',
      description: 'عرض حوادث الجودة وسلامة المرضى',
    },
    {
      code: 'quality:incidents:report',
      description: 'الإبلاغ عن حادثة جودة أو Near Miss',
    },
    { code: 'clinical:view', description: 'عرض السجلات الطبية وفجوات الرعاية' },
    {
      code: 'clinical:manage',
      description: 'إدارة السجلات الطبية وفجوات الرعاية',
    },
    { code: 'clinical:analytics', description: 'عرض تحليلات الجودة السريرية' },
    { code: 'consent-forms:view', description: 'عرض نماذج الموافقة المستنيرة' },
    {
      code: 'consent-forms:manage',
      description: 'إدارة نماذج الموافقة المستنيرة',
    },
    { code: 'scheduling:view', description: 'عرض الجدولة المتقدمة للموارد' },
    {
      code: 'scheduling:manage',
      description: 'إدارة الجدولة المتقدمة للموارد',
    },
    { code: 'telehealth:start', description: 'بدء جلسات التطبيب عن بُعد' },
    { code: 'telehealth:manage', description: 'إدارة جلسات التطبيب عن بُعد' },
    { code: 'referral:manage', description: 'إدارة الإحالات الطبية' },
    { code: 'reports:manage', description: 'إدارة التقارير التحليلية' },
    { code: 'analytics:manage', description: 'إدارة التحليلات التنفيذية' },
    { code: 'departments:view', description: 'عرض الأقسام' },
    { code: 'departments:manage', description: 'إدارة الأقسام' },
    { code: 'specialties:view', description: 'عرض التخصصات' },
    { code: 'specialties:manage', description: 'إدارة التخصصات' },
    { code: 'services:view', description: 'عرض قائمة الخدمات' },
    { code: 'services:manage', description: 'إدارة قائمة الخدمات' },
    { code: 'price-lists:view', description: 'عرض قوائم الأسعار' },
    { code: 'price-lists:manage', description: 'إدارة قوائم الأسعار' },
    { code: 'users:view', description: 'عرض المستخدمين والأطباء' },
    { code: 'users:manage', description: 'إدارة المستخدمين' },
    { code: 'admin:view', description: 'عرض إعدادات المؤسسة والنظام' },
    { code: 'admin:manage', description: 'إدارة إعدادات المؤسسة والنظام' },
    { code: 'admin:all', description: 'صلاحية الإدارة الشاملة للسجلات' },
    { code: 'audit:manage', description: 'إدارة سجلات التدقيق' },
    { code: 'compliance:view', description: 'عرض لوحة تدقيق الامتثال' },
    { code: 'backup:view', description: 'عرض النسخ الاحتياطي' },
    { code: 'backup:manage', description: 'إدارة النسخ الاحتياطي' },
    { code: 'commission:view', description: 'عرض قواعد العمولات' },
    { code: 'commission:manage', description: 'إدارة قواعد العمولات' },
    { code: 'organizations:read', description: 'عرض الشبكة والمؤسسات' },
    { code: 'organizations:create', description: 'إنشاء مؤسسات جديدة' },
    { code: 'organizations:update', description: 'تحديث بيانات المؤسسات' },
    {
      code: 'NPHIES_SUBMIT_CLAIM',
      description: 'إرسال مطالبات التأمين الإلكتروني',
    },
    { code: 'system:manage', description: 'إدارة المهام المجدولة والنظام' },
  ];

  /* 
     يتم هنا إعادة إنشاء الصلاحيات. في بيئة الإنتاج يفضل استخدام apsert بحذر
     أو ترحيل البيانات (Migration). هنا نفترض أننا نعيد التهيئة.
  */
  for (const p of permissionsList) {
    await prisma.permission.upsert({
      where: { code: p.code },
      update: { description: p.description },
      create: { code: p.code, description: p.description },
    });
  }

  console.log('🔑 Permissions created.');

  // ====================================================
  // 3. ربط الصلاحيات بالأدوار (Role-Permission Mapping) ✅ [IMPROVED]
  // ====================================================

  const baselineStaffPermissions = [
    'dashboard:view',
    'notifications:view',
    'notifications:manage',
    'quality:incidents:report',
    'users:view',
    'hr:self:view',
    'hr:leaves:request',
  ];

  const rolePermissionMapping: Record<string, string[]> = {
    // 1. المدير العام (Full Access)
    ADMIN: permissionsList.filter((p) => p.code !== 'obgyn:witness').map((p) => p.code),

    // 2. الطبيب (Doctor)
    DOCTOR: [
      ...baselineStaffPermissions,
      'clinical:dashboard:view',
      'clinical:appointments:view',
      'clinical:appointments:status',
      'clinical:patients:view',
      'clinical:encounters:view',
      'clinical:encounters:create',
      'clinical:doctor:view',
      'clinical:diagnoses:manage',
      'patients:view',
      'encounters:view',
      'encounters:manage',
      'appointments:view',
      'appointments:manage',
      'visits:view',
      'visits:manage',
      'vitals:view',
      'vitals:manage',
      'orders:view',
      'orders:manage',
      'diagnosis:view',
      'diagnosis:manage',
      'triage:view',
      'beds:view',
      'admission:view',
      'admission:manage',
      'INPATIENT_VIEW_MY_PATIENTS',
      'INPATIENT_VIEW_ALL_PATIENTS',
      'INPATIENT_VIEW_CARE_PLAN',
      'INPATIENT_ADD_ORDER',
      'INPATIENT_VIEW_EXECUTIONS',
      'INPATIENT_ADD_NOTE',
      'INPATIENT_VIEW_NOTES',
      'lab:view',
      'lab-orders:view',
      'lab-orders:manage',
      'lab:requests:create', // طلب تحاليل
      'lab:requests:view', // رؤية النتائج
      'radiology:view',
      'rad:requests:create', // طلب أشعة
      'rad:requests:view', // رؤية التقارير
      'pharmacy:view',
      'pharmacy:prescriptions:view', // رؤية الأدوية
      'pharmacy:prescriptions:replace',
      'nursing:station:view', // رؤية التمريض (للمتابعة)
      'adt:bed:view', // رؤية الأسرة
      'surgery:view',
      'surgery:manage',
      'surgery:dashboard:view', // جدول العمليات
      'surgery:report:create', // تقارير العمليات
      'obgyn:view',
      'obgyn:manage',
      'clinical:view',
      'clinical:manage',
      'consent-forms:view',
      'consent-forms:manage',
      'scheduling:view',
      'scheduling:manage',
      'telehealth:start',
      'telehealth:manage',
      'referral:manage',
      'departments:view',
      'specialties:view',
      'services:view',
      'cdss:view', // التنبيهات السريرية
      'cdss:manage', // تجاوز التنبيهات
      'icu:view',
      'icu:manage',
      'transfers:view',
      'transfers:manage',
      'clinical-profile:view',
      'clinical-profile:manage',
      'clinical-notes:view',
      'clinical-notes:manage',
      'clinical-notes:cosign',
      'patients:death:record',
      'patients:death:reverse',
      'discharge:view',
      'discharge:manage',
      'order-sets:view',
      'clinical-pathways:view',
      'terminology:view',
    ],

    // 3. التمريض (Nurse)
    NURSE: [
      ...baselineStaffPermissions,
      'clinical:dashboard:view',
      'clinical:patients:view',
      'patients:view',
      'encounters:view',
      'visits:view',
      'vitals:view',
      'vitals:manage',
      'triage:view',
      'triage:manage',
      'nursing:view',
      'nursing:triage:view',
      'beds:view',
      'beds:manage',
      'admission:view',
      'inpatient:transfers:approve',
      'INPATIENT_VIEW_MY_PATIENTS',
      'INPATIENT_VIEW_ALL_PATIENTS',
      'INPATIENT_VIEW_CARE_PLAN',
      'INPATIENT_EXECUTE_ORDER',
      'INPATIENT_COMPLETE_ORDER',
      'INPATIENT_VIEW_EXECUTIONS',
      'INPATIENT_ADD_NOTE',
      'INPATIENT_VIEW_NOTES',
      'orders:view',
      'nursing:dashboard:view',
      'nursing:station:view',
      'nursing:triage:manage',
      'nursing:notes:manage',
      'nursing:medications:administer',
      'clinical:vitals:manage',
      'adt:bed:view',
      'adt:admissions:create',
      'lab:requests:view', // متابعة الطلبات
      'labs:view',
      'lab:specimens:collect',
      'blood-bank:view',
      'blood-bank:transfusion:manage',
      'rad:requests:view', // متابعة الطلبات
      'pharmacy:view',
      'pharmacy:prescriptions:view',
      'icu:view',
      'icu:manage',
      'clinical-profile:view',
      'clinical-notes:view',
      'clinical-notes:manage',
      'transfers:view',
      'consent-forms:view',
      'consent-forms:manage',
      'departments:view',
    ],

    // 4. موظف الاستقبال (Reception)
    RECEPTION: [
      ...baselineStaffPermissions,
      'clinical:dashboard:view',
      'clinical:appointments:view',
      'clinical:appointments:manage',
      'clinical:appointments:status',
      'clinical:patients:view',
      'clinical:patients:manage',
      'patients:view',
      'appointments:view',
      'appointments:manage',
      'visits:view',
      'visits:manage',
      'encounters:view',
      'admission:view',
      'admission:manage',
      'beds:view',
      'scheduling:view',
      'scheduling:manage',
      'departments:view',
      'specialties:view',
      'services:view',
      'price-lists:view',
      'insurance:view',
      'patients:merge:request',
      'billing:invoices:create', // إنشاء فاتورة مبدئية
      'billing:payments:collect', // استلام نقدية (إذا كان يقوم دور الكاشير أيضاً)
      'patients:manage', // إدارة السجل الوطني MPI
    ],

    // 5. الصيدلي (Pharmacist)
    PHARMACIST: [
      ...baselineStaffPermissions,
      'pharmacy:view',
      'pharmacy:manage',
      'pharmacy:dashboard:view',
      'pharmacy:prescriptions:view',
      'pharmacy:dispense',
      'pharmacy:inventory:view',
      'pharmacy:inventory:manage',
      'pharmacy:products:manage',
      'inventory:view',
      'inventory:manage',
      'orders:view',
      'patients:view',
      'purchases:orders:create', // طلب أدوية ناقصة
    ],

    // 6. فني المختبر (Lab Tech)
    LAB_TECH: [
      ...baselineStaffPermissions,
      'lab:view',
      'lab:manage',
      'lab-orders:view',
      'lab-orders:manage',
      'lab:dashboard:view',
      'labs:view',
      'labs:manage',
      'lab:specimens:collect',
      'lab:specimens:receive',
      'blood-bank:view',
      'blood-bank:inventory:manage',
      'blood-bank:crossmatch:manage',
      'lab:requests:view',
      'lab:results:enter',
      'lab:results:verify',
      'lab:settings:manage',
      'patients:view',
    ],

    // 7. فني الأشعة (Rad Tech)
    RAD_TECH: [
      ...baselineStaffPermissions,
      'radiology:view',
      'radiology:manage',
      'rad:dashboard:view',
      'rad:requests:view',
      'rad:images:upload',
      'rad:reports:create',
      'rad:settings:manage',
      'patients:view',
    ],

    // 8. المحاسب (Accountant)
    ACCOUNTANT: [
      ...baselineStaffPermissions,
      'billing:view',
      'billing:dashboard:view',
      'billing:invoices:view',
      'billing:invoices:create',
      'billing:payments:collect',
      'billing:insurance:manage',
      'billing:manage',
      'accounting:view',
      'accounting:manage',
      'financial-years:manage',
      'acc:dashboard:view',
      'acc:entries:view',
      'acc:entries:create',
      'acc:reports:view',
      'acc:year:close',
      'acc:cost_centers:manage',
      'acc:treasury:view',
      'acc:treasury:manage',
      'acc:treasury:approve',
      'insurance:view',
      'insurance:manage',
      'purchases:manage',
      'purchases:invoice:create',
      'purchases:invoice:approve',
      'purchases:invoices:manage',
      'purchases:dashboard:view',
      'suppliers:manage',
      'assets:view',
      'assets:dashboard:view',
      'inventory:view',
      'inventory:stock:view', // للمراجعة
      'payroll:view',
      'payroll:approve',
      'payroll:disburse',
      'payroll:reverse',
      'payroll:hold:release',
      'reports:manage',
      'analytics:manage',
      'commission:view',
      'commission:manage',
      'services:view',
      'price-lists:view',
      'claims:read',
      'claims:create',
      'claims:update',
    ],

    // 9. الكاشير (Cashier)
    CASHIER: [
      ...baselineStaffPermissions,
      'billing:view',
      'billing:dashboard:view',
      'billing:payments:collect',
      'billing:invoices:view',
      'billing:manage',
      'insurance:view',
      'services:view',
      'price-lists:view',
      'patients:view',
      'claims:read',
      'claims:create',
      'claims:update',
      'cashier:view',
      'cashier:manage',
    ],

    // 10. مسؤول الجودة والسلامة (Quality & Safety Officer)
    QUALITY_OFFICER: [
      ...baselineStaffPermissions,
      'quality:view',
      'quality:manage',
      'quality:incidents:view',
      'clinical:view',
      'clinical:analytics',
      'compliance:view',
      'cdss:view',
      'clinical-pathways:view',
      'order-sets:view',
      'terminology:view',
      'clinical:dashboard:view',
      'clinical:patients:view',
      'patients:view',
      'admin:audit:view',
    ],

    // 11. مدير المطالبات ودورة الإيرادات (RCM Manager)
    RCM_MANAGER: [
      ...baselineStaffPermissions,
      'claims:read',
      'claims:create',
      'claims:update',
      'NPHIES_SUBMIT_CLAIM',
      'billing:view',
      'billing:dashboard:view',
      'billing:invoices:view',
      'billing:insurance:manage',
      'billing:manage',
      'insurance:view',
      'insurance:manage',
      'price-lists:view',
      'services:view',
      'clinical:patients:view',
      'patients:view',
    ],

    // 12. أمين المخزن (Store Keeper)
    STORE_KEEPER: [
      ...baselineStaffPermissions,
      'inventory:view',
      'inventory:manage',
      'inventory:recall-disposal:review',
      'inventory:dashboard:view',
      'inventory:stock:view',
      'inventory:stock:manage',
      'inventory:transfers:manage',
      'purchases:manage',
      'purchases:invoice:create',
      'purchases:orders:create',
      'purchases:suppliers:manage',
      'suppliers:manage',
      'assets:view',
    ],

    // 13. الموارد البشرية (HR)
    HR: [
      ...baselineStaffPermissions,
      'hr:view',
      'hr:manage',
      'payroll:view',
      'payroll:prepare',
      'attendance:manage',
      'departments:view',
      'specialties:view',
      'hr:dashboard:view',
      'hr:employees:view',
      'hr:employees:manage',
      'hr:shifts:manage',
      'hr:leave:manage',
      'hr:payroll:manage',
      'hr:attendance:manage',
      'hr:credentials:view',
      'hr:credentials:manage',
      'hr:credentials:verify',
      'archive:view',
      'archive:correspondence:route',
    ],

    // 14. مسؤول الأنظمة (IT Admin)
    IT_ADMIN: [
      ...baselineStaffPermissions,
      'admin:view',
      'admin:manage',
      'admin:dashboard:view',
      'admin:settings:manage',
      'admin:users:manage',
      'admin:audit:view',
      'users:manage',
      'audit:manage',
      'compliance:view',
      'backup:view',
      'backup:manage',
      'organizations:read',
      'departments:view',
      'specialties:view',
      'system:manage',
      'integration:manage',
    ],

    // 15. المدير المالي (Finance Manager)
    FINANCE_MANAGER: [
      ...baselineStaffPermissions,
      'acc:dashboard:view',
      'acc:entries:view',
      'acc:entries:create',
      'acc:reports:view',
      'acc:settings:manage',
      'acc:year:close',
      'acc:cost_centers:manage',
      'acc:opening-balances',
      'acc:treasury:manage',
      'acc:treasury:approve',
      'payroll:view',
      'payroll:approve',
      'payroll:disburse',
      'payroll:reverse',
      'payroll:hold:release',
      'payroll:close',
      'commission:view',
      'commission:manage',
      'reports:manage',
      'analytics:manage',
    ],

    // 16. مدير الموارد البشرية (HR Manager)
    HR_MANAGER: [
      ...baselineStaffPermissions,
      'hr:view',
      'hr:manage',
      'payroll:view',
      'payroll:prepare',
      'attendance:manage',
      'departments:view',
      'specialties:view',
      'hr:dashboard:view',
      'hr:employees:view',
      'hr:employees:manage',
      'hr:shifts:manage',
      'hr:leave:manage',
      'hr:payroll:manage',
      'hr:attendance:manage',
      'hr:credentials:view',
      'hr:credentials:manage',
      'hr:credentials:verify',
      'commission:view',
      'commission:manage',
      'archive:view',
      'archive:correspondence:route',
    ],

    // 17. موظف موارد بشرية (HR Officer)
    HR_OFFICER: [
      ...baselineStaffPermissions,
      'hr:view',
      'hr:dashboard:view',
      'hr:employees:view',
      'hr:employees:manage',
      'hr:attendance:manage',
      'attendance:manage',
      'hr:credentials:view',
      'hr:payroll:manage',
      'departments:view',
      'payroll:view',
      'payroll:prepare',
    ],

    // 18. المدقق المالي والأمني (Auditor)
    AUDITOR: [
      ...baselineStaffPermissions,
      'acc:dashboard:view',
      'acc:entries:view',
      'acc:reports:view',
      'payroll:view',
      'commission:view',
      'hr:view',
      'hr:employees:view',
      'hr:credentials:view',
      'admin:audit:view',
      'compliance:view',
      'audit:manage',
      'reports:manage',
      'analytics:manage',
      'archive:view',
    ],
  };

  for (const [roleName, permissions] of Object.entries(rolePermissionMapping)) {
    const role = await prisma.role.upsert({
      where: { name: roleName },
      update: {},
      create: { name: roleName, isSystem: true },
    });

    for (const permCode of permissions) {
      const permission = await prisma.permission.findUnique({
        where: { code: permCode },
      });
      if (!permission) continue;

      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: { roleId: role.id, permissionId: permission.id },
        },
        update: {},
        create: { roleId: role.id, permissionId: permission.id },
      });
    }
  }

  console.log('🔗 Roles and Permissions linked successfully.');

  // ====================================================
  // ✅ 1.5 إنشاء المستخدمين (Users) - الجزء المضاف
  // ====================================================

  if (!isProduction) {
    // كلمة المرور الموحدة للتجربة: 123456
    // للأدمن: admin123
    const adminPass = await bcrypt.hash('admin123', 10);
    const userPass = await bcrypt.hash('123456', 10);

    const createUser = async (
      username: string,
      name: string,
      roles: string[],
      passwordHash: string,
      isDoctor = false,
    ) => {
      const user = await prisma.user.upsert({
        where: { username },
        update: {},
        create: {
          hospitalId: hospital.id,
          fullName: name,
          username,
          passwordHash,
          isDoctor,
          isActive: true,
          basicSalary: 3000,
          email: `${username}@saraya.ly`, // بريد افتراضي
        },
      });

      for (const r of roles) {
        const roleObj = await prisma.role.findUnique({ where: { name: r } });
        if (roleObj) {
          await prisma.userRole.upsert({
            where: { userId_roleId: { userId: user.id, roleId: roleObj.id } },
            update: {},
            create: { userId: user.id, roleId: roleObj.id },
          });
        }
      }

      // إذا كان طبيباً، ننشئ له جدول مواعيد افتراضي
      if (isDoctor) {
        await prisma.doctorSchedule.upsert({
          where: { doctorId: user.id },
          update: {},
          create: {
            hospitalId: hospital.id,
            doctorId: user.id,
            maxPerDay: 20,
          },
        });
      }
    };

    // إنشاء حساب الأدمن الرئيسي
    await createUser(
      'admin',
      'System Administrator',
      ['ADMIN', 'IT_ADMIN'],
      adminPass,
    );

    // إنشاء حسابات الأطباء والموظفين للتجربة
    await createUser(
      'dr_ahmed',
      'د. أحمد علي (باطنة)',
      ['DOCTOR'],
      userPass,
      true,
    );
    await createUser(
      'dr_sara',
      'د. سارة محمد (جراحة)',
      ['DOCTOR'],
      userPass,
      true,
    );
    await createUser('nurse_laila', 'الممرضة ليلى', ['NURSE'], userPass);
    await createUser(
      'reception_user',
      'موظف الاستقبال',
      ['RECEPTION'],
      userPass,
    );
    await createUser('pharm_ali', 'د. علي (صيدلي)', ['PHARMACIST'], userPass);
    await createUser('cashier_mo', 'محمد (كاشير)', ['CASHIER'], userPass);
    await createUser('acc_samir', 'سمير (محاسب)', ['ACCOUNTANT'], userPass);
    await createUser('hr_muna', 'منى (HR)', ['HR'], userPass);
    await createUser('lab_user', 'فني مختبر', ['LAB_TECH'], userPass);
    await createUser('rad_user', 'فني أشعة', ['RAD_TECH'], userPass);
    await createUser('store_keeper', 'أمين المخزن', ['STORE_KEEPER'], userPass);

    console.log('👥 Users & Roles: Done.');
  }

  // ====================================================
  // 2. المخازن والمنتجات (أدوية شاملة)
  // ====================================================

  const mainWH = await prisma.warehouse.upsert({
    where: {
      hospitalId_name: { hospitalId: hospital.id, name: 'المخزن الرئيسي' },
    },
    update: {},
    create: {
      hospitalId: hospital.id,
      name: 'المخزن الرئيسي',
      code: 'WH-MAIN',
    },
  });

  const pharmWH = await prisma.warehouse.upsert({
    where: {
      hospitalId_name: { hospitalId: hospital.id, name: 'صيدلية المستشفى' },
    },
    update: {},
    create: {
      hospitalId: hospital.id,
      name: 'صيدلية المستشفى',
      code: 'WH-PHARM',
    },
  });

  const otWH = await prisma.warehouse.upsert({
    where: { hospitalId_name: { hospitalId: hospital.id, name: 'OT Store' } },
    update: {},
    create: { hospitalId: hospital.id, name: 'OT Store', code: 'WH-OT' },
  });

  // قائمة أدوية واقعية وشاملة
  const drugs = [
    // مسكنات وخافضات حرارة
    {
      code: 'D001',
      name: 'Panadol 500mg',
      generic: 'Paracetamol',
      form: 'Tablet',
      cost: 1.5,
      sell: 3,
      stock: 1000,
      rxNormCode: '11289', // ✅ Add RxNorm
    },
    {
      code: 'D002',
      name: 'Panadol Extra',
      generic: 'Paracetamol/Caffeine',
      form: 'Tablet',
      cost: 2,
      sell: 4.5,
      stock: 500,
      rxNormCode: '11289', // Generic Paracetamol
    },
    {
      code: 'D003',
      name: 'Brufen 400mg',
      generic: 'Ibuprofen',
      form: 'Tablet',
      cost: 3,
      sell: 6,
      stock: 800,
      rxNormCode: '5666',
    },
    {
      code: 'D004',
      name: 'Cataflam 50mg',
      generic: 'Diclofenac Potassium',
      form: 'Tablet',
      cost: 4,
      sell: 8,
      stock: 600,
      rxNormCode: '3355',
    },
    {
      code: 'D005',
      name: 'Voltaren 75mg',
      generic: 'Diclofenac Sodium',
      form: 'Injection',
      cost: 5,
      sell: 15,
      stock: 300,
      rxNormCode: '3355',
    },

    // مضادات حيوية
    {
      code: 'D010',
      name: 'Augmentin 1g',
      generic: 'Amoxicillin/Clavulanate',
      form: 'Tablet',
      cost: 15,
      sell: 25,
      stock: 400,
      rxNormCode: '11420',
    },
    // ... (keep others as is, they will be optional)
  ];

  for (const d of drugs) {
    const terminologyConcept = (d as any).rxNormCode
      ? await prisma.terminologyConcept.findFirst({
          where: {
            isActive: true,
            OR: [
              {
                system: TerminologySystem.RXNORM,
                code: (d as any).rxNormCode,
              },
              {
                system: TerminologySystem.ATC,
                display: { equals: d.generic, mode: 'insensitive' },
              },
            ],
          },
          select: { id: true },
        })
      : await prisma.terminologyConcept.findFirst({
          where: {
            isActive: true,
            system: TerminologySystem.ATC,
            display: { equals: d.generic, mode: 'insensitive' },
          },
          select: { id: true },
        });

    const drugTranslations: Record<string, string> = {
      'Panadol 500mg': 'بنادول 500 ملغ',
      'Panadol Extra': 'بنادول إكسترا',
      'Brufen 400mg': 'بروفين 400 ملغ',
      'Cataflam 50mg': 'كاتافلام 50 ملغ',
      'Voltaren 75mg': 'فولتارين 75 ملغ',
      'Augmentin 1g': 'أوجمنتين 1 غرام',
    };

    const nameAr = drugTranslations[d.name] || d.name;
    const nameEn = d.name;

    const product = await prisma.product.upsert({
      where: { hospitalId_code: { hospitalId: hospital.id, code: d.code } },
      update: {
        name: nameAr,
        nameAr,
        nameEn,
        stockOnHand: d.stock,
        terminologyConceptId: terminologyConcept?.id,
      },
      create: {
        hospitalId: hospital.id,
        code: d.code,
        name: nameAr,
        nameAr,
        nameEn,
        genericName: d.generic,
        form: d.form,
        type: (d as any).type || ProductType.DRUG, // Default DRUG
        costPrice: d.cost,
        sellPrice: d.sell,
        stockOnHand: d.stock,
        minStock: 50,
        rxNormCode: (d as any).rxNormCode || null, // ✅ Add Standard Code
        terminologyConceptId: terminologyConcept?.id,
      },
    });

    // إضافة رصيد للصيدلية
    await prisma.productStock.upsert({
      where: {
        warehouseId_productId_batchNumber: {
          warehouseId: pharmWH.id,
          productId: product.id,
          batchNumber: 'INIT-2025',
        },
      },
      update: { quantity: d.stock },
      create: {
        hospitalId: hospital.id,
        warehouseId: pharmWH.id,
        productId: product.id,
        batchNumber: 'INIT-2025',
        expiryDate: new Date('2026-12-31'),
        quantity: d.stock,
      },
    });

    // رصيد في العمليات (للتخدير فقط)
    if (d.code === 'ANESTH') {
      await prisma.productStock.upsert({
        where: {
          warehouseId_productId_batchNumber: {
            warehouseId: otWH.id,
            productId: product.id,
            batchNumber: 'INIT-2025',
          },
        },
        update: { quantity: 20 },
        create: {
          hospitalId: hospital.id,
          warehouseId: otWH.id,
          productId: product.id,
          batchNumber: 'INIT-2025',
          expiryDate: new Date('2027-01-01'),
          quantity: 20,
        },
      });
    }
  }

  console.log('💊 Pharmacy & Inventory: Done.');

  // ====================================================
  // 3. التحاليل الطبية الشاملة (Lab Tests with Parameters)
  // ====================================================

  // قوائم الأسعار (تعريفها قبل التحاليل)
  const cashList = await prisma.priceList.upsert({
    where: {
      hospitalId_name: {
        hospitalId: hospital.id,
        name: 'قائمة النقدي (الأساسية)',
      },
    },
    update: {},
    create: {
      hospitalId: hospital.id,
      name: 'قائمة النقدي (الأساسية)',
      isDefault: true,
    },
  });

  const insuranceList = await prisma.priceList.upsert({
    where: {
      hospitalId_name: {
        hospitalId: hospital.id,
        name: 'Libya Insurance - Class A',
      },
    },
    update: {},
    create: {
      hospitalId: hospital.id,
      name: 'Libya Insurance - Class A',
      isDefault: false,
    },
  });

  // ✅ القائمة الجديدة والمعدلة
  const labTestsData = [
    // --- 1. CBC (Panel) ---
    {
      code: 'CBC',
      name: 'Complete Blood Count',
      cat: 'Hematology',
      price: 25,
      params: [
        {
          code: 'WBC',
          name: 'White Blood Cells',
          unit: '10^3/uL',
          ref: '4.0-10.0',
        },
        {
          code: 'RBC',
          name: 'Red Blood Cells',
          unit: '10^6/uL',
          ref: '4.5-5.5',
        },
        { code: 'HGB', name: 'Hemoglobin', unit: 'g/dL', ref: '13.0-17.0' },
        { code: 'HCT', name: 'Hematocrit', unit: '%', ref: '40-50' },
        {
          code: 'MCV',
          name: 'Mean Corpuscular Volume',
          unit: 'fL',
          ref: '80-100',
        },
        { code: 'PLT', name: 'Platelets', unit: '10^3/uL', ref: '150-450' },
        { code: 'LYM', name: 'Lymphocytes %', unit: '%', ref: '20-40' },
        { code: 'NEUT', name: 'Neutrophils %', unit: '%', ref: '40-60' },
      ],
    },

    // --- 2. Lipid Profile (Panel) ---
    {
      code: 'LIPID',
      name: 'Lipid Profile',
      cat: 'Biochemistry',
      price: 60,
      params: [
        { code: 'CHOL', name: 'Total Cholesterol', unit: 'mg/dL', ref: '<200' },
        { code: 'TRIG', name: 'Triglycerides', unit: 'mg/dL', ref: '<150' },
        { code: 'HDL', name: 'HDL Cholesterol', unit: 'mg/dL', ref: '>40' },
        { code: 'LDL', name: 'LDL Cholesterol', unit: 'mg/dL', ref: '<100' },
      ],
    },

    // --- 3. Liver Function (Panel) ---
    {
      code: 'LFT',
      name: 'Liver Function Tests',
      cat: 'Biochemistry',
      price: 70,
      params: [
        { code: 'ALT', name: 'ALT (SGPT)', unit: 'U/L', ref: '0-41' },
        { code: 'AST', name: 'AST (SGOT)', unit: 'U/L', ref: '0-40' },
        {
          code: 'ALP',
          name: 'Alkaline Phosphatase',
          unit: 'U/L',
          ref: '40-129',
        },
        {
          code: 'BIL-T',
          name: 'Bilirubin Total',
          unit: 'mg/dL',
          ref: '0.1-1.2',
        },
        { code: 'ALB', name: 'Albumin', unit: 'g/dL', ref: '3.5-5.0' },
      ],
    },

    // --- 4. Single Tests ---
    {
      code: 'FBS',
      name: 'Fasting Blood Sugar',
      cat: 'Biochemistry',
      price: 10,
      params: [],
    },
    {
      code: 'HBA1C',
      name: 'HbA1c',
      cat: 'Biochemistry',
      price: 40,
      params: [],
    },
    {
      code: 'TSH',
      name: 'Thyroid Stimulating Hormone',
      cat: 'Hormones',
      price: 35,
      params: [],
    },
    {
      code: 'VITD',
      name: 'Vitamin D',
      cat: 'Hormones',
      price: 80,
      params: [],
    },
    {
      code: 'UREA',
      name: 'Urea',
      cat: 'Biochemistry',
      price: 15,
      params: [],
    },
    {
      code: 'CREAT',
      name: 'Creatinine',
      cat: 'Biochemistry',
      price: 15,
      params: [],
    },
    // تحاليل إضافية
    {
      code: 'ESR',
      name: 'Erythrocyte Sedimentation Rate',
      cat: 'Hematology',
      price: 10,
      params: [],
    },
    {
      code: 'ABO',
      name: 'Blood Grouping & Rh',
      cat: 'Hematology',
      price: 15,
      params: [],
    },
    {
      code: 'PT',
      name: 'Prothrombin Time',
      cat: 'Hematology',
      price: 20,
      params: [],
    },
    {
      code: 'URINE',
      name: 'Urine Analysis',
      cat: 'Microbiology',
      price: 15,
      params: [],
    },
  ];

  for (const t of labTestsData) {
    // 1. Service Item
    const srv = await prisma.serviceItem.upsert({
      where: { code: `LAB-${t.code}` },
      update: { defaultPrice: t.price },
      create: {
        hospitalId: hospital.id,
        code: `LAB-${t.code}`,
        name: t.name,
        type: ServiceType.LAB,
        defaultPrice: t.price,
      },
    });

    // 2. Lab Test
    const labTest = await prisma.labTest.upsert({
      where: { hospitalId_code: { hospitalId: hospital.id, code: t.code } },
      update: {},
      create: {
        hospitalId: hospital.id,
        code: t.code,
        name: t.name,
        category: t.cat,
        serviceItemId: srv.id,
      },
    });

    // 3. Parameters (Sub-tests)
    if (t.params && t.params.length > 0) {
      for (const p of t.params) {
        // نبحث عن المعيار داخل هذا التحليل
        const existingParam = await prisma.labTestParameter.findFirst({
          where: { labTestId: labTest.id, code: p.code },
        });

        if (!existingParam) {
          await prisma.labTestParameter.create({
            data: {
              labTestId: labTest.id,
              code: p.code,
              name: p.name,
              unit: p.unit,
              refRange: p.ref,
            },
          });
        }
      }
    }

    // 4. Price List
    await prisma.priceListItem.upsert({
      where: {
        priceListId_serviceItemId: {
          priceListId: cashList.id,
          serviceItemId: srv.id,
        },
      },
      update: { price: t.price },
      create: {
        priceListId: cashList.id,
        serviceItemId: srv.id,
        price: t.price,
      },
    });
  }

  console.log('🧪 Lab Tests & Panels: Done.');

  // ====================================================
  // 4. الأشعة (Radiology)
  // ====================================================

  const radiology = [
    // X-Ray
    {
      code: 'CXR',
      name: 'Chest X-Ray PA View',
      mod: 'X-Ray',
      body: 'Chest',
      price: 50,
    },
    {
      code: 'AXR',
      name: 'Abdominal X-Ray Erect/Supine',
      mod: 'X-Ray',
      body: 'Abdomen',
      price: 50,
    },
    {
      code: 'KNEE-XR',
      name: 'Knee X-Ray AP/LAT',
      mod: 'X-Ray',
      body: 'Knee',
      price: 60,
    },
    {
      code: 'LSPINE-XR',
      name: 'Lumbar Spine X-Ray',
      mod: 'X-Ray',
      body: 'Spine',
      price: 70,
    },

    // Ultrasound
    {
      code: 'US-ABD',
      name: 'Ultrasound Abdomen',
      mod: 'Ultrasound',
      body: 'Abdomen',
      price: 80,
    },
    {
      code: 'US-PELVIS',
      name: 'Ultrasound Pelvis',
      mod: 'Ultrasound',
      body: 'Pelvis',
      price: 80,
    },
    {
      code: 'US-OBS',
      name: 'Obstetric Ultrasound',
      mod: 'Ultrasound',
      body: 'OB/GYN',
      price: 100,
    },
    {
      code: 'US-THY',
      name: 'Thyroid Ultrasound',
      mod: 'Ultrasound',
      body: 'Neck',
      price: 90,
    },

    // CT Scan
    {
      code: 'CT-BRAIN',
      name: 'CT Brain (Plain)',
      mod: 'CT',
      body: 'Head',
      price: 250,
    },
    {
      code: 'CT-CHEST',
      name: 'CT Chest',
      mod: 'CT',
      body: 'Chest',
      price: 300,
    },
    {
      code: 'CT-ABD',
      name: 'CT Abdomen with Contrast',
      mod: 'CT',
      body: 'Abdomen',
      price: 400,
    },

    // MRI
    {
      code: 'MRI-BRAIN',
      name: 'MRI Brain',
      mod: 'MRI',
      body: 'Head',
      price: 500,
    },
    {
      code: 'MRI-LS',
      name: 'MRI Lumbar Spine',
      mod: 'MRI',
      body: 'Spine',
      price: 550,
    },
    {
      code: 'MRI-KNEE',
      name: 'MRI Knee',
      mod: 'MRI',
      body: 'Knee',
      price: 550,
    },
  ];

  for (const r of radiology) {
    const srv = await prisma.serviceItem.upsert({
      where: { code: `RAD-${r.code}` },
      update: { defaultPrice: r.price },
      create: {
        hospitalId: hospital.id,
        code: `RAD-${r.code}`,
        name: r.name,
        type: ServiceType.RADIOLOGY,
        defaultPrice: r.price,
      },
    });

    await prisma.radiologyStudy.upsert({
      where: { hospitalId_code: { hospitalId: hospital.id, code: r.code } },
      update: {},
      create: {
        hospitalId: hospital.id,
        code: r.code,
        name: r.name,
        modality: r.mod,
        bodyPart: r.body,
        serviceItemId: srv.id,
      },
    });

    await prisma.priceListItem.upsert({
      where: {
        priceListId_serviceItemId: {
          priceListId: cashList.id,
          serviceItemId: srv.id,
        },
      },
      update: { price: r.price },
      create: {
        priceListId: cashList.id,
        serviceItemId: srv.id,
        price: r.price,
      },
    });
  }

  console.log('☢️ Radiology Studies: Done.');

  // ====================================================
  // 5. الحسابات المالية (Accounting)
  // ====================================================

  const accounts = [
    { code: '100100', name: 'الصندوق الرئيسي', type: AccountType.ASSET },
    { code: '101100', name: 'البنك الرئيسي', type: AccountType.ASSET },
    { code: '120100', name: 'ذمم المرضى', type: AccountType.ASSET },
    { code: '120200', name: 'ذمم شركات التأمين', type: AccountType.ASSET },
    { code: '130100', name: 'مخزون الأدوية', type: AccountType.ASSET },
    { code: '130200', name: 'مخزون المستلزمات', type: AccountType.ASSET },

    // الالتزامات
    { code: '200100', name: 'دائنون (موردين)', type: AccountType.LIABILITY },
    { code: '200300', name: 'رواتب مستحقة', type: AccountType.LIABILITY },
    {
      code: '200360',
      name: 'التزامات صندوق الضمان الاجتماعي',
      type: AccountType.LIABILITY,
    },
    {
      code: '200370',
      name: 'ضريبة المرتبات والأجور المستحقة',
      type: AccountType.LIABILITY,
    },
    {
      code: '200380',
      name: 'اشتراك صندوق التضامن الاجتماعي المستحق',
      type: AccountType.LIABILITY,
    },
    {
      code: '200900',
      name: 'وسيط مشتريات (GRN Suspense)',
      type: AccountType.LIABILITY,
    }, // ✅ الوسيط الجديد

    // الإيرادات
    {
      code: '400100',
      name: 'إيرادات العيادات الخارجية',
      type: AccountType.REVENUE,
    },
    { code: '400200', name: 'إيرادات الإيواء', type: AccountType.REVENUE },
    { code: '400300', name: 'إيرادات المختبر', type: AccountType.REVENUE },
    { code: '400400', name: 'إيرادات الأشعة', type: AccountType.REVENUE },
    { code: '400500', name: 'إيرادات الصيدلية', type: AccountType.REVENUE },

    // المصروفات
    { code: '500100', name: 'مصروف الرواتب', type: AccountType.EXPENSE },
    {
      code: '500200',
      name: 'تكلفة البضاعة المباعة (أدوية)',
      type: AccountType.EXPENSE,
    },
    {
      code: '500300',
      name: 'تكلفة البضاعة المباعة (مستلزمات)',
      type: AccountType.EXPENSE,
    },
    { code: '500400', name: 'تكلفة محاليل المختبر', type: AccountType.EXPENSE },
    {
      code: '500500',
      name: 'تكلفة أفلام ومواد الأشعة',
      type: AccountType.EXPENSE,
    },
    {
      code: '400950',
      name: 'فروق عملة (أرباح وخسائر صرف)',
      type: AccountType.REVENUE,
    },
    {
      code: '500950',
      name: 'عمولات ومصاريف بنكية',
      type: AccountType.EXPENSE,
    },
    {
      code: '120500',
      name: 'سلف وعهد الموظفين',
      type: AccountType.ASSET,
    },
    {
      code: '200350',
      name: 'استقطاعات وضمانات الموظفين',
      type: AccountType.LIABILITY,
    },
    {
      code: '500150',
      name: 'مصروف مكافآت وتصفية نهاية الخدمة',
      type: AccountType.EXPENSE,
    },
    {
      code: '500160',
      name: 'مصروف الضمان الاجتماعي — حصة جهة العمل',
      type: AccountType.EXPENSE,
    },
  ];

  for (const acc of accounts) {
    await prisma.account.upsert({
      where: { hospitalId_code: { hospitalId: hospital.id, code: acc.code } },
      update: {},
      create: { ...acc, hospitalId: hospital.id },
    });
  }

  // ربط الحسابات النظامية
  const systemMappings = [
    { k: SystemAccountKey.CASH_MAIN, c: '100100' },
    { k: SystemAccountKey.BANK_MAIN, c: '101100' },
    { k: SystemAccountKey.RECEIVABLE_PATIENTS, c: '120100' },
    { k: SystemAccountKey.RECEIVABLE_INSURANCE, c: '120200' },
    { k: SystemAccountKey.INVENTORY_DRUGS, c: '130100' },
    { k: SystemAccountKey.INVENTORY_SUPPLIES, c: '130200' },
    { k: SystemAccountKey.GRN_SUSPENSE, c: '200900' }, // ✅
    { k: SystemAccountKey.PAYABLE_SUPPLIERS, c: '200100' },

    // ربط إيرادات
    { k: SystemAccountKey.REVENUE_OUTPATIENT, c: '400100' },
    { k: SystemAccountKey.REVENUE_INPATIENT, c: '400200' },
    { k: SystemAccountKey.REVENUE_LAB, c: '400300' },
    { k: SystemAccountKey.REVENUE_RADIOLOGY, c: '400400' },
    { k: SystemAccountKey.REVENUE_PHARMACY, c: '400500' },

    // ربط تكلفة
    { k: SystemAccountKey.COGS_DRUGS, c: '500200' },
    { k: SystemAccountKey.SALARIES_EXPENSE, c: '500100' },
    { k: SystemAccountKey.SALARIES_PAYABLE, c: '200300' },
    { k: SystemAccountKey.FX_GAIN_LOSS, c: '400950' },
    { k: SystemAccountKey.BANK_CHARGES_EXPENSE, c: '500950' },
    { k: SystemAccountKey.EMPLOYEE_ADVANCES, c: '120500' },
    { k: SystemAccountKey.EMPLOYEE_DEDUCTIONS_PAYABLE, c: '200350' },
    { k: SystemAccountKey.EOS_EXPENSE, c: '500150' },
    { k: SystemAccountKey.EMPLOYER_SOCIAL_SECURITY_EXPENSE, c: '500160' },
    { k: SystemAccountKey.SOCIAL_SECURITY_PAYABLE, c: '200360' },
    { k: SystemAccountKey.PAYROLL_TAX_PAYABLE, c: '200370' },
    { k: SystemAccountKey.SOLIDARITY_FUND_PAYABLE, c: '200380' },
  ];

  for (const m of systemMappings) {
    const acc = await prisma.account.findFirst({
      where: { hospitalId: hospital.id, code: m.c },
    });
    if (acc) {
      await prisma.systemAccountMapping.upsert({
        where: { hospitalId_key: { hospitalId: hospital.id, key: m.k } },
        update: { accountId: acc.id },
        create: { hospitalId: hospital.id, key: m.k, accountId: acc.id },
      });
    }
  }

  console.log('💰 Accounting & Mapping: Done.');

  // ====================================================
  // 6. خدمات إضافية (كشوفات وإقامة)
  // ====================================================
  const otherServices = [
    // ✅ [FIX] إضافة خدمة الكشف الأساسية
    {
      code: 'CONSULT-OPD',
      name: 'كشف عيادة خارجية (عام)',
      price: 50,
      type: ServiceType.CONSULTATION,
    },

    {
      code: 'CONSULT-GEN',
      name: 'كشف ممارس عام',
      price: 30,
      type: ServiceType.CONSULTATION,
    },
    {
      code: 'CONSULT-SPEC',
      name: 'كشف أخصائي',
      price: 50,
      type: ServiceType.CONSULTATION,
    },
    {
      code: 'CONSULT-CONS',
      name: 'كشف استشاري',
      price: 80,
      type: ServiceType.CONSULTATION,
    },
    {
      code: 'ER-VISIT',
      name: 'كشف طوارئ',
      price: 40,
      type: ServiceType.CONSULTATION,
    },
    {
      code: 'BED-GEN',
      name: 'إقامة - غرفة عامة',
      price: 100,
      type: ServiceType.BED,
    },
    {
      code: 'BED-ICU',
      name: 'إقامة - عناية مركزة',
      price: 300,
      type: ServiceType.BED,
    },
  ];

  for (const s of otherServices) {
    await prisma.serviceItem.upsert({
      where: { code: s.code },
      update: {},
      create: {
        hospitalId: hospital.id,
        code: s.code,
        name: s.name,
        type: s.type,
        defaultPrice: s.price,
      },
    });
  }

  if (!isProduction) {
    // 9. شركات التأمين
    const provider = await prisma.insuranceProvider.upsert({
      where: { code: 'INS-LIBYA' },
      update: {},
      create: {
        hospitalId: hospital.id,
        code: 'INS-LIBYA',
        name: 'Libya Insurance Co.',
      },
    });

    await prisma.insurancePolicy.create({
      data: {
        insuranceProviderId: provider.id,
        name: 'Gold Policy',
        priceListId: insuranceList.id,
        patientCopayRate: 0.1, // 10%
      },
    });
  }

  // 10. العنابر وغرف العمليات
  const wardExists = await prisma.ward.findFirst({
    where: { hospitalId: hospital.id, name: 'General Ward' },
  });
  let wardId = wardExists?.id;

  if (!wardExists) {
    const ward = await prisma.ward.create({
      data: {
        hospitalId: hospital.id,
        name: 'General Ward',
        type: 'General',
        gender: 'Mixed',
      },
    });
    wardId = ward.id;

    const room = await prisma.room.create({
      data: {
        hospitalId: hospital.id,
        wardId: ward.id,
        roomNumber: '101',
      },
    });

    await prisma.bed.createMany({
      data: [
        {
          hospitalId: hospital.id,
          wardId: ward.id,
          roomId: room.id,
          bedNumber: 'A',
          status: 'AVAILABLE',
        },
        {
          hospitalId: hospital.id,
          wardId: ward.id,
          roomId: room.id,
          bedNumber: 'B',
          status: 'AVAILABLE',
        },
      ],
    });
  }

  const otExists = await prisma.operatingTheatre.findFirst({
    where: { hospitalId: hospital.id },
  });
  if (!otExists) {
    await prisma.operatingTheatre.create({
      data: {
        hospitalId: hospital.id,
        name: 'OT Room 1 (General)',
      },
    });
  }

  // 11. الورديات
  const shiftExists = await prisma.workShift.findFirst({
    where: { hospitalId: hospital.id },
  });
  if (!shiftExists) {
    await prisma.workShift.create({
      data: {
        hospitalId: hospital.id,
        name: 'Morning Shift',
        type: ShiftType.MORNING,
        startTime: '08:00',
        endTime: '16:00',
      },
    });
  }

  console.log('✅ ALL SEEDS COMPLETED SUCCESSFULLY! System is ready.');

  // ====================================================
  // 12. CDSS Rules (قواعد دعم القرار) ✅ [NEW]
  // ====================================================

  // 1. Vital Signs Critical Values
  const vitalRules = [
    {
      vitalType: 'BP_SYS',
      vitalName: 'Systolic Blood Pressure',
      unit: 'mmHg',
      criticalHigh: 180,
      criticalLow: 90,
      action: 'Notify Physician immediately',
    },
    {
      vitalType: 'BP_DIA',
      vitalName: 'Diastolic Blood Pressure',
      unit: 'mmHg',
      criticalHigh: 120,
      criticalLow: 60,
      action: 'Notify Physician immediately',
    },
    {
      vitalType: 'TEMP',
      vitalName: 'Temperature',
      unit: 'C',
      criticalHigh: 39.5,
      criticalLow: 35,
      action: 'Check for infection/hypothermia',
    },
    {
      vitalType: 'SPO2',
      vitalName: 'Oxygen Saturation',
      unit: '%',
      criticalHigh: undefined,
      criticalLow: 90,
      action: 'Administer Oxygen if needed',
    },
    {
      vitalType: 'HR', // Pulse
      vitalName: 'Heart Rate',
      unit: 'bpm',
      criticalHigh: 120,
      criticalLow: 50,
      action: 'ECG required',
    },
  ];

  for (const r of vitalRules) {
    await prisma.vitalCriticalValue.upsert({
      where: {
        vitalType_ageGroup: {
          vitalType: r.vitalType,
          ageGroup: 'ADULT', // Default to ADULT for now
        },
      },
      update: {},
      create: {
        vitalType: r.vitalType,
        vitalName: r.vitalName,
        unit: r.unit,
        criticalHigh: r.criticalHigh ? Number(r.criticalHigh) : undefined,
        criticalLow: r.criticalLow ? Number(r.criticalLow) : undefined,
        action: r.action,
        isActive: true,
        ageGroup: 'ADULT',
      },
    });
  }

  // 2. Lab Critical Values
  const labRules = [
    {
      code: 'FBS',
      name: 'Fasting Blood Sugar',
      unit: 'mg/dL',
      panicHigh: 400,
      panicLow: 40,
      criticalHigh: 200,
      criticalLow: 60,
    },
    {
      code: 'HGB',
      name: 'Hemoglobin',
      unit: 'g/dL',
      panicHigh: 20,
      panicLow: 6,
      criticalHigh: 18,
      criticalLow: 8,
    },
    {
      code: 'PLT',
      name: 'Platelets',
      unit: '10^3/uL',
      panicHigh: 1000,
      panicLow: 20,
      criticalHigh: 600,
      criticalLow: 100,
    },
  ];

  for (const r of labRules) {
    await prisma.labCriticalValue.upsert({
      where: {
        labTestCode_ageGroup_gender: {
          labTestCode: r.code,
          ageGroup: 'ADULT', // Default
          gender: 'MALE', // Default (schema requires unique, implying we might need separate rules per gender or use a specific enum value if allowed to be null, but compound unique usually dislikes nulls in some DBs. Let's use specific values)
        },
      },
      update: {},
      create: {
        labTestCode: r.code,
        labTestName: r.name,
        unit: r.unit,
        panicHigh: r.panicHigh,
        panicLow: r.panicLow,
        criticalHigh: r.criticalHigh,
        criticalLow: r.criticalLow,
        action: 'Immediate Notification',
        isActive: true,
        ageGroup: 'ADULT',
        gender: 'MALE',
      },
    });
  }

  // 3. Drug Interactions & CDSS ✅ [MODULAR]
  await seedCDSS();

  // 4. Clinical Data (ICD-10 & Products) ✅ [MODULAR]
  await seedMedicalData();

  // 5. Lab & Radiology Catalogs with Pricing ✅ [MODULAR]
  await seedLabRadiology();

  console.log('✅ ALL SEEDS COMPLETED SUCCESSFULLY! System is ready.');

  // 12. إعدادات النظام الافتراضية (System Settings)
  const defaultSettings = [
    {
      key: 'billing.roomDayPolicy',
      value: 'COMPLETED_24H',
      type: 'STRING',
      group: 'BILLING',
      description:
        'طريقة احتساب أيام الإقامة للحالات الجديدة؛ لا تغير طريقة حساب الدخول القائم.',
    },
    {
      key: 'billing.roomTimeZone',
      value: 'Africa/Tripoli',
      type: 'STRING',
      group: 'BILLING',
      description:
        'التوقيت المحلي المستخدم في احتساب ليالي المبيت للحالات الجديدة.',
    },
    {
      key: 'billing.debtLimit',
      value: '0.01',
      type: 'NUMBER',
      group: 'BILLING',
      description: 'الحد الأدنى للمديونية المسموح بها',
    },
    {
      key: 'billing.currency',
      value: 'LYD',
      type: 'STRING',
      group: 'BILLING',
      description: 'العملة الافتراضية للنظام',
    },
    {
      key: 'accounting.allowNegativeStock',
      value: 'false',
      type: 'BOOLEAN',
      group: 'INVENTORY',
      description: 'السماح بالسحب بالسالب من المخزون',
    },
    {
      key: 'inventory.requireMaterialRequestApproval',
      value: 'true',
      type: 'BOOLEAN',
      group: 'INVENTORY',
      description: 'إلزامية اعتماد طلبات المواد قبل الصرف',
    },
    {
      key: 'inventory.autoFefoAllocation',
      value: 'false',
      type: 'BOOLEAN',
      group: 'INVENTORY',
      description: 'السحب التلقائي بنظام (FEFO)',
    },
    {
      key: 'purchases.requirePoApproval',
      value: 'true',
      type: 'BOOLEAN',
      group: 'INVENTORY',
      description: 'إلزامية اعتماد أوامر الشراء من الإدارة',
    },
    {
      key: 'medical.defaultLanguage',
      value: 'ar',
      type: 'STRING',
      group: 'MEDICAL',
      description: 'اللغة الافتراضية للتقارير الطبية',
    },
    // MPI (Master Patient Index) Settings
    {
      key: 'mpi.autoLinkEnabled',
      value: 'true',
      type: 'BOOLEAN',
      group: 'MPI',
      description: 'تفعيل الربط التلقائي مع السجل الوطني الموحد للمرضى',
    },
    {
      key: 'mpi.searchOnRegister',
      value: 'true',
      type: 'BOOLEAN',
      group: 'MPI',
      description: 'البحث التلقائي في الشبكة الوطنية عند تسجيل مريض جديد',
    },
    {
      key: 'mpi.shareDataConsent',
      value: 'true',
      type: 'BOOLEAN',
      group: 'MPI',
      description:
        'مشاركة البيانات الديموغرافية مع الشبكة الوطنية (يتطلب موافقة المريض)',
    },
    // OTP Settings (Disabled by default)
    {
      key: 'otp.enabled',
      value: 'false',
      type: 'BOOLEAN',
      group: 'OTP',
      description: 'تفعيل رسائل التحقق OTP عند تسجيل/ربط المريض بالسجل الوطني',
    },
    {
      key: 'otp.channel',
      value: 'console',
      type: 'STRING',
      group: 'OTP',
      description: 'قناة إرسال OTP (console / telegram / sms)',
    },
    {
      key: 'otp.expiryMinutes',
      value: '5',
      type: 'NUMBER',
      group: 'OTP',
      description: 'مدة صلاحية رمز التحقق بالدقائق',
    },
    {
      key: 'otp.maxAttempts',
      value: '3',
      type: 'NUMBER',
      group: 'OTP',
      description: 'الحد الأقصى لمحاولات إدخال رمز التحقق',
    },
  ];

  for (const s of defaultSettings) {
    await prisma.systemSetting.upsert({
      where: { hospitalId_key: { hospitalId: hospital.id, key: s.key } },
      update: {},
      create: {
        hospitalId: hospital.id,
        key: s.key,
        value: s.value,
        type: s.type as any,
        group: s.group,
        description: s.description,
      },
    });
  }
  console.log('⚙️ System Settings: Done.');

  // ====================================================
  // 12. بنود خدمات العناية المركزة (ICU Service Items)
  // ====================================================

  const icuServiceItems = [
    {
      code: 'ICU_BED_DAILY',
      name: 'رسوم سرير العناية المركزة (يومي)',
      type: 'BED' as const,
      defaultPrice: 200,
    },
    {
      code: 'ICU_VENTILATOR_DAILY',
      name: 'رسوم جهاز التنفس الصناعي (يومي)',
      type: 'PROCEDURE' as const,
      defaultPrice: 200,
    },
    {
      code: 'ICU_MONITOR_DAILY',
      name: 'رسوم جهاز المراقبة القلبية (يومي)',
      type: 'PROCEDURE' as const,
      defaultPrice: 200,
    },
    {
      code: 'ICU_INFUSION_PUMP_DAILY',
      name: 'رسوم مضخة التسريب الوريدي (يومي)',
      type: 'PROCEDURE' as const,
      defaultPrice: 200,
    },
    {
      code: 'ICU_DRIP_ADMIN',
      name: 'رسوم إدارة الأدوية الوريدية',
      type: 'PROCEDURE' as const,
      defaultPrice: 200,
    },
    {
      code: 'ICU_FEEDING_PUMP_DAILY',
      name: 'رسوم مضخة التغذية (يومي)',
      type: 'PROCEDURE' as const,
      defaultPrice: 200,
    },
    {
      code: 'ICU_DIALYSIS_DAILY',
      name: 'رسوم غسيل الكلى / CRRT (يومي)',
      type: 'PROCEDURE' as const,
      defaultPrice: 500,
    },
    {
      code: 'ICU_ECMO_DAILY',
      name: 'رسوم جهاز ECMO (يومي)',
      type: 'PROCEDURE' as const,
      defaultPrice: 1000,
    },
    {
      code: 'ICU_EQUIPMENT_DAILY',
      name: 'رسوم معدات العناية المركزة (عام)',
      type: 'PROCEDURE' as const,
      defaultPrice: 150,
    },
    // خدمات الولادة (OBGYN)
    {
      code: 'DELIVERY_NORMAL',
      name: 'رسوم ولادة طبيعية',
      type: 'PROCEDURE' as const,
      defaultPrice: 500,
    },
    {
      code: 'DELIVERY_CESAREAN',
      name: 'رسوم ولادة قيصرية',
      type: 'PROCEDURE' as const,
      defaultPrice: 1500,
    },
    {
      code: 'DELIVERY_ASSISTED',
      name: 'رسوم ولادة مساعدة',
      type: 'PROCEDURE' as const,
      defaultPrice: 800,
    },
  ];

  for (const item of icuServiceItems) {
    await prisma.serviceItem.upsert({
      where: { code: item.code },
      update: {},
      create: {
        hospitalId: hospital.id,
        code: item.code,
        name: item.name,
        type: item.type as any,
        defaultPrice: item.defaultPrice,
        isActive: true,
        isBillable: true,
      },
    });
  }

  for(const [key,name] of Object.entries(obServices)){
    if(await prisma.serviceItem.findFirst({where:{hospitalId:hospital.id,code:key}})) continue;
    const code=key+'_H'+hospital.id;
    await prisma.serviceItem.createMany({data:[{hospitalId:hospital.id,code,name,type:'PROCEDURE',defaultPrice:'0.0000',isActive:false,isBillable:true}],skipDuplicates:true});
  }
  console.log('🏥 ICU & OBGYN Service Items: Done.');

  console.log('✅ Base seeding completed.');
  return hospital;
}

(isProduction ? bootstrapProduction() : main())
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
