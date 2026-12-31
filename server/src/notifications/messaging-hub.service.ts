import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  MessageDeliveryStatus,
  MessagingChannel,
  NotificationDeliveryLog,
  Prisma,
} from '@prisma/client';
import axios from 'axios';
import * as dns from 'node:dns/promises';
import * as net from 'node:net';
import * as nodemailer from 'nodemailer';
import { EncryptionService } from '../common/encryption/encryption.service';
import { ConnectivityService } from '../common/services/connectivity.service';
import { OutboundQueueService } from '../integration/outbound-queue.service';
import { PrismaService } from '../prisma/prisma.service';

export interface UpsertMessagingChannelDto {
  isEnabled?: boolean;
  publicConfig?: Record<string, unknown>;
  credentials?: Record<string, string>;
  clearCredentials?: boolean;
}

export interface DispatchMessageInput {
  hospitalId: number;
  channel: MessagingChannel;
  recipient: string;
  subject?: string;
  body: string;
  eventType?: string;
  metadata?: Record<string, unknown>;
  queueIfOffline?: boolean;
  forceTest?: boolean;
}

export interface MaskedChannelConfig {
  channel: MessagingChannel;
  isEnabled: boolean;
  publicConfig: Record<string, unknown>;
  hasCredentials: boolean;
  credentialKeys: string[];
  envFallbackAvailable: boolean;
  updatedAt: string | null;
}

export interface DeliveryLogFilter {
  channel?: MessagingChannel;
  status?: MessageDeliveryStatus;
  limit?: number;
}

export interface DeliveryLogListResult {
  items: NotificationDeliveryLog[];
  summary: {
    total: number;
    sent: number;
    failed: number;
    queued: number;
    skipped: number;
    pending: number;
  };
}

export interface ClinicalEventDispatchInput {
  subject: string;
  body: string;
  eventType: string;
  metadata?: Record<string, unknown>;
  email?: string | null;
  phone?: string | null;
  telegramChatId?: string | null;
  allowDefaultOpsChat?: boolean;
}

const ORDERED_CHANNELS: readonly MessagingChannel[] = [
  MessagingChannel.SMTP,
  MessagingChannel.TELEGRAM,
  MessagingChannel.SMS_HTTP,
  MessagingChannel.WHATSAPP_CLOUD,
];

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'metadata.google.internal',
  '100.100.100.200',
]);

function extractErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const data: unknown = err.response?.data;
    if (data && typeof data === 'object') {
      const obj = data as Record<string, unknown>;
      const desc =
        typeof obj.description === 'string'
          ? obj.description
          : typeof obj.message === 'string'
            ? obj.message
            : obj.error &&
                typeof obj.error === 'object' &&
                typeof (obj.error as Record<string, unknown>).message ===
                  'string'
              ? String((obj.error as Record<string, unknown>).message)
              : null;
      if (desc) {
        return desc.slice(0, 500);
      }
    }
    const status = err.response?.status;
    return `${status ? `HTTP ${status}: ` : ''}${err.message}`.slice(0, 500);
  }
  if (err instanceof Error) {
    return err.message.slice(0, 500);
  }
  return String(err).slice(0, 500);
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function parseAllowedPrivateSmsHosts(): Set<string> {
  const raw = process.env.SMS_HTTP_ALLOWED_PRIVATE_HOSTS || '';
  return new Set(
    raw
      .split(',')
      .map((item) =>
        item
          .trim()
          .toLowerCase()
          .replace(/^\[|\]$/g, ''),
      )
      .filter(Boolean),
  );
}

function unwrapIpv4(rawIp: string): string | null {
  const lower = rawIp.trim().toLowerCase();
  if (net.isIPv4(lower)) return lower;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped && net.isIPv4(mapped[1])) return mapped[1];
  return null;
}

function isAlwaysBlockedIp(rawIp: string): boolean {
  const lower = rawIp.trim().toLowerCase();
  const ipv4 = unwrapIpv4(lower);
  if (ipv4) {
    const [a, b] = ipv4.split('.').map(Number);
    if (a === 127) return true; // Loopback
    if (a === 0) return true; // Unspecified
    if (a === 169 && b === 254) return true; // Link-local / Cloud metadata
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
    if (a === 172 && b >= 16 && b <= 31) return true; // Docker bridge default range
    if (a >= 224) return true; // Multicast / Reserved
    return false;
  }
  if (net.isIPv6(lower)) {
    if (lower === '::1' || lower === '::') return true;
    if (
      lower.startsWith('fe80:') ||
      lower.startsWith('fe9') ||
      lower.startsWith('fea') ||
      lower.startsWith('feb')
    ) {
      return true; // Link-local
    }
    if (lower.startsWith('ff')) return true; // Multicast
    return false;
  }
  return false;
}

function isPrivateLanIp(rawIp: string): boolean {
  const lower = rawIp.trim().toLowerCase();
  const ipv4 = unwrapIpv4(lower);
  if (ipv4) {
    const [a, b] = ipv4.split('.').map(Number);
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }
  if (net.isIPv6(lower)) {
    return lower.startsWith('fc') || lower.startsWith('fd');
  }
  return false;
}

function validateHttpEndpointUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new BadRequestException('رابط بوابة الرسائل (endpointUrl) غير صالح');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new BadRequestException(
      'يُسمح فقط ببروتوكول HTTP أو HTTPS لبوابة SMS',
    );
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new BadRequestException('رابط بوابة الرسائل (endpointUrl) غير صالح');
  }
  if (BLOCKED_METADATA_HOSTS.has(hostname)) {
    throw new BadRequestException(
      'عنوان الخادم غير مسموح به لأسباب أمنية (Metadata Host)',
    );
  }
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new BadRequestException(
      'عنوان الخادم الداخلي غير مسموح به لبوابة SMS لأسباب أمنية',
    );
  }

  const allowedPrivate = parseAllowedPrivateSmsHosts();
  if (net.isIP(hostname)) {
    if (isAlwaysBlockedIp(hostname)) {
      throw new BadRequestException(
        'عنوان IP غير مسموح به لبوابة SMS لأسباب أمنية (SSRF Protection)',
      );
    }
    if (isPrivateLanIp(hostname) && !allowedPrivate.has(hostname)) {
      throw new BadRequestException(
        'العناوين الخاصة (LAN) محظورة افتراضيًا لبوابة SMS؛ أضفها صراحةً في SMS_HTTP_ALLOWED_PRIVATE_HOSTS لبوابات GSM المحلية فقط.',
      );
    }
  } else if (!hostname.includes('.') && !allowedPrivate.has(hostname)) {
    throw new BadRequestException(
      'أسماء الخوادم الداخلية أحادية المقطع غير مسموح بها لبوابة SMS لأسباب أمنية',
    );
  }

  return parsed;
}

async function assertSafeResolvedSmsEndpoint(rawUrl: string): Promise<URL> {
  const parsed = validateHttpEndpointUrl(rawUrl);
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(hostname)) {
    return parsed;
  }

  const allowedPrivate = parseAllowedPrivateSmsHosts();
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch {
    throw new BadRequestException('تعذر حل اسم نطاق بوابة SMS');
  }
  if (!records.length) {
    throw new BadRequestException('تعذر حل اسم نطاق بوابة SMS');
  }

  for (const rec of records) {
    const addr = rec.address.trim().toLowerCase();
    if (isAlwaysBlockedIp(addr)) {
      throw new BadRequestException(
        'اسم نطاق بوابة SMS يشير إلى عنوان داخلي محظور (DNS Rebinding / SSRF Protection)',
      );
    }
    if (
      isPrivateLanIp(addr) &&
      !allowedPrivate.has(hostname) &&
      !allowedPrivate.has(addr)
    ) {
      throw new BadRequestException(
        'اسم نطاق بوابة SMS يشير إلى شبكة خاصة غير مصرّح بها',
      );
    }
  }
  return parsed;
}

@Injectable()
export class MessagingHubService {
  private readonly logger = new Logger(MessagingHubService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly moduleRef: ModuleRef,
  ) {}

  private getConnectivityService(): ConnectivityService | null {
    try {
      return this.moduleRef.get(ConnectivityService, { strict: false });
    } catch {
      return null;
    }
  }

  private getOutboundQueueService(): OutboundQueueService | null {
    try {
      return this.moduleRef.get(OutboundQueueService, { strict: false });
    } catch {
      return null;
    }
  }

  private decryptCredentials(
    encryptedCredentials: string | null | undefined,
  ): Record<string, string> {
    if (!encryptedCredentials) {
      return {};
    }
    try {
      const decrypted = this.encryption.decrypt(encryptedCredentials);
      if (!decrypted) {
        return {};
      }
      const parsed: unknown = JSON.parse(decrypted);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      const result: Record<string, string> = {};
      for (const [key, value] of Object.entries(
        parsed as Record<string, unknown>,
      )) {
        if (typeof value === 'string' && value.trim()) {
          result[key] = value.trim();
        }
      }
      return result;
    } catch (err) {
      this.logger.warn(
        `Failed to decrypt messaging channel credentials: ${extractErrorMessage(err)}`,
      );
      return {};
    }
  }

  private isEnvFallbackAvailable(channel: MessagingChannel): boolean {
    if (channel === MessagingChannel.SMTP) {
      return Boolean(
        process.env.SMTP_HOST?.trim() &&
          process.env.SMTP_USER?.trim() &&
          (process.env.SMTP_PASS?.trim() || process.env.SMTP_PASSWORD?.trim()),
      );
    }
    if (channel === MessagingChannel.TELEGRAM) {
      return Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
    }
    return false;
  }

  private toMaskedView(
    channel: MessagingChannel,
    record?: {
      isEnabled: boolean;
      publicConfig: Prisma.JsonValue;
      encryptedCredentials: string | null;
      updatedAt: Date;
    } | null,
  ): MaskedChannelConfig {
    const creds = this.decryptCredentials(record?.encryptedCredentials);
    const credentialKeys = Object.keys(creds);
    return {
      channel,
      isEnabled: Boolean(record?.isEnabled),
      publicConfig: asRecord(record?.publicConfig),
      hasCredentials: credentialKeys.length > 0,
      credentialKeys,
      envFallbackAvailable: this.isEnvFallbackAvailable(channel),
      updatedAt: record?.updatedAt ? record.updatedAt.toISOString() : null,
    };
  }

  private validateChannelPublicConfig(
    channel: MessagingChannel,
    publicConfig: Record<string, unknown>,
  ): void {
    if (channel === MessagingChannel.SMS_HTTP) {
      const endpointUrl = asString(publicConfig.endpointUrl);
      if (endpointUrl) {
        validateHttpEndpointUrl(endpointUrl);
      }
    }

    if (channel === MessagingChannel.SMTP) {
      const rawPort = publicConfig.port;
      if (rawPort !== undefined && rawPort !== null && rawPort !== '') {
        const port = Number(rawPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new BadRequestException(
            'منفذ SMTP يجب أن يكون رقمًا صحيحًا بين 1 و 65535',
          );
        }
      }
    }

    if (channel === MessagingChannel.WHATSAPP_CLOUD) {
      const apiVersion = asString(publicConfig.apiVersion);
      if (apiVersion && !/^v\d+\.\d+$/.test(apiVersion)) {
        throw new BadRequestException(
          'إصدار WhatsApp Graph API يجب أن يكون بصيغة مثل v20.0',
        );
      }
    }
  }

  async listChannelConfigs(hospitalId: number): Promise<MaskedChannelConfig[]> {
    const rows = await this.prisma.notificationChannelConfig.findMany({
      where: { hospitalId },
    });
    const byChannel = new Map(rows.map((r) => [r.channel, r]));
    return ORDERED_CHANNELS.map((ch) =>
      this.toMaskedView(ch, byChannel.get(ch) ?? null),
    );
  }

  async upsertChannelConfig(
    hospitalId: number,
    channel: MessagingChannel,
    dto: UpsertMessagingChannelDto,
    updatedById?: number,
  ): Promise<MaskedChannelConfig> {
    const existing = await this.prisma.notificationChannelConfig.findUnique({
      where: { hospitalId_channel: { hospitalId, channel } },
    });

    const mergedPublicConfig: Record<string, unknown> = {
      ...asRecord(existing?.publicConfig),
      ...(dto.publicConfig ? asRecord(dto.publicConfig) : {}),
    };

    this.validateChannelPublicConfig(channel, mergedPublicConfig);

    let nextEncryptedCredentials: string | null =
      existing?.encryptedCredentials ?? null;

    if (dto.clearCredentials === true) {
      nextEncryptedCredentials = null;
    } else if (dto.credentials && typeof dto.credentials === 'object') {
      const mergedCreds = this.decryptCredentials(
        existing?.encryptedCredentials,
      );
      for (const [key, rawValue] of Object.entries(dto.credentials)) {
        if (typeof rawValue === 'string' && rawValue.trim()) {
          mergedCreds[key] = rawValue.trim();
        }
      }
      nextEncryptedCredentials =
        Object.keys(mergedCreds).length > 0
          ? this.encryption.encrypt(JSON.stringify(mergedCreds))
          : null;
    }

    const nextEnabled =
      typeof dto.isEnabled === 'boolean'
        ? dto.isEnabled
        : Boolean(existing?.isEnabled);

    const saved = await this.prisma.notificationChannelConfig.upsert({
      where: { hospitalId_channel: { hospitalId, channel } },
      update: {
        isEnabled: nextEnabled,
        publicConfig: mergedPublicConfig as Prisma.InputJsonValue,
        encryptedCredentials: nextEncryptedCredentials,
        updatedById: updatedById ?? null,
      },
      create: {
        hospitalId,
        channel,
        isEnabled: nextEnabled,
        publicConfig: mergedPublicConfig as Prisma.InputJsonValue,
        encryptedCredentials: nextEncryptedCredentials,
        updatedById: updatedById ?? null,
      },
    });

    return this.toMaskedView(channel, saved);
  }

  private async sendViaSmtp(
    publicConfig: Record<string, unknown>,
    creds: Record<string, string>,
    recipient: string,
    subject: string | undefined,
    body: string,
  ): Promise<string> {
    const host =
      asString(publicConfig.host) || process.env.SMTP_HOST?.trim() || '';
    const port = Number(
      publicConfig.port ?? (process.env.SMTP_PORT?.trim() || 587),
    );
    const secure =
      typeof publicConfig.secure === 'boolean'
        ? publicConfig.secure
        : port === 465;
    const user =
      asString(publicConfig.user) || process.env.SMTP_USER?.trim() || '';
    const pass =
      creds.password ||
      process.env.SMTP_PASS?.trim() ||
      process.env.SMTP_PASSWORD?.trim() ||
      '';
    const from =
      asString(publicConfig.from) ||
      process.env.SMTP_FROM?.trim() ||
      'noreply@saraya-medical.local';

    if (!host || !user || !pass) {
      throw new Error('إعدادات SMTP غير مكتملة (host / user / password)');
    }

    const transporter = nodemailer.createTransport({
      host,
      port: Number.isFinite(port) && port > 0 ? port : 587,
      secure,
      auth: { user, pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 10000,
    });

    const info = await transporter.sendMail({
      from,
      to: recipient,
      subject: subject || 'إشعار — نظام السرايا الطبي',
      text: body,
    });

    return info.messageId || 'smtp-sent';
  }

  private async sendViaTelegram(
    _publicConfig: Record<string, unknown>,
    creds: Record<string, string>,
    recipient: string,
    subject: string | undefined,
    body: string,
  ): Promise<string> {
    const botToken =
      creds.botToken || process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
    if (!botToken) {
      throw new Error('رمز بوت Telegram (botToken) غير مضبوط');
    }

    const text = subject ? `${subject}\n\n${body}` : body;
    const response = await axios.post<{
      ok?: boolean;
      result?: { message_id?: number };
      description?: string;
    }>(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        chat_id: recipient,
        text,
      },
      { timeout: 10000 },
    );

    if (response.data?.ok === false) {
      throw new Error(response.data.description || 'رفض خادم Telegram الطلب');
    }

    const messageId = response.data?.result?.message_id;
    return messageId !== undefined
      ? String(messageId)
      : `tg-${response.status}`;
  }

  private async sendViaSmsHttp(
    publicConfig: Record<string, unknown>,
    creds: Record<string, string>,
    recipient: string,
    body: string,
  ): Promise<string> {
    const endpointUrl = asString(publicConfig.endpointUrl);
    if (!endpointUrl) {
      throw new Error('رابط بوابة SMS (endpointUrl) غير مضبوط');
    }
    await assertSafeResolvedSmsEndpoint(endpointUrl);

    const phoneField = asString(publicConfig.phoneField) || 'to';
    const messageField = asString(publicConfig.messageField) || 'message';
    const senderId = asString(publicConfig.senderId);
    const authHeaderName =
      asString(publicConfig.authHeaderName) || 'Authorization';
    const authScheme = asString(publicConfig.authScheme) || 'Bearer';

    const payload: Record<string, unknown> = {
      [phoneField]: recipient,
      [messageField]: body,
    };
    if (senderId) {
      payload.sender = senderId;
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (creds.apiKey) {
      headers[authHeaderName] =
        authHeaderName.toLowerCase() === 'authorization' && authScheme
          ? `${authScheme} ${creds.apiKey}`
          : creds.apiKey;
    }

    const response = await axios.post<Record<string, unknown>>(
      endpointUrl,
      payload,
      { headers, timeout: 10000, maxRedirects: 0 },
    );

    const data = response.data;
    const providerId =
      data && typeof data === 'object'
        ? (data.id ?? data.messageId ?? data.message_id)
        : undefined;
    if (typeof providerId === 'string' || typeof providerId === 'number') {
      return String(providerId);
    }
    return `http-${response.status}`;
  }

  private async sendViaWhatsappCloud(
    publicConfig: Record<string, unknown>,
    creds: Record<string, string>,
    recipient: string,
    body: string,
  ): Promise<string> {
    const phoneNumberId = asString(publicConfig.phoneNumberId);
    const apiVersion = asString(publicConfig.apiVersion) || 'v20.0';
    const accessToken = creds.accessToken || '';

    if (!phoneNumberId || !accessToken) {
      throw new Error(
        'إعدادات WhatsApp Cloud غير مكتملة (phoneNumberId / accessToken)',
      );
    }

    const url = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;
    const response = await axios.post<{
      messages?: Array<{ id?: string }>;
    }>(
      url,
      {
        messaging_product: 'whatsapp',
        to: recipient,
        type: 'text',
        text: { body },
      },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        timeout: 10000,
      },
    );

    return response.data?.messages?.[0]?.id || `wa-${response.status}`;
  }

  async dispatchMessage(
    input: DispatchMessageInput,
  ): Promise<NotificationDeliveryLog> {
    const recipient = input.recipient.trim();
    const body = input.body.trim();
    if (!recipient) {
      throw new BadRequestException('المستلم (recipient) مطلوب');
    }
    if (!body) {
      throw new BadRequestException('نص الرسالة (body) مطلوب');
    }

    const log = await this.prisma.notificationDeliveryLog.create({
      data: {
        hospitalId: input.hospitalId,
        channel: input.channel,
        recipient,
        subject: input.subject?.trim() || null,
        body,
        eventType: input.eventType?.trim() || null,
        status: MessageDeliveryStatus.PENDING,
        metadata: input.metadata
          ? (input.metadata as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      },
    });

    const connectivity = this.getConnectivityService();
    const outboundQueue = this.getOutboundQueueService();

    if (
      input.queueIfOffline !== false &&
      connectivity &&
      !connectivity.isOnline() &&
      outboundQueue
    ) {
      const queued = await this.prisma.notificationDeliveryLog.update({
        where: { id: log.id },
        data: { status: MessageDeliveryStatus.QUEUED },
      });
      await outboundQueue.enqueue({
        type: 'messaging-dispatch',
        hospitalId: input.hospitalId,
        payload: {
          hospitalId: input.hospitalId,
          deliveryLogId: log.id,
        },
        createdAt: new Date().toISOString(),
      });
      return queued;
    }

    return this.executeDeliveryLog(input.hospitalId, log.id, {
      forceTest: input.forceTest,
    });
  }

  async executeDeliveryLog(
    hospitalId: number,
    logId: number,
    options?: { forceTest?: boolean; rethrowOnError?: boolean },
  ): Promise<NotificationDeliveryLog> {
    const log = await this.prisma.notificationDeliveryLog.findFirst({
      where: { id: logId, hospitalId },
    });
    if (!log) {
      throw new NotFoundException('سجل الرسالة غير موجود لهذه المؤسسة');
    }

    const config = await this.prisma.notificationChannelConfig.findUnique({
      where: { hospitalId_channel: { hospitalId, channel: log.channel } },
    });

    if (!options?.forceTest && !config?.isEnabled) {
      return this.prisma.notificationDeliveryLog.update({
        where: { id: log.id },
        data: {
          status: MessageDeliveryStatus.SKIPPED,
          errorMessage: 'القناة غير مفعّلة للمستشفى',
        },
      });
    }

    const publicConfig = asRecord(config?.publicConfig);
    const creds = this.decryptCredentials(config?.encryptedCredentials);

    await this.prisma.notificationDeliveryLog.update({
      where: { id: log.id },
      data: { attempts: { increment: 1 } },
    });

    try {
      let providerMessageId: string;
      switch (log.channel) {
        case MessagingChannel.SMTP:
          providerMessageId = await this.sendViaSmtp(
            publicConfig,
            creds,
            log.recipient,
            log.subject ?? undefined,
            log.body,
          );
          break;
        case MessagingChannel.TELEGRAM:
          providerMessageId = await this.sendViaTelegram(
            publicConfig,
            creds,
            log.recipient,
            log.subject ?? undefined,
            log.body,
          );
          break;
        case MessagingChannel.SMS_HTTP:
          providerMessageId = await this.sendViaSmsHttp(
            publicConfig,
            creds,
            log.recipient,
            log.body,
          );
          break;
        case MessagingChannel.WHATSAPP_CLOUD:
          providerMessageId = await this.sendViaWhatsappCloud(
            publicConfig,
            creds,
            log.recipient,
            log.body,
          );
          break;
      }

      return this.prisma.notificationDeliveryLog.update({
        where: { id: log.id },
        data: {
          status: MessageDeliveryStatus.SENT,
          providerMessageId,
          errorMessage: null,
          sentAt: new Date(),
        },
      });
    } catch (err) {
      const errorMessage = extractErrorMessage(err);
      const updated = await this.prisma.notificationDeliveryLog.update({
        where: { id: log.id },
        data: {
          status: MessageDeliveryStatus.FAILED,
          errorMessage,
        },
      });
      if (options?.rethrowOnError) {
        throw err instanceof Error ? err : new Error(errorMessage);
      }
      return updated;
    }
  }

  async sendTestMessage(
    hospitalId: number,
    channel: MessagingChannel,
    recipient: string,
    customMessage?: string,
  ): Promise<NotificationDeliveryLog> {
    return this.dispatchMessage({
      hospitalId,
      channel,
      recipient,
      subject: 'رسالة اختبار — نظام السرايا الطبي',
      body:
        customMessage?.trim() ||
        'رسالة اختبارية للتأكد من جاهزية قناة الإشعارات في نظام السرايا الطبي (Saraya Medical System).',
      eventType: 'MANUAL_TEST',
      queueIfOffline: false,
      forceTest: true,
    });
  }

  async listDeliveryLogs(
    hospitalId: number,
    filter: DeliveryLogFilter,
  ): Promise<DeliveryLogListResult> {
    const rawLimit = Number(filter.limit ?? 50);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.trunc(rawLimit), 1), 200)
      : 50;

    const where: Prisma.NotificationDeliveryLogWhereInput = { hospitalId };
    if (filter.channel) {
      where.channel = filter.channel;
    }
    if (filter.status) {
      where.status = filter.status;
    }

    const [items, statusCounts] = await Promise.all([
      this.prisma.notificationDeliveryLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
      this.prisma.notificationDeliveryLog.groupBy({
        by: ['status'],
        where: { hospitalId },
        _count: { _all: true },
      }),
    ]);

    const summary = {
      total: 0,
      sent: 0,
      failed: 0,
      queued: 0,
      skipped: 0,
      pending: 0,
    };

    for (const row of statusCounts) {
      const count = row._count._all;
      summary.total += count;
      if (row.status === MessageDeliveryStatus.SENT) summary.sent = count;
      else if (row.status === MessageDeliveryStatus.FAILED)
        summary.failed = count;
      else if (row.status === MessageDeliveryStatus.QUEUED)
        summary.queued = count;
      else if (row.status === MessageDeliveryStatus.SKIPPED)
        summary.skipped = count;
      else if (row.status === MessageDeliveryStatus.PENDING)
        summary.pending = count;
    }

    return { items, summary };
  }

  async retryDelivery(
    hospitalId: number,
    logId: number,
  ): Promise<NotificationDeliveryLog> {
    return this.executeDeliveryLog(hospitalId, logId, { forceTest: true });
  }

  async dispatchClinicalEventToEnabledChannels(
    hospitalId: number,
    input: ClinicalEventDispatchInput,
  ): Promise<void> {
    const enabledConfigs = await this.prisma.notificationChannelConfig.findMany(
      {
        where: { hospitalId, isEnabled: true },
      },
    );
    if (enabledConfigs.length === 0) {
      return;
    }

    const dispatches: Array<Promise<NotificationDeliveryLog>> = [];
    for (const config of enabledConfigs) {
      const publicConfig = asRecord(config.publicConfig);
      let recipient = '';

      switch (config.channel) {
        case MessagingChannel.SMTP:
          recipient = input.email?.trim() || '';
          break;
        case MessagingChannel.SMS_HTTP:
        case MessagingChannel.WHATSAPP_CLOUD:
          recipient = input.phone?.trim() || '';
          break;
        case MessagingChannel.TELEGRAM:
          recipient =
            input.telegramChatId?.trim() ||
            (input.allowDefaultOpsChat
              ? asString(publicConfig.defaultChatId)
              : '');
          break;
      }

      if (!recipient) {
        continue;
      }

      dispatches.push(
        this.dispatchMessage({
          hospitalId,
          channel: config.channel,
          recipient,
          subject: input.subject,
          body: input.body,
          eventType: input.eventType,
          metadata: input.metadata,
          queueIfOffline: true,
        }),
      );
    }

    if (dispatches.length === 0) {
      return;
    }

    const results = await Promise.allSettled(dispatches);
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.warn(
          `Clinical event messaging dispatch failed for hospital ${hospitalId}: ${extractErrorMessage(result.reason)}`,
        );
      }
    }
  }
}
