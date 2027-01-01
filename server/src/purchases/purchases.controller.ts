import { RequireFeature } from '../licensing/license.decorator';
import { SystemFeature } from '../licensing/enums/system-features.enum';
import { CreateGoodsReceiptDto } from './dto/goods-receipt.dto';
// src/purchases/purchases.controller.ts

import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Permissions } from '../auth/permissions.decorator';
import { AuditInTransaction } from '../audit/audit.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { PurchasesService } from './purchases.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { JwtPayload } from '../auth/jwt-payload.type';
import {
  IsArray,
  IsDateString,
  IsEnum,
  Matches,
  IsNumber,
  IsOptional,
  IsString,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';
import { PaymentMethod } from '@prisma/client';
import { ProcurementService } from './procurement.service';

// Keep decimal strings intact, including amounts beyond safe JS fractional precision.
const decimalText = ({ value }: { value: unknown }) =>
  typeof value === 'number' ? String(value) : value;

class PurchaseInvoiceLineDto {
  @IsOptional()
  @IsString()
  description?: string;

  @Type(() => Number)
  @IsNumber()
  quantity!: number;

  @Transform(decimalText)
  @Matches(/^\d{1,15}(?:\.\d{1,4})?$/)
  unitPrice!: string | number;

  // (Posting Account: Expense OR Inventory)
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  expenseAccountId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  productId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  inventoryItemId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  drugItemId?: number;

  @IsOptional()
  @IsString()
  batchNumber?: string;

  @IsOptional()
  @IsDateString()
  expiryDate?: string;
}

class CreatePurchaseInvoiceDto {
  @Type(() => Number)
  @IsNumber()
  supplierId!: number;

  @IsOptional()
  @IsString()
  invoiceNumber?: string;

  @IsDateString()
  invoiceDate!: string;

  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @IsOptional()
  @IsString()
  currency?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(decimalText)
  @Matches(/^\d{1,15}(?:\.\d{1,3})?$/)
  discountAmount?: string | number;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(decimalText)
  @Matches(/^\d{1,15}(?:\.\d{1,3})?$/)
  vatAmount?: string | number;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  warehouseId?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PurchaseInvoiceLineDto)
  lines!: PurchaseInvoiceLineDto[];
}

class UpdatePurchaseInvoiceDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  supplierId?: number;

  @IsOptional()
  @IsString()
  invoiceNumber?: string;

  @IsDateString()
  invoiceDate!: string;

  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @IsOptional()
  @IsString()
  currency?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(decimalText)
  @Matches(/^\d{1,15}(?:\.\d{1,3})?$/)
  discountAmount?: string | number;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(decimalText)
  @Matches(/^\d{1,15}(?:\.\d{1,3})?$/)
  vatAmount?: string | number;

  @IsOptional()
  @IsString()
  notes?: string;

  /**
   * ✅ مهم جداً:
   * - نسمح بـ null فعلاً بدون ما تتحول إلى 0
   * - ونتحقق أنها رقم فقط لو كانت ليست null/undefined
   */
  @ValidateIf((o, v) => v !== undefined && v !== null)
  @Transform(({ value }) => (value === '' ? undefined : Number(value)))
  @IsNumber()
  warehouseId?: number | null;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PurchaseInvoiceLineDto)
  lines!: PurchaseInvoiceLineDto[];
}

class CancelPurchaseInvoiceDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

class RecordSupplierPaymentDto {
  @Type(() => Number)
  @IsNumber()
  supplierId!: number;

  @Type(() => Number)
  @IsNumber()
  amount!: number;

  @IsEnum(['CASH', 'CARD', 'TRANSFER', 'INSURANCE', 'OTHER'])
  method!: PaymentMethod;

  @IsOptional()
  @IsString()
  reference?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

type AuthenticatedRequest = {
  user: JwtPayload & { id?: number };
};

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Permissions('purchases:manage')
@RequireFeature(SystemFeature.INVENTORY_PROCUREMENT)
@Controller('purchases')
export class PurchasesController {
  constructor(
    private purchases: PurchasesService,
    private procurement: ProcurementService,
  ) {}

  @Get('invoices')
  async list(@Req() req: AuthenticatedRequest) {
    const hospitalId = req.user.hospitalId;
    return this.purchases.listPurchaseInvoices(hospitalId);
  }

  @Get('invoices/:id')
  async getOne(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const hospitalId = req.user.hospitalId;
    return this.purchases.getPurchaseInvoice(hospitalId, id);
  }

  @Post('invoices')
  @Permissions('purchases:invoice:create')
  async createInvoice(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreatePurchaseInvoiceDto,
  ) {
    const hospitalId = req.user.hospitalId;
    const userId = req.user.id ?? req.user.sub;

    return this.purchases.createPurchaseInvoice({
      hospitalId,
      supplierId: dto.supplierId,
      invoiceNumber: dto.invoiceNumber,
      invoiceDate: new Date(dto.invoiceDate),
      dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
      currency: dto.currency,
      discountAmount: dto.discountAmount,
      vatAmount: dto.vatAmount,
      notes: dto.notes,
      lines: dto.lines,
      userId,
      warehouseId: dto.warehouseId,
    });
  }

  @Post('invoices/:id/approve')
  @AuditInTransaction()
  @Permissions('purchases:invoice:approve')
  async approveInvoice(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const hospitalId = req.user.hospitalId;
    const userId = req.user.id ?? req.user.sub;

    return this.purchases.approvePurchaseInvoice({
      hospitalId,
      purchaseInvoiceId: id,
      userId,
    });
  }

  @Patch('invoices/:id')
  async updateInvoice(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePurchaseInvoiceDto,
  ) {
    const hospitalId = req.user.hospitalId;
    const userId = req.user.id ?? req.user.sub;

    return this.purchases.updatePurchaseInvoice({
      hospitalId,
      purchaseInvoiceId: id,
      userId,
      supplierId: dto.supplierId,
      invoiceNumber: dto.invoiceNumber,
      invoiceDate: new Date(dto.invoiceDate),
      dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
      currency: dto.currency,
      discountAmount: dto.discountAmount,
      vatAmount: dto.vatAmount,
      notes: dto.notes,
      warehouseId: dto.warehouseId,
      lines: dto.lines,
    });
  }

  @Post('invoices/:id/cancel')
  async cancelInvoice(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CancelPurchaseInvoiceDto,
  ) {
    const hospitalId = req.user.hospitalId;
    const userId = req.user.id ?? req.user.sub;

    return this.purchases.cancelPurchaseInvoice({
      hospitalId,
      purchaseInvoiceId: id,
      userId,
      reason: dto.reason,
    });
  }

  @Post('invoices/:id/payments')
  async recordPayment(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RecordSupplierPaymentDto,
  ) {
    const hospitalId = req.user.hospitalId;
    const userId = req.user.id ?? req.user.sub;

    return this.purchases.recordSupplierPayment({
      hospitalId,
      purchaseInvoiceId: id,
      supplierId: dto.supplierId,
      amount: dto.amount,
      method: dto.method,
      reference: dto.reference,
      notes: dto.notes,
      userId,
    });
  }

  @Post('pr')
  async createPR(
    @Req() req: AuthenticatedRequest,
    @Body()
    body: {
      items: Parameters<ProcurementService['createPR']>[0]['items'];
      notes?: string;
    },
  ) {
    return this.procurement.createPR({
      hospitalId: req.user.hospitalId,
      userId: req.user.sub,
      items: body.items,
      notes: body.notes,
    });
  }

  @Post('pr/:id/convert-to-po')
  async convertToPO(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { supplierId: number },
  ) {
    return this.procurement.createPOFromPR(
      req.user.hospitalId,
      req.user.sub,
      id,
      body.supplierId,
    );
  }

  @Post('grn')
  @Permissions('inventory:manage')
  @AuditInTransaction()
  async createGRN(
    @Req() req: AuthenticatedRequest,
    @Body() body: CreateGoodsReceiptDto,
  ) {
    return this.procurement.createGRN({
      hospitalId: req.user.hospitalId,
      userId: req.user.sub,
      requestId: body.requestId,
      poId: body.poId,
      warehouseId: body.warehouseId,
      items: body.items, // { productId, quantity, batchNumber, expiryDate }
      notes: body.notes,
    });
  }
}
