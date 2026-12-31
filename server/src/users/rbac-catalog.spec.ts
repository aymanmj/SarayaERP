// src/users/rbac-catalog.spec.ts
import {
  detectSodConflicts,
  ENTERPRISE_ROLE_DEFINITIONS,
} from './rbac-catalog';

describe('Enterprise RBAC 2.0 Catalog & SoD Invariants', () => {
  it('ensures HR roles never hold Finance approval/disbursement/reversal/closing or accounting permissions', () => {
    const forbiddenForHr = [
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
    for (const roleName of ['HR', 'HR_MANAGER', 'HR_OFFICER']) {
      const def = ENTERPRISE_ROLE_DEFINITIONS.find((r) => r.name === roleName);
      expect(def).toBeDefined();
      for (const perm of forbiddenForHr) {
        expect(def!.permissions).not.toContain(perm);
      }
      expect(detectSodConflicts(def!.permissions)).toEqual([]);
    }
  });

  it('ensures Finance roles never hold payroll:prepare, payroll:manage, or HR operational permissions', () => {
    const forbiddenForFinance = [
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
    for (const roleName of ['FINANCE_MANAGER', 'ACCOUNTANT']) {
      const def = ENTERPRISE_ROLE_DEFINITIONS.find((r) => r.name === roleName);
      expect(def).toBeDefined();
      for (const perm of forbiddenForFinance) {
        expect(def!.permissions).not.toContain(perm);
      }
      expect(def!.permissions).toContain('payroll:view');
      expect(def!.permissions).toContain('payroll:approve');
      expect(def!.permissions).toContain('acc:dashboard:view');
      expect(def!.permissions).toContain('users:view');
      expect(detectSodConflicts(def!.permissions)).toEqual([]);
    }
  });

  it('ensures AUDITOR is strictly read-only for payroll mutations', () => {
    const auditor = ENTERPRISE_ROLE_DEFINITIONS.find(
      (r) => r.name === 'AUDITOR',
    );
    expect(auditor).toBeDefined();
    expect(auditor!.permissions).toContain('payroll:view');
    expect(auditor!.permissions).not.toContain('payroll:prepare');
    expect(auditor!.permissions).not.toContain('payroll:approve');
    expect(auditor!.permissions).not.toContain('payroll:disburse');
    expect(auditor!.permissions).not.toContain('payroll:close');
  });

  it('detects SoD conflict pairs when combined in a custom role', () => {
    const conflicts = detectSodConflicts([
      'payroll:prepare',
      'payroll:approve',
      'payroll:disburse',
    ]);
    expect(conflicts).toHaveLength(2);
    expect(detectSodConflicts(['payroll:view', 'payroll:prepare'])).toEqual([]);
  });
});
