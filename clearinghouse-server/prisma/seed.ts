import {
  ActorType,
  ContractStatus,
  HisVendor,
  PayerType,
  PolicyStatus,
  PrismaClient,
  UserRole,
} from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'node:crypto';
import { Money } from '../src/common/utils/money.util';

const prisma = new PrismaClient();

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

async function main() {
  const defaultPassword =
    process.env.CLEARINGHOUSE_DEMO_PASSWORD || 'Clearinghouse@2026!';
  const passwordHash = await bcrypt.hash(defaultPassword, 10);

  const sarayaHospital = await prisma.providerOrganization.upsert({
    where: { code: 'HOSP-SARAYA-01' },
    update: {},
    create: {
      code: 'HOSP-SARAYA-01',
      nameAr: 'مستشفى السرايا التخصصي — طرابلس',
      nameEn: 'Al-Saraya Specialized Hospital - Tripoli',
      hisVendor: HisVendor.SARAYA_ERP,
      licenseNumber: 'MOH-LY-00101',
    },
  });

  const externalHospital = await prisma.providerOrganization.upsert({
    where: { code: 'HOSP-TRIPOLI-EXT' },
    update: {},
    create: {
      code: 'HOSP-TRIPOLI-EXT',
      nameAr: 'مستشفى طرابلس المركزي (نظام خارجي)',
      nameEn: 'Tripoli Central Hospital (External HIS)',
      hisVendor: HisVendor.EXTERNAL_HIS,
      licenseNumber: 'MOH-LY-00205',
    },
  });

  const phif = await prisma.payerOrganization.upsert({
    where: { code: 'LY-PHIF' },
    update: {},
    create: {
      code: 'LY-PHIF',
      nameAr: 'صندوق التأمين الصحي العام (PHIF)',
      nameEn: 'Public Health Insurance Fund (Libya)',
      payerType: PayerType.PUBLIC_FUND,
      licenseNumber: 'LISA-PUB-001',
    },
  });

  const libyaIns = await prisma.payerOrganization.upsert({
    where: { code: 'LY-LIBYA-INS' },
    update: {},
    create: {
      code: 'LY-LIBYA-INS',
      nameAr: 'شركة ليبيا للتأمين الطبي',
      nameEn: 'Libya Medical Insurance Co.',
      payerType: PayerType.PRIVATE_INSURER,
      licenseNumber: 'LISA-PRV-014',
    },
  });

  await prisma.payerOrganization.upsert({
    where: { code: 'LY-SAHARA-INS' },
    update: {},
    create: {
      code: 'LY-SAHARA-INS',
      nameAr: 'شركة الصحارى للتأمين التكافلي',
      nameEn: 'Sahara Takaful Insurance Co.',
      payerType: PayerType.PRIVATE_INSURER,
      licenseNumber: 'LISA-PRV-022',
    },
  });

  const start = new Date('2026-01-01T00:00:00.000Z');
  const end = new Date('2027-12-31T23:59:59.000Z');

  for (const [provider, payer, code] of [
    [sarayaHospital, phif, 'CTR-SARAYA-PHIF-2026'],
    [sarayaHospital, libyaIns, 'CTR-SARAYA-LIBYA-2026'],
    [externalHospital, phif, 'CTR-EXT-PHIF-2026'],
    [externalHospital, libyaIns, 'CTR-EXT-LIBYA-2026'],
  ] as const) {
    await prisma.networkContract.upsert({
      where: { contractCode: code },
      update: {},
      create: {
        providerOrgId: provider.id,
        payerOrgId: payer.id,
        contractCode: code,
        effectiveFrom: start,
        effectiveTo: end,
        clearingFeeRate: Money.toRateDbString('0.015000'),
        defaultCopayRate: Money.toRateDbString('20.000000'),
        status: ContractStatus.ACTIVE,
      },
    });
  }

  const demoPolicy = await prisma.nationalBeneficiaryPolicy.upsert({
    where: {
      payerOrgId_policyNumber_memberNumber: {
        payerOrgId: phif.id,
        policyNumber: 'PHIF-2026-9001',
        memberNumber: 'MEM-LY-9001',
      },
    },
    update: {},
    create: {
      payerOrgId: phif.id,
      nationalId: '119900112233',
      globalPatientId: 'GPI-LY-119900112233',
      memberNumber: 'MEM-LY-9001',
      policyNumber: 'PHIF-2026-9001',
      planCode: 'GOLD-NAT-2026',
      beneficiaryName: 'عمر محمد الفيتوري',
      annualLimit: Money.toDbString('5000.000'),
      copayPercent: Money.toRateDbString('15.000000'),
      currency: 'LYD',
      effectiveFrom: start,
      effectiveTo: end,
      status: PolicyStatus.ACTIVE,
    },
  });

  await prisma.nationalCoverageLedger.upsert({
    where: { policyId: demoPolicy.id },
    update: {},
    create: {
      policyId: demoPolicy.id,
      usedAmount: Money.toDbString('0.000'),
      reservedAmount: Money.toDbString('0.000'),
      settledAmount: Money.toDbString('0.000'),
    },
  });

  const users = [
    {
      username: 'provider_admin',
      email: 'billing@saraya-hosp.ly',
      fullName: 'مسؤول مطالبات مستشفى السرايا',
      actorType: ActorType.PROVIDER,
      role: UserRole.PROVIDER_ADMIN,
      providerOrgId: sarayaHospital.id,
      payerOrgId: null,
    },
    {
      username: 'phif_reviewer',
      email: 'reviewer@phif.gov.ly',
      fullName: 'مراجع صندوق التأمين الصحي العام',
      actorType: ActorType.PAYER,
      role: UserRole.PAYER_REVIEWER,
      providerOrgId: null,
      payerOrgId: phif.id,
    },
    {
      username: 'libya_reviewer',
      email: 'reviewer@libya-ins.ly',
      fullName: 'مراجع شركة ليبيا للتأمين',
      actorType: ActorType.PAYER,
      role: UserRole.PAYER_REVIEWER,
      providerOrgId: null,
      payerOrgId: libyaIns.id,
    },
    {
      username: 'clh_operator',
      email: 'operator@nchic.gov.ly',
      fullName: 'مدير تشغيل غرفة المقاصة الوطنية',
      actorType: ActorType.CLEARINGHOUSE_OPERATOR,
      role: UserRole.OPERATOR_ADMIN,
      providerOrgId: null,
      payerOrgId: null,
    },
    {
      username: 'lisa_regulator',
      email: 'supervision@lisa.gov.ly',
      fullName: 'مفتش هيئة الإشراف على التأمين (LISA)',
      actorType: ActorType.REGULATOR,
      role: UserRole.REGULATOR_AUDITOR,
      providerOrgId: null,
      payerOrgId: null,
    },
  ];

  for (const user of users) {
    await prisma.clearinghouseUser.upsert({
      where: { username: user.username },
      update: {},
      create: { ...user, passwordHash },
    });
  }

  const devClientSecret =
    process.env.CLEARINGHOUSE_DEMO_CLIENT_SECRET ||
    'saraya_clh_demo_secret_2026';
  const devHmacSecret =
    process.env.CLEARINGHOUSE_DEMO_HMAC_SECRET || randomBytes(32).toString('hex');

  await prisma.integrationClient.upsert({
    where: { clientId: 'saraya-hosp-01-client' },
    update: {},
    create: {
      clientId: 'saraya-hosp-01-client',
      actorType: ActorType.PROVIDER,
      providerOrgId: sarayaHospital.id,
      clientSecretHash: sha256Hex(devClientSecret),
      hmacSigningSecret: devHmacSecret,
      mtlsSubjectDn: 'CN=saraya-hosp-01.alsarayatech.ly,O=SarayaHealth',
      allowedScopes: 'Eligibility.read PreAuth.write ClaimBatch.write',
      isActive: true,
    },
  });

  console.log('Seeded Saraya National Clearinghouse demo entities.');
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
