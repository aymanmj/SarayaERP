import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpException,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { BackupService } from './backup.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { PlatformAdminGuard } from '../auth/platform-admin.guard';
import {
  CreateBackupDto,
  PruneBackupsDto,
  RestoreBackupDto,
  UpdateBackupConfigDto,
  VerifyBackupDto,
} from './dto/backup.dto';

const BACKUP_FILENAME_PATTERN =
  /^saraya_backup_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.sql\.gz$/;

@Controller('backup')
@UseGuards(JwtAuthGuard, PermissionsGuard, PlatformAdminGuard)
export class BackupController {
  constructor(private readonly backupService: BackupService) {}

  // Backups contain the entire shared database, not a single hospital.
  private requirePlatformAdmin(user: JwtPayload) {
    if (!user.isSuperAdmin) {
      throw new ForbiddenException(
        'النسخ والاستعادة المشتركة متاحة لإدارة المنصة فقط',
      );
    }
  }

  private assertValidFilename(filename: string) {
    if (!BACKUP_FILENAME_PATTERN.test(filename)) {
      throw new HttpException(
        'صيغة اسم الملف غير صالحة',
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  // ==========================================
  // الحالة والصحة والسجل والإعدادات
  // ==========================================

  /** عرض ملخص صحة النسخ والامتثال لـ RPO/RTO */
  @Permissions('backup:view')
  @Get('health')
  async getHealthSummary(@CurrentUser() user: JwtPayload) {
    this.requirePlatformAdmin(user);
    return this.backupService.getHealthSummary();
  }

  /** عرض سجل عمليات النسخ والتحقق والاستعادة */
  @Permissions('backup:view')
  @Get('history')
  async getHistory(
    @CurrentUser() user: JwtPayload,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
  ) {
    this.requirePlatformAdmin(user);
    return this.backupService.getHistory(limit);
  }

  /** عرض حالة عامل النسخ الاحتياطي */
  @Permissions('backup:view')
  @Get('status')
  async getStatus(@CurrentUser() user: JwtPayload) {
    this.requirePlatformAdmin(user);
    return this.backupService.getStatus();
  }

  /** عرض جميع أماكن التخزين المتاحة (أقراص، USB، شبكة) */
  @Permissions('backup:view')
  @Get('storage-paths')
  async getStoragePaths(@CurrentUser() user: JwtPayload) {
    this.requirePlatformAdmin(user);
    return this.backupService.listStoragePaths();
  }

  /** عرض إعدادات النسخ الاحتياطي والجدولة والاحتفاظ */
  @Permissions('backup:view')
  @Get('config')
  async getConfig(@CurrentUser() user: JwtPayload) {
    this.requirePlatformAdmin(user);
    return this.backupService.getConfig();
  }

  /** عرض إعدادات النسخ الاحتياطي (مسار متوافق) */
  @Permissions('backup:view')
  @Get('auto-path')
  async getAutoPath(@CurrentUser() user: JwtPayload) {
    this.requirePlatformAdmin(user);
    return this.backupService.getConfig();
  }

  /** تحديث مسار النسخ التلقائي (بسيط) */
  @Permissions('backup:manage')
  @Post('auto-path')
  async setAutoPath(
    @CurrentUser() user: JwtPayload,
    @Body() body: { path: string },
  ) {
    this.requirePlatformAdmin(user);
    if (!body?.path) {
      throw new HttpException('المسار مطلوب', HttpStatus.BAD_REQUEST);
    }
    return this.backupService.setAutoBackupPath(body.path, user);
  }

  /** تحديث إعدادات النسخ الاحتياطي والجدولة والاحتفاظ الكاملة */
  @Permissions('backup:manage')
  @Post('config')
  async setConfig(
    @CurrentUser() user: JwtPayload,
    @Body() body: UpdateBackupConfigDto,
  ) {
    this.requirePlatformAdmin(user);
    return this.backupService.setConfig(body, user);
  }

  // ==========================================
  // قائمة النسخ وإنشاؤها وتنظيفها
  // ==========================================

  /** عرض جميع النسخ المتوفرة */
  @Permissions('backup:view')
  @Get()
  async getBackups(@CurrentUser() user: JwtPayload) {
    this.requirePlatformAdmin(user);
    return this.backupService.getBackups();
  }

  /** البحث في جميع الأقراص المتاحة عن نسخ احتياطية */
  @Permissions('backup:manage')
  @Post('scan')
  async scanAllPaths(@CurrentUser() user: JwtPayload) {
    this.requirePlatformAdmin(user);
    return this.backupService.scanAllPaths();
  }

  /** معاينة أو تنفيذ سياسة الاحتفاظ وتنظيف النسخ القديمة */
  @Permissions('backup:manage')
  @Post('prune')
  async pruneBackups(
    @CurrentUser() user: JwtPayload,
    @Body() body?: PruneBackupsDto,
  ) {
    this.requirePlatformAdmin(user);
    return this.backupService.pruneBackups(body ?? {}, user);
  }

  /** إنشاء نسخة احتياطية (مع إمكانية تحديد المسار + نسخ مزدوج) */
  @Permissions('backup:manage')
  @Post()
  async createBackup(
    @CurrentUser() user: JwtPayload,
    @Body() body?: CreateBackupDto,
  ) {
    this.requirePlatformAdmin(user);
    return this.backupService.createBackup(
      body?.targetPath,
      body?.secondaryPath,
      body?.includeUploads !== undefined
        ? { includeUploads: body.includeUploads }
        : undefined,
      user,
    );
  }

  // ==========================================
  // الفحص والتنزيل والاستعادة والحذف
  // ==========================================

  /** فحص سلامة نسخة احتياطية عبر العامل */
  @Permissions('backup:manage')
  @Post(':filename/verify')
  async verifyBackup(
    @Param('filename') filename: string,
    @CurrentUser() user: JwtPayload,
    @Body() body?: VerifyBackupDto,
  ) {
    this.requirePlatformAdmin(user);
    this.assertValidFilename(filename);
    return this.backupService.verifyBackup(filename, body?.storagePath, user);
  }

  /** تنزيل أرشيف قاعدة البيانات بشكل آمن */
  @Permissions('backup:view')
  @Get(':filename/download')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cache-Control', 'no-store')
  async downloadBackup(
    @Param('filename') filename: string,
    @CurrentUser() user: JwtPayload,
    @Query('storagePath') storagePath?: string,
  ) {
    this.requirePlatformAdmin(user);
    this.assertValidFilename(filename);
    const { stream } = await this.backupService.getBackupDownloadStream(
      filename,
      storagePath,
      user,
    );
    return stream;
  }

  /** استعادة نسخة احتياطية */
  @Permissions('backup:manage')
  @Post(':filename/restore')
  async restoreBackup(
    @Param('filename') filename: string,
    @CurrentUser() user: JwtPayload,
    @Body() body?: RestoreBackupDto,
  ) {
    this.requirePlatformAdmin(user);
    this.assertValidFilename(filename);
    return this.backupService.restoreBackup(
      filename,
      {
        storagePath: body?.storagePath,
        preRestoreBackup: body?.preRestoreBackup,
        confirmText: body?.confirmText,
      },
      user,
    );
  }

  /** حذف نسخة احتياطية */
  @Permissions('backup:manage')
  @Delete(':filename')
  async deleteBackup(
    @Param('filename') filename: string,
    @CurrentUser() user: JwtPayload,
    @Body() body?: { storagePath?: string },
  ) {
    this.requirePlatformAdmin(user);
    this.assertValidFilename(filename);
    await this.backupService.deleteBackup(filename, body?.storagePath, user);
    return { message: 'تم حذف النسخة بنجاح' };
  }
}
