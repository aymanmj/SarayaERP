import { Injectable, NotFoundException } from '@nestjs/common';

interface SoftDeleteOptions {
  notFoundMessage: string;
  where: Record<string, unknown>; // شروط البحث عن السجل (مثلاً { id, hospitalId, isDeleted: false })
  extraUpdateData?: Record<string, unknown>; // حقول إضافية نريد تعديلها (مثلاً isActive: false)
}

interface SoftDeleteDelegate {
  findFirst: (args: {
    where: Record<string, unknown>;
  }) => Promise<{ id: number } | null>;
  update: (args: {
    where: { id: number };
    data: Record<string, unknown>;
  }) => Promise<unknown>;
}

/**
 * خدمة عامة لإجراء soft delete لأي جدول يدعم:
 * - findFirst({ where })
 * - update({ where: { id }, data })
 */
@Injectable()
export class SoftDeleteService {
  /**
   * delegate هو كائن Prisma مثل prisma.patient أو prisma.encounter أو prisma.serviceItem ...
   */
  async softDelete(
    delegate: SoftDeleteDelegate,
    options: SoftDeleteOptions,
    userId: number,
  ) {
    const record = await delegate.findFirst({
      where: options.where,
    });

    if (!record) {
      throw new NotFoundException(options.notFoundMessage);
    }

    const now = new Date();

    await delegate.update({
      where: { id: record.id },
      data: {
        isDeleted: true,
        deletedAt: now,
        deletedById: userId,
        ...(options.extraUpdateData ?? {}),
      },
    });

    return { success: true };
  }
}
