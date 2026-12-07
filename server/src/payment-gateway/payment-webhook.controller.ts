import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../auth/public.decorator';
import { SensitiveThrottle } from '../common/security/sensitive-throttle';
import { PaymentGatewayService } from './payment-gateway.service';

interface RawBodyRequest extends Request {
  rawBody?: string;
}

@Controller('webhooks/payments')
export class PaymentWebhookController {
  constructor(private readonly paymentGatewayService: PaymentGatewayService) {}

  @Public()
  @SensitiveThrottle(120)
  @Post(':provider/:hospitalId')
  @HttpCode(HttpStatus.OK)
  async receiveWebhookPost(
    @Param('provider') provider: string,
    @Param('hospitalId', ParseIntPipe) hospitalId: number,
    @Req() req: RawBodyRequest,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Query() query: Record<string, string | string[] | undefined>,
    @Body() body: Record<string, unknown>,
  ) {
    return this.paymentGatewayService.handleWebhook({
      providerParam: provider,
      hospitalId,
      rawBody: req.rawBody ?? JSON.stringify(body ?? {}),
      headers,
      query,
      body: body ?? {},
    });
  }

  @Public()
  @SensitiveThrottle(120)
  @Get(':provider/:hospitalId')
  async receiveWebhookGet(
    @Param('provider') provider: string,
    @Param('hospitalId', ParseIntPipe) hospitalId: number,
    @Req() req: RawBodyRequest,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Query() query: Record<string, string | string[] | undefined>,
  ) {
    return this.paymentGatewayService.handleWebhook({
      providerParam: provider,
      hospitalId,
      rawBody: req.rawBody ?? '',
      headers,
      query,
      body: {},
    });
  }
}
