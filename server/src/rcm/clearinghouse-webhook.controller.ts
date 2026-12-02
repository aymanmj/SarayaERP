import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ClearinghouseHmacGuard } from './clearinghouse-hmac.guard';
import { NationalClearinghouseConnectorService } from './national-clearinghouse-connector.service';

/**
 * مستقبل الإشعارات الآلية الموقّعة بـ HMAC-SHA256 من المنصة الوطنية للتأمين الصحي والمقاصة (NCHIC).
 * يستقبل طلبات PING_HEALTHCHECK وCLAIM_BATCH_ADJUDICATED وPREAUTH_DECISION عبر الخوادم بدون JWT موظف،
 * وتُستنتج هوية المنشأة حصريًا من سجل ClaimBatch المطابق داخل قاعدة البيانات.
 */
@ApiTags('RCM Clearinghouse Webhooks')
@Controller('webhooks/clearinghouse')
@UseGuards(ClearinghouseHmacGuard)
export class ClearinghouseWebhookController {
  constructor(
    private readonly connector: NationalClearinghouseConnectorService,
  ) {}

  @Post('inbound')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Receive HMAC-SHA256 signed machine webhooks from the standalone National Clearinghouse (Ping / ClaimResponse / PreAuth)',
  })
  @ApiResponse({ status: 200, description: 'Webhook verified and processed' })
  handleInboundWebhook(
    @Headers('x-saraya-event-type') eventType: string | undefined,
    @Headers('x-saraya-delivery-id') deliveryId: string,
    @Headers('x-saraya-timestamp') timestamp: string,
    @Headers('x-saraya-signature') signature: string,
    @Headers('x-saraya-payload-sha256') payloadSha256: string | undefined,
    @Body() payload: Record<string, unknown>,
  ) {
    return this.connector.ingestMachineWebhookEvent(
      eventType,
      {
        deliveryId,
        timestamp,
        signature,
        payloadSha256,
      },
      payload,
    );
  }
}
