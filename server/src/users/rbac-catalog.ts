// src/users/rbac-catalog.ts
import type { PrismaService } from '../prisma/prisma.service';

export interface PermissionSeedDef {
  code: string;
  description: string;
}

export interface RoleSeedDef {
  name: string;
  description: string;
  isSystem: boolean;
  permissions: string[];
  /** Permissions that MUST be stripped from this role on sync (SoD guarantees). */
  stripPermissions?: string[];
}

export const CORE_PERMISSIONS: PermissionSeedDef[] = [
  { code: 'obgyn:view', description: 'عرض قسم النساء والولادة' },
  { code: 'obgyn:manage', description: 'إدارة قسم النساء والولادة' },
  {
    code: 'obgyn:witness',
    description: 'الشهادة المستقلة لإجراءات بنك التجميد',
  },
  { code: 'consent-forms:view', description: 'عرض نماذج الموافقة المستنيرة' },
  {
    code: 'consent-forms:manage',
    description: 'إدارة نماذج الموافقة المستنيرة',
  },
  { code: 'billing:manage', description: 'إدارة الفوترة' },
  // Baseline & self-service
  { code: 'dashboard:view', description: 'عرض لوحة المتابعة الرئيسية' },
  { code: 'notifications:view', description: 'عرض الإشعارات' },
  { code: 'notifications:manage', description: 'إدارة الإشعارات' },
  {
    code: 'quality:incidents:report',
    description: 'الإبلاغ عن حادثة جودة أو Near Miss',
  },
  { code: 'users:view', description: 'عرض المستخدمين والأدوار' },
  { code: 'users:manage', description: 'إدارة المستخدمين والأدوار' },
  { code: 'hr:self:view', description: 'عرض بوابة الخدمة الذاتية للموظف' },
  { code: 'hr:leaves:request', description: 'تقديم طلب إجازة شخصية' },

  // Payroll granular SoD & regulatory closing permissions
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

  // Commissions & visiting doctors
  { code: 'commission:view', description: 'عرض قواعد وتسويات عمولات الأطباء' },
  {
    code: 'commission:manage',
    description: 'إدارة قواعد العمولات وإعداد مسودات تسويات الأطباء المتعاونين',
  },

  // HR management
  { code: 'hr:view', description: 'عرض الموارد البشرية والاعتمادات' },
  { code: 'hr:manage', description: 'إدارة الموارد البشرية والاعتمادات' },
  { code: 'hr:dashboard:view', description: 'عرض لوحة الموارد البشرية' },
  { code: 'hr:employees:view', description: 'عرض ملفات الموظفين' },
  { code: 'hr:employees:manage', description: 'إدارة ملفات الموظفين' },
  { code: 'hr:shifts:manage', description: 'إدارة الورديات وجدول المناوبات' },
  { code: 'hr:leave:manage', description: 'إدارة الإجازات' },
  { code: 'hr:payroll:manage', description: 'إعداد ومراجعة شاشات الرواتب' },
  { code: 'hr:attendance:manage', description: 'إدارة الحضور والانصراف' },
  { code: 'attendance:manage', description: 'إدارة الحضور والانصراف والبصمة' },
  { code: 'hr:credentials:view', description: 'عرض تراخيص الكادر الطبي' },
  {
    code: 'hr:credentials:manage',
    description: 'إدارة تراخيص الكادر الطبي والشهادات الصحية',
  },
  {
    code: 'hr:credentials:verify',
    description: 'التحقق من تراخيص الكادر الطبي والشهادات الصحية',
  },
  { code: 'departments:view', description: 'عرض الأقسام' },
  { code: 'specialties:view', description: 'عرض التخصصات' },

  // Finance & Accounting
  {
    code: 'acc:dashboard:view',
    description: 'عرض لوحة المحاسبة ودليل الحسابات',
  },
  { code: 'acc:entries:view', description: 'عرض القيود ودفتر اليومية' },
  {
    code: 'acc:entries:create',
    description: 'إنشاء القيود اليدوية وأذونات الصرف',
  },
  { code: 'acc:reports:view', description: 'عرض التقارير المالية' },
  {
    code: 'acc:settings:manage',
    description: 'إدارة السنوات والإعدادات المالية',
  },
  { code: 'acc:year:close', description: 'إقفال السنة المالية' },
  { code: 'acc:cost_centers:manage', description: 'إدارة مراكز التكلفة' },
  { code: 'acc:opening-balances', description: 'إدخال الأرصدة الافتتاحية' },
  { code: 'acc:treasury:manage', description: 'إدارة الخزينة والمصارف' },
  {
    code: 'acc:treasury:approve',
    description: 'اعتماد حركات الخزينة والمصارف',
  },
  { code: 'reports:manage', description: 'إدارة التقارير التحليلية' },
  { code: 'analytics:manage', description: 'إدارة التحليلات التنفيذية' },

  // Compliance & Audit
  { code: 'admin:audit:view', description: 'عرض سجلات التدقيق الأمني' },
  { code: 'compliance:view', description: 'عرض لوحة تدقيق الامتثال' },
  { code: 'audit:manage', description: 'إدارة سجلات التدقيق' },
  { code: 'archive:view', description: 'عرض الأرشيف الإلكتروني' },
  {
    code: 'archive:correspondence:route',
    description: 'إحالة المراسلات في الأرشيف',
  },
];

const BASELINE_STAFF_PERMS = [
  'dashboard:view',
  'notifications:view',
  'notifications:manage',
  'quality:incidents:report',
  'users:view',
  'hr:self:view',
  'hr:leaves:request',
];

const HR_SOD_STRIP_LIST = [
  'payroll:manage',
  'payroll:approve',
  'payroll:disburse',
  'payroll:reverse',
  'payroll:hold:release',
  'payroll:close',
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
];

const FINANCE_SOD_STRIP_LIST = [
  'payroll:prepare',
  'payroll:manage',
  'hr:view',
  'hr:manage',
  'hr:dashboard:view',
  'hr:employees:view',
  'hr:employees:manage',
  'hr:shifts:manage',
  'hr:leave:manage',
  'hr:attendance:manage',
  'hr:credentials:view',
  'hr:credentials:manage',
  'hr:credentials:verify',
  'hr:payroll:manage',
  'attendance:manage',
];

export const ENTERPRISE_ROLE_DEFINITIONS: RoleSeedDef[] = [
  {
    name: 'FINANCE_MANAGER',
    description:
      'المدير المالي: مراجعة واعتماد وإرجاع وصرف وعكس وإقفال مسيرات الرواتب والتقارير المالية',
    isSystem: true,
    permissions: [
      ...BASELINE_STAFF_PERMS,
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
    stripPermissions: FINANCE_SOD_STRIP_LIST,
  },
  {
    name: 'ACCOUNTANT',
    description: 'المحاسب العام: مراجعة وصرف وترحيل المرتبات والقيود المحاسبية',
    isSystem: true,
    permissions: [
      ...BASELINE_STAFF_PERMS,
      'acc:dashboard:view',
      'acc:entries:view',
      'acc:entries:create',
      'acc:reports:view',
      'payroll:view',
      'payroll:approve',
      'payroll:disburse',
      'payroll:reverse',
      'payroll:hold:release',
      'commission:view',
    ],
    stripPermissions: FINANCE_SOD_STRIP_LIST,
  },
  {
    name: 'HR_MANAGER',
    description:
      'مدير الموارد البشرية: إدارة شؤون الموظفين وإعداد وإحالة مسودات الرواتب دون صلاحية الاعتماد المالي',
    isSystem: true,
    permissions: [
      ...BASELINE_STAFF_PERMS,
      'hr:view',
      'hr:manage',
      'hr:dashboard:view',
      'hr:employees:view',
      'hr:employees:manage',
      'hr:shifts:manage',
      'hr:leave:manage',
      'hr:payroll:manage',
      'hr:attendance:manage',
      'attendance:manage',
      'hr:credentials:view',
      'hr:credentials:manage',
      'hr:credentials:verify',
      'departments:view',
      'specialties:view',
      'payroll:view',
      'payroll:prepare',
      'commission:view',
      'commission:manage',
      'archive:view',
      'archive:correspondence:route',
    ],
    stripPermissions: HR_SOD_STRIP_LIST,
  },
  {
    name: 'HR_OFFICER',
    description:
      'موظف موارد بشرية: إدارة ملفات الموظفين والحضور وإعداد مسودات الرواتب فقط',
    isSystem: true,
    permissions: [
      ...BASELINE_STAFF_PERMS,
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
    stripPermissions: HR_SOD_STRIP_LIST,
  },
  {
    name: 'HR',
    description:
      'الموارد البشرية: إعداد وإحالة مسودات الرواتب دون الاعتماد المالي',
    isSystem: true,
    permissions: [
      ...BASELINE_STAFF_PERMS,
      'hr:view',
      'hr:manage',
      'hr:dashboard:view',
      'hr:employees:view',
      'hr:employees:manage',
      'hr:shifts:manage',
      'hr:leave:manage',
      'hr:payroll:manage',
      'hr:attendance:manage',
      'attendance:manage',
      'hr:credentials:view',
      'hr:credentials:manage',
      'hr:credentials:verify',
      'departments:view',
      'specialties:view',
      'payroll:view',
      'payroll:prepare',
      'commission:view',
      'commission:manage',
    ],
    stripPermissions: HR_SOD_STRIP_LIST,
  },
  {
    name: 'AUDITOR',
    description:
      'المدقق المالي والأمني: صلاحيات قراءة والاطلاع على الامتثال وسجلات التدقيق',
    isSystem: true,
    permissions: [
      ...BASELINE_STAFF_PERMS,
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
    stripPermissions: [
      'payroll:prepare',
      'payroll:approve',
      'payroll:disburse',
      'payroll:reverse',
      'payroll:hold:release',
      'payroll:close',
      'payroll:manage',
    ],
  },
];

export const BASELINE_SELF_SERVICE_ROLES = [
  'DOCTOR',
  'NURSE',
  'RECEPTION',
  'PHARMACIST',
  'LAB_TECH',
  'RAD_TECH',
  'CASHIER',
  'QUALITY_OFFICER',
  'RCM_MANAGER',
  'STORE_KEEPER',
  'IT_ADMIN',
];

export const SOD_CONFLICT_PAIRS: ReadonlyArray<[string, string, string]> = [
  [
    'payroll:prepare',
    'payroll:approve',
    'لا يجوز جمع إعداد مسودات الرواتب (payroll:prepare) مع اعتمادها ماليًا (payroll:approve) في نفس الدور.',
  ],
  [
    'payroll:prepare',
    'payroll:disburse',
    'لا يجوز جمع إعداد مسودات الرواتب (payroll:prepare) مع صرفها (payroll:disburse) في نفس الدور.',
  ],
  [
    'payroll:prepare',
    'payroll:reverse',
    'لا يجوز جمع إعداد مسودات الرواتب (payroll:prepare) مع عكسها (payroll:reverse) في نفس الدور.',
  ],
];

export function detectSodConflicts(permissionCodes: string[]): string[] {
  const set = new Set(permissionCodes);
  const warnings: string[] = [];
  for (const [a, b, msg] of SOD_CONFLICT_PAIRS) {
    if (set.has(a) && set.has(b)) {
      warnings.push(msg);
    }
  }
  return warnings;
}

export async function syncRbacCatalog(prisma: PrismaService) {
  let permissionsUpserted = 0;
  for (const p of CORE_PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: p.code },
      update: { description: p.description },
      create: { code: p.code, description: p.description },
    });
    permissionsUpserted += 1;
  }

  const allPerms = await prisma.permission.findMany({
    select: { id: true, code: true },
  });
  const permIdByCode = new Map(allPerms.map((p) => [p.code, p.id]));

  let rolesSynced = 0;
  let assignmentsAdded = 0;
  let assignmentsRemoved = 0;

  for (const def of ENTERPRISE_ROLE_DEFINITIONS) {
    const role = await prisma.role.upsert({
      where: { name: def.name },
      update: {},
      create: {
        name: def.name,
        description: def.description,
        isSystem: def.isSystem,
      },
    });
    rolesSynced += 1;

    const toAddIds = def.permissions
      .map((code) => permIdByCode.get(code))
      .filter((id): id is number => id !== undefined);
    if (toAddIds.length > 0) {
      const added = await prisma.rolePermission.createMany({
        data: toAddIds.map((permissionId) => ({
          roleId: role.id,
          permissionId,
        })),
        skipDuplicates: true,
      });
      assignmentsAdded += added.count;
    }

    if (def.stripPermissions?.length) {
      const stripIds = def.stripPermissions
        .map((code) => permIdByCode.get(code))
        .filter((id): id is number => id !== undefined);
      if (stripIds.length > 0) {
        const removed = await prisma.rolePermission.deleteMany({
          where: { roleId: role.id, permissionId: { in: stripIds } },
        });
        assignmentsRemoved += removed.count;
      }
    }
  }

  // Witnessing requires an independent, explicitly assigned role, including on upgrades.
  const adminRole = await prisma.role.findUnique({ where: { name: 'ADMIN' } });
  if (adminRole) {
    const witnessId = permIdByCode.get('obgyn:witness');
    if (witnessId) {
      const removed = await prisma.rolePermission.deleteMany({
        where: { roleId: adminRole.id, permissionId: witnessId },
      });
      assignmentsRemoved += removed.count;
    }
    const adminPermIds = CORE_PERMISSIONS.filter(
      (p) => p.code !== 'obgyn:witness',
    )
      .map((p) => permIdByCode.get(p.code))
      .filter((id): id is number => id !== undefined);
    const added = await prisma.rolePermission.createMany({
      data: adminPermIds.map((permissionId) => ({
        roleId: adminRole.id,
        permissionId,
      })),
      skipDuplicates: true,
    });
    assignmentsAdded += added.count;
  }

  // Ensure baseline staff roles get self-service permissions
  const selfIds = ['hr:self:view', 'hr:leaves:request']
    .map((c) => permIdByCode.get(c))
    .filter((id): id is number => id !== undefined);
  if (selfIds.length > 0) {
    const staffRoles = await prisma.role.findMany({
      where: { name: { in: BASELINE_SELF_SERVICE_ROLES } },
      select: { id: true },
    });
    for (const r of staffRoles) {
      const added = await prisma.rolePermission.createMany({
        data: selfIds.map((permissionId) => ({
          roleId: r.id,
          permissionId,
        })),
        skipDuplicates: true,
      });
      assignmentsAdded += added.count;
    }
  }

  return {
    permissionsUpserted,
    rolesSynced,
    assignmentsAdded,
    assignmentsRemoved,
  };
}
