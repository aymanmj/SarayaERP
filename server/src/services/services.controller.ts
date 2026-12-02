import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
  Req,
} from '@nestjs/common';
import { ServicesService } from './services.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { ServiceType } from '@prisma/client';

interface AuthenticatedRequest {
  user: JwtPayload;
}

interface CreateCategoryBody {
  name: string;
  description?: string;
}

interface CreateServiceBody {
  code: string;
  name: string;
  type: ServiceType;
  defaultPrice: string | number;
  categoryId?: string | number | null;
}

interface UpdateServiceBody {
  name?: string;
  defaultPrice?: string | number;
  categoryId?: string | number | null;
  isActive?: boolean;
}

interface AddMaterialBody {
  productId: string | number;
  quantity: string | number;
  isMandatory?: boolean;
}

interface UpdateMaterialBody {
  quantity?: string | number;
  isMandatory?: boolean;
}

interface AddBundleItemBody {
  childServiceId: string | number;
  quantity?: string | number;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('services')
export class ServicesController {
  constructor(private readonly servicesService: ServicesService) {}

  private readPriceInput(value: unknown): string | number {
    if (typeof value === 'number' || typeof value === 'string') {
      return value;
    }
    return '';
  }

  @Permissions('services:view', 'services:manage')
  @Get()
  async list(
    @Req() req: AuthenticatedRequest,
    @Query('type') type?: ServiceType,
  ) {
    return this.servicesService.findAll(req.user.hospitalId, type);
  }

  @Permissions('services:view', 'services:manage')
  @Get('categories')
  async listCategories(@Req() req: AuthenticatedRequest) {
    return this.servicesService.findAllCategories(req.user.hospitalId);
  }

  @Post('categories')
  @Permissions('services:manage')
  async createCategory(
    @Req() req: AuthenticatedRequest,
    @Body() body: CreateCategoryBody,
  ) {
    return this.servicesService.createCategory(req.user.hospitalId, {
      name: body.name,
      description: body.description,
    });
  }

  @Permissions('services:view', 'services:manage')
  @Get(':id')
  async findOne(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.servicesService.findOne(req.user.hospitalId, id);
  }

  @Post()
  @Permissions('services:manage')
  async create(
    @Req() req: AuthenticatedRequest,
    @Body() body: CreateServiceBody,
  ) {
    return this.servicesService.create(req.user.hospitalId, {
      code: body.code,
      name: body.name,
      type: body.type,
      defaultPrice: this.readPriceInput(body.defaultPrice),
      categoryId: body.categoryId ? Number(body.categoryId) : undefined,
    });
  }

  @Patch(':id')
  @Permissions('services:manage')
  async update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateServiceBody,
  ) {
    return this.servicesService.update(req.user.hospitalId, id, {
      name: body.name,
      defaultPrice:
        body.defaultPrice !== undefined
          ? this.readPriceInput(body.defaultPrice)
          : undefined,
      categoryId:
        body.categoryId !== undefined
          ? body.categoryId
            ? Number(body.categoryId)
            : null
          : undefined,
      isActive: body.isActive,
    });
  }

  // =====================================================================
  // Material Mappings (Service-to-Item)
  // =====================================================================

  @Permissions('services:view', 'services:manage')
  @Get(':id/materials')
  async getMaterials(@Param('id', ParseIntPipe) id: number) {
    return this.servicesService.getMaterialMappings(id);
  }

  @Post(':id/materials')
  @Permissions('services:manage')
  async addMaterial(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: AddMaterialBody,
  ) {
    return this.servicesService.addMaterialMapping(id, {
      productId: Number(body.productId),
      quantity: Number(body.quantity),
      isMandatory: body.isMandatory,
    });
  }

  @Patch('materials/:mappingId')
  @Permissions('services:manage')
  async updateMaterial(
    @Param('mappingId', ParseIntPipe) mappingId: number,
    @Body() body: UpdateMaterialBody,
  ) {
    return this.servicesService.updateMaterialMapping(mappingId, {
      quantity: body.quantity !== undefined ? Number(body.quantity) : undefined,
      isMandatory: body.isMandatory,
    });
  }

  @Delete('materials/:mappingId')
  @Permissions('services:manage')
  async removeMaterial(@Param('mappingId', ParseIntPipe) mappingId: number) {
    return this.servicesService.removeMaterialMapping(mappingId);
  }

  // =====================================================================
  // Bundle Items (Charge Explosion)
  // =====================================================================

  @Permissions('services:view', 'services:manage')
  @Get(':id/bundle')
  async getBundleItems(@Param('id', ParseIntPipe) id: number) {
    return this.servicesService.getBundleItems(id);
  }

  @Post(':id/bundle')
  @Permissions('services:manage')
  async addBundleItem(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: AddBundleItemBody,
  ) {
    return this.servicesService.addBundleItem(id, {
      childServiceId: Number(body.childServiceId),
      quantity: body.quantity ? Number(body.quantity) : undefined,
    });
  }

  @Delete('bundle/:bundleItemId')
  @Permissions('services:manage')
  async removeBundleItem(
    @Param('bundleItemId', ParseIntPipe) bundleItemId: number,
  ) {
    return this.servicesService.removeBundleItem(bundleItemId);
  }
}
