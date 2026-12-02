/**
 * Patient Portal — Telegram Webhook Controller
 *
 * Handles incoming Telegram Bot updates via webhook.
 * Supports two account-linking flows:
 *
 * 1. **Deep Linking (Primary)**: Patient clicks a personalized link from the
 *    login page → `/start <UUID>` → account is linked and OTP sent instantly.
 *
 * 2. **Contact Sharing (Legacy)**: Patient manually shares their phone number
 *    via the Telegram keyboard button → account is linked by phone match.
 *
 * Webhook URL: POST /api/patient-portal/v1/telegram/webhook
 *
 * Webhook Registration:
 * - Automatic on startup when TELEGRAM_WEBHOOK_URL is set
 * - Manual via POST /api/patient-portal/v1/telegram/register-webhook
 * - Status check via GET /api/patient-portal/v1/telegram/status
 */

import {
  Controller,
  Post,
  Get,
  Body,
  Logger,
  HttpCode,
  HttpStatus,
  OnModuleInit,
  UseGuards,
  Headers,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { EncryptionService } from '../../common/encryption/encryption.service';
import { VaultService } from '../../common/vault/vault.service';
import { PatientOtpService } from '../auth/patient-otp.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { PermissionsGuard } from '../../auth/permissions.guard';
import { Permissions } from '../../auth/permissions.decorator';
import axios from 'axios';

interface TelegramSetWebhookResponse {
  ok?: boolean;
}

interface TelegramGetMeResponse {
  result?: {
    id?: number;
    username?: string;
    first_name?: string;
    is_bot?: boolean;
  };
}

interface TelegramWebhookInfoResponse {
  result?: {
    url?: string;
    has_custom_certificate?: boolean;
    pending_update_count?: number;
    last_error_date?: number;
    last_error_message?: string;
    max_connections?: number;
  };
}

interface TelegramReplyMarkup {
  keyboard: Array<Array<{ text: string; request_contact?: boolean }>>;
  resize_keyboard?: boolean;
  one_time_keyboard?: boolean;
}

interface TelegramStatusResult {
  botTokenConfigured: boolean;
  webhookUrlConfigured: boolean;
  webhookUrl: string | null;
  botUrl: string | null;
  timestamp: string;
  bot?: {
    id?: number;
    username?: string;
    firstName?: string;
    isBot?: boolean;
  };
  webhook?: {
    url: string;
    hasCustomCertificate?: boolean;
    pendingUpdateCount?: number;
    lastErrorDate: string | null;
    lastErrorMessage: string | null;
    maxConnections?: number;
  };
  error?: string;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

@Controller('patient-portal/v1/telegram')
export class PortalTelegramController implements OnModuleInit {
  private readonly logger = new Logger(PortalTelegramController.name);
  private botToken: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryptionService: EncryptionService,
    private readonly vaultService: VaultService,
    private readonly otpService: PatientOtpService,
  ) {}

  async onModuleInit() {
    // ── Load Bot Token ──────────────────────────────────────
    try {
      const token =
        (await this.vaultService.getOptionalSecret('TELEGRAM_BOT_TOKEN')) ||
        process.env.TELEGRAM_BOT_TOKEN ||
        null;

      if (token) {
        this.botToken = token;
        this.logger.log(
          `✅ Telegram Bot Token loaded (${token.substring(0, 6)}...)`,
        );
      } else {
        this.logger.warn(
          '⚠️ TELEGRAM_BOT_TOKEN not configured — webhook responses disabled',
        );
        return; // No point registering webhook without a token
      }
    } catch (err: unknown) {
      const fallback = process.env.TELEGRAM_BOT_TOKEN;
      if (fallback) {
        this.botToken = fallback;
        this.logger.warn(
          `⚠️ Vault unreachable, using TELEGRAM_BOT_TOKEN from env (${fallback.substring(0, 6)}...)`,
        );
      } else {
        this.logger.warn(
          `⚠️ Failed to load Telegram Bot Token: ${getErrorMessage(err)}`,
        );
        return;
      }
    }

    // ── Auto-register Webhook ───────────────────────────────
    const webhookBaseUrl = process.env.TELEGRAM_WEBHOOK_URL;
    if (webhookBaseUrl) {
      // Give the server a moment to finish booting
      setTimeout(() => {
        void this.registerWebhookInternal(webhookBaseUrl);
      }, 3000);
    } else {
      this.logger.warn(
        '⚠️ TELEGRAM_WEBHOOK_URL not set — skipping auto webhook registration. ' +
          'Set it to your public URL (e.g. https://your-domain.com/api) to enable.',
      );
    }
  }

  // ===========================================
  //  Webhook Registration
  // ===========================================

  /**
   * Internal helper to register the webhook with Telegram.
   */
  private async registerWebhookInternal(
    baseUrl: string,
  ): Promise<{ success: boolean; message: string }> {
    if (!this.botToken) {
      const msg = 'Cannot register webhook — BOT_TOKEN not configured';
      this.logger.warn(msg);
      return { success: false, message: msg };
    }

    // Build the full webhook URL
    const cleanBase = baseUrl.replace(/\/+$/, ''); // Remove trailing slash
    const webhookUrl = `${cleanBase}/patient-portal/v1/telegram/webhook`;

    try {
      this.logger.log(`📡 Registering Telegram webhook → ${webhookUrl}`);

      const response = await axios.post<TelegramSetWebhookResponse>(
        `https://api.telegram.org/bot${this.botToken}/setWebhook`,
        {
          url: webhookUrl,
          secret_token: this.webhookSecret(),
          allowed_updates: ['message'], // Only message updates (not edits, etc.)
          drop_pending_updates: false,
        },
        { timeout: 10000 },
      );

      if (response.data?.ok) {
        this.logger.log(
          `✅ Telegram webhook registered successfully at: ${webhookUrl}`,
        );
        return { success: true, message: `Webhook registered: ${webhookUrl}` };
      } else {
        const errMsg = `Telegram API returned: ${JSON.stringify(response.data)}`;
        this.logger.error(`❌ Webhook registration failed — ${errMsg}`);
        return { success: false, message: errMsg };
      }
    } catch (error: unknown) {
      const errMsg = `Webhook registration error: ${getErrorMessage(error)}`;
      this.logger.error(`❌ ${errMsg}`);
      return { success: false, message: errMsg };
    }
  }

  /**
   * Manual webhook registration endpoint.
   * POST /api/patient-portal/v1/telegram/register-webhook
   *
   * Can be called manually to re-register the webhook if needed.
   * Uses TELEGRAM_WEBHOOK_URL from environment.
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('integration:manage')
  @Post('register-webhook')
  @HttpCode(HttpStatus.OK)
  async registerWebhook() {
    const baseUrl = process.env.TELEGRAM_WEBHOOK_URL;
    if (!baseUrl) {
      return {
        success: false,
        message:
          'TELEGRAM_WEBHOOK_URL is not configured. Set it in your environment variables.',
      };
    }
    return this.registerWebhookInternal(baseUrl);
  }

  /**
   * Diagnostic endpoint to check bot status and webhook configuration.
   * GET /api/patient-portal/v1/telegram/status
   */
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('integration:manage')
  @Get('status')
  async getStatus(): Promise<TelegramStatusResult> {
    const result: TelegramStatusResult = {
      botTokenConfigured: !!this.botToken,
      webhookUrlConfigured: !!process.env.TELEGRAM_WEBHOOK_URL,
      webhookUrl: process.env.TELEGRAM_WEBHOOK_URL || null,
      botUrl: process.env.TELEGRAM_BOT_URL || null,
      timestamp: new Date().toISOString(),
    };

    // Check bot info from Telegram API
    if (this.botToken) {
      try {
        const [meResponse, webhookResponse] = await Promise.all([
          axios.get<TelegramGetMeResponse>(
            `https://api.telegram.org/bot${this.botToken}/getMe`,
            {
              timeout: 5000,
            },
          ),
          axios.get<TelegramWebhookInfoResponse>(
            `https://api.telegram.org/bot${this.botToken}/getWebhookInfo`,
            { timeout: 5000 },
          ),
        ]);

        result.bot = {
          id: meResponse.data?.result?.id,
          username: meResponse.data?.result?.username,
          firstName: meResponse.data?.result?.first_name,
          isBot: meResponse.data?.result?.is_bot,
        };

        const webhookInfo = webhookResponse.data?.result;
        result.webhook = {
          url: webhookInfo?.url || '(not set)',
          hasCustomCertificate: webhookInfo?.has_custom_certificate,
          pendingUpdateCount: webhookInfo?.pending_update_count,
          lastErrorDate: webhookInfo?.last_error_date
            ? new Date(webhookInfo.last_error_date * 1000).toISOString()
            : null,
          lastErrorMessage: webhookInfo?.last_error_message || null,
          maxConnections: webhookInfo?.max_connections,
        };
      } catch (error: unknown) {
        result.error = `Failed to query Telegram API: ${getErrorMessage(error)}`;
      }
    }

    return result;
  }

  // ===========================================
  //  Webhook Handler
  // ===========================================

  /**
   * Webhook endpoint to receive updates from Telegram Bot.
   * Always returns 200 OK to prevent Telegram from retrying.
   */
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  async handleWebhook(
    @Body()
    update: {
      message?: {
        chat?: { id?: number | string };
        contact?: unknown;
        text?: string;
      };
    },
    @Headers('x-telegram-bot-api-secret-token') suppliedSecret?: string,
  ) {
    const expected = Buffer.from(this.webhookSecret());
    const supplied = Buffer.from(suppliedSecret || '');
    if (
      expected.length !== supplied.length ||
      !timingSafeEqual(expected, supplied)
    ) {
      throw new UnauthorizedException('Invalid Telegram webhook credentials');
    }
    this.logger.debug(`Received Telegram Webhook Update`);

    try {
      const message = update.message;
      const chatId = message?.chat?.id;
      if (
        !message ||
        (typeof chatId !== 'string' && typeof chatId !== 'number')
      )
        return { ok: true };
      if (message.contact) {
        await this.sendTelegramMessage(
          String(chatId),
          'يرجى ربط حسابك باستخدام رابط التحقق الشخصي بعد تسجيل الدخول إلى بوابة المريض.',
        );
      } else if (
        typeof message.text === 'string' &&
        message.text.startsWith('/start')
      ) {
        await this.handleStartCommand({
          chat: { id: chatId },
          text: message.text,
        });
      }
    } catch (error: unknown) {
      this.logger.error(
        `Error processing Telegram webhook: ${getErrorMessage(error)}`,
      );
    }

    // Always return 200 OK to Telegram so they stop retrying
    return { ok: true };
  }

  // ===========================================
  //  Deep Linking: /start <UUID>
  // ===========================================
  private async handleStartCommand(message: {
    chat: { id: string | number };
    text: string;
  }) {
    const chatId = message.chat.id.toString();
    const text = message.text.trim();
    const parts = text.split(' ');

    // Deep linking flow: /start <UUID>
    if (parts.length === 2 && /^auth_[0-9a-f-]{36}$/.test(parts[1])) {
      const linkToken = parts[1];
      this.logger.log(`Received authenticated account-link request`);

      const patient = await this.prisma.patient.findFirst({
        where: {
          telegramLinkToken: linkToken,
          telegramLinkExpiresAt: { gt: new Date() },
          isActive: true,
          isDeleted: false,
        },
      });

      if (patient) {
        // Valid token found! Link the account.
        await this.prisma.patient.update({
          where: {
            id: patient.id,
            telegramLinkToken: linkToken,
            telegramLinkExpiresAt: { gt: new Date() },
          },
          data: {
            telegramChatId: chatId,
            telegramLinkToken: null,
            telegramLinkExpiresAt: null,
          },
        });

        this.logger.log(
          `✅ Deep-linked Patient ${patient.mrn} to Chat ID ${chatId}`,
        );

        // Send activation confirmation
        await this.sendTelegramMessage(
          chatId,
          'تم تفعيل حسابك بنجاح! يتم الآن إرسال رمز الدخول... ✅',
        );

        // Generate and send OTP immediately
        const otpSent = await this.otpService.generateAndSendOtpForPatient(
          patient.id,
          chatId,
        );
        if (!otpSent) {
          this.logger.error(
            `Failed to send OTP after deep-linking Patient ${patient.mrn}`,
          );
        }
        return;
      }

      // Invalid or expired token
      this.logger.warn('Invalid or expired account-link token');
      await this.sendTelegramMessage(
        chatId,
        'رابط التفعيل غير صالح أو منتهي الصلاحية. يرجى المحاولة مرة أخرى من بوابة المريض.',
      );
      return;
    }

    // Normal /start flow (no UUID — fallback to contact sharing prompt)
    this.logger.log(`Received normal /start command from Chat ID: ${chatId}`);
    await this.sendTelegramMessage(
      chatId,
      'مرحباً بك في بوابة المرضى التابعة لـ Saraya ERP.\nيرجى مشاركة رقم هاتفك لربط حسابك وتلقي الإشعارات ورموز التحقق.',
      {
        keyboard: [[{ text: 'مشاركة رقم الهاتف 📱', request_contact: true }]],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    );
  }

  // ===========================================
  //  Contact Sharing (Legacy Flow)
  // ===========================================
  private webhookSecret(): string {
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
    if (!secret || !/^[A-Za-z0-9_-]{32,256}$/.test(secret)) {
      throw new UnauthorizedException(
        'Telegram webhook secret is not configured',
      );
    }
    return secret;
  }

  // ===========================================
  //  Telegram API Helper
  // ===========================================
  private async sendTelegramMessage(
    chatId: string,
    text: string,
    replyMarkup?: TelegramReplyMarkup,
  ): Promise<void> {
    if (!this.botToken) {
      this.logger.warn(
        'Cannot send Telegram message — BOT_TOKEN not configured',
      );
      return;
    }

    try {
      const payload: {
        chat_id: string;
        text: string;
        reply_markup?: TelegramReplyMarkup;
      } = { chat_id: chatId, text };
      if (replyMarkup) {
        payload.reply_markup = replyMarkup;
      }
      await axios.post(
        `https://api.telegram.org/bot${this.botToken}/sendMessage`,
        payload,
        { timeout: 5000 },
      );
    } catch (e: unknown) {
      this.logger.error(
        `Failed to send Telegram message to ${chatId}: ${getErrorMessage(e)}`,
      );
    }
  }
}
