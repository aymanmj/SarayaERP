import type { Prisma } from '@prisma/client';

// ADMIN and broad permission bypasses do not establish a clinical qualification.
export const witnessAssignment = {
  some: {
    role: {
      name: { not: 'ADMIN' },
      rolePermissions: { some: { permission: { code: 'obgyn:witness' } } },
    },
  },
} satisfies Prisma.UserRoleListRelationFilter;
