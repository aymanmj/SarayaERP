import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuditInTransaction } from '../audit/audit.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { UpdateRolePermissionsDto } from './dto/update-role-permissions.dto';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  private assertRoleAdministrator(user: JwtPayload) {
    const isRoleAdmin = Boolean(
      user.isSuperAdmin || (user.roles ?? []).includes('ADMIN'),
    );
    if (!isRoleAdmin) {
      throw new ForbiddenException(
        'إدارة الأدوار والصلاحيات متاحة لمدير المؤسسة (ADMIN) أو مدير المنصة فقط.',
      );
    }
  }

  @Get()
  @Permissions('users:manage')
  async findAll(@Req() req: { user: JwtPayload }) {
    return this.usersService.findAll(req.user.hospitalId);
  }

  @Post()
  @Permissions('users:manage')
  async create(
    @Req() req: { user: JwtPayload },
    @Body() body: Parameters<UsersService['create']>[1],
  ) {
    return this.usersService.create(
      req.user.hospitalId,
      body,
      Boolean(req.user.isSuperAdmin),
    );
  }

  @Patch(':id')
  @Permissions('users:manage')
  async update(
    @Req() req: { user: JwtPayload },
    @Param('id', ParseIntPipe) id: number,
    @Body() body: Parameters<UsersService['update']>[2],
  ) {
    return this.usersService.update(
      req.user.hospitalId,
      id,
      body,
      Boolean(req.user.isSuperAdmin),
    );
  }

  @Get('doctors-list')
  @Permissions('users:view')
  async getDoctors(@CurrentUser() user: JwtPayload) {
    return this.usersService.findActiveDoctors(user.hospitalId);
  }

  @Get('staff-list')
  @Permissions('users:view')
  async getStaff(@CurrentUser() user: JwtPayload) {
    return this.usersService.findActiveStaff(user.hospitalId);
  }

  @Get('roles')
  @Permissions('users:view')
  async getRoles() {
    return this.usersService.findAllRoles();
  }

  // ✅ [NEW] Get roles with their assigned permissions
  @Get('roles-permissions')
  @Permissions('users:view')
  async getRolesWithPermissions() {
    return this.usersService.findAllRolesWithPermissions();
  }

  // ✅ [NEW] Get all available permissions
  @Get('permissions')
  @Permissions('users:view')
  async getPermissions() {
    return this.usersService.findAllPermissions();
  }

  // ✅ [NEW] Sync enterprise RBAC catalog idempotently
  @Post('roles/sync-catalog')
  @AuditInTransaction()
  @Permissions('users:manage')
  async syncCatalog(@CurrentUser() user: JwtPayload) {
    this.assertRoleAdministrator(user);
    return this.usersService.syncRbacCatalog();
  }

  // ✅ [NEW] Create custom role
  @Post('roles')
  @AuditInTransaction()
  @Permissions('users:manage')
  async createRole(
    @Body()
    body: { name: string; description?: string; permissionIds?: number[] },
    @CurrentUser() user: JwtPayload,
  ) {
    this.assertRoleAdministrator(user);
    return this.usersService.createRole(body, Boolean(user.isSuperAdmin));
  }

  // ✅ [NEW] Delete unused custom role
  @Delete('roles/:id')
  @AuditInTransaction()
  @Permissions('users:manage')
  async deleteRole(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtPayload,
  ) {
    this.assertRoleAdministrator(user);
    return this.usersService.deleteRole(id);
  }

  // ✅ [NEW] Update role permissions (hospital ADMIN can manage non-sovereign roles)
  @Patch('roles/:id/permissions')
  @AuditInTransaction()
  @Permissions('users:manage')
  async updateRolePermissions(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateRolePermissionsDto,
    @CurrentUser() user: JwtPayload,
  ) {
    this.assertRoleAdministrator(user);
    return this.usersService.updateRolePermissions(
      id,
      body.permissionIds,
      Boolean(user.isSuperAdmin),
    );
  }

  // ✅ [Diagnostic] Fix Doctor Permissions
  // Allow simplified access for debugging
  @Post('fix-permissions')
  @Permissions('users:manage')
  async fixPermissions(@CurrentUser() user: JwtPayload) {
    if (!user.isSuperAdmin)
      throw new ForbiddenException('Platform administrator required');
    if (process.env.ENABLE_DIAGNOSTIC_ENDPOINTS !== 'true') {
      throw new ForbiddenException('Diagnostic endpoints are disabled');
    }

    return this.usersService.fixDoctorPermissions();
  }

  // ✅ [Diagnostic] Fix Nurse Permissions
  @Post('fix-nurse-permissions')
  @Permissions('users:manage')
  async fixNursePermissions(@CurrentUser() user: JwtPayload) {
    if (!user.isSuperAdmin)
      throw new ForbiddenException('Platform administrator required');
    if (process.env.ENABLE_DIAGNOSTIC_ENDPOINTS !== 'true') {
      throw new ForbiddenException('Diagnostic endpoints are disabled');
    }

    return this.usersService.fixNursePermissions();
  }
}
