import { apiClient } from "./apiClient";

export type MessagingChannel =
  | "SMTP"
  | "TELEGRAM"
  | "SMS_HTTP"
  | "WHATSAPP_CLOUD";

export type MessageDeliveryStatus =
  | "PENDING"
  | "QUEUED"
  | "SENT"
  | "FAILED"
  | "SKIPPED";

export interface MessagingChannelConfigItem {
  channel: MessagingChannel;
  isEnabled: boolean;
  publicConfig: Record<string, unknown>;
  hasCredentials: boolean;
  credentialKeys: string[];
  envFallbackAvailable: boolean;
  updatedAt: string | null;
}

export interface UpsertMessagingChannelPayload {
  isEnabled?: boolean;
  publicConfig?: Record<string, unknown>;
  credentials?: Record<string, string>;
  clearCredentials?: boolean;
}

export interface MessagingDeliveryLogItem {
  id: number;
  hospitalId: number;
  channel: MessagingChannel;
  recipient: string;
  subject: string | null;
  body: string;
  eventType: string | null;
  status: MessageDeliveryStatus;
  providerMessageId: string | null;
  errorMessage: string | null;
  attempts: number;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MessagingLogsSummary {
  total: number;
  sent: number;
  failed: number;
  queued: number;
  skipped: number;
  pending: number;
}

export interface MessagingLogsResponse {
  items: MessagingDeliveryLogItem[];
  summary: MessagingLogsSummary;
}

export async function getMessagingChannels(): Promise<
  MessagingChannelConfigItem[]
> {
  const res = await apiClient.get<MessagingChannelConfigItem[]>(
    "/notifications/messaging/channels",
  );
  return res.data;
}

export async function updateMessagingChannel(
  channel: MessagingChannel,
  payload: UpsertMessagingChannelPayload,
): Promise<MessagingChannelConfigItem> {
  const res = await apiClient.put<MessagingChannelConfigItem>(
    `/notifications/messaging/channels/${channel}`,
    payload,
  );
  return res.data;
}

export async function sendMessagingTest(
  channel: MessagingChannel,
  recipient: string,
  message?: string,
): Promise<MessagingDeliveryLogItem> {
  const res = await apiClient.post<MessagingDeliveryLogItem>(
    `/notifications/messaging/channels/${channel}/test`,
    { recipient, message },
  );
  return res.data;
}

export async function getMessagingLogs(params?: {
  channel?: MessagingChannel | "";
  status?: MessageDeliveryStatus | "";
  limit?: number;
}): Promise<MessagingLogsResponse> {
  const query: Record<string, string | number> = {};
  if (params?.channel) query.channel = params.channel;
  if (params?.status) query.status = params.status;
  if (params?.limit) query.limit = params.limit;
  const res = await apiClient.get<MessagingLogsResponse>(
    "/notifications/messaging/logs",
    { params: query },
  );
  return res.data;
}

export async function retryMessagingLog(
  logId: number,
): Promise<MessagingDeliveryLogItem> {
  const res = await apiClient.post<MessagingDeliveryLogItem>(
    `/notifications/messaging/logs/${logId}/retry`,
  );
  return res.data;
}
