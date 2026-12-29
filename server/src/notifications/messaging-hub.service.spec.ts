import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { MessageDeliveryStatus, MessagingChannel } from '@prisma/client';
import axios from 'axios';
import * as dns from 'node:dns/promises';
import { EncryptionService } from '../common/encryption/encryption.service';
import { ConnectivityService } from '../common/services/connectivity.service';
import { OutboundQueueService } from '../integration/outbound-queue.service';
import { PrismaService } from '../prisma/prisma.service';
import { MessagingHubService } from './messaging-hub.service';

jest.mock('axios');
jest.mock('node:dns/promises', () => ({
  lookup: jest.fn(),
}));
const mockedAxios = axios as jest.Mocked<typeof axios>;
const mockedDnsLookup = dns.lookup as jest.MockedFunction<typeof dns.lookup>;

interface MockChannelRecord {
  id: number;
  hospitalId: number;
  channel: MessagingChannel;
  isEnabled: boolean;
  publicConfig: Record<string, unknown> | null;
  encryptedCredentials: string | null;
  updatedById: number | null;
  updatedAt: Date;
}

interface MockLogRecord {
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
  metadata: Record<string, unknown> | null;
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

describe('MessagingHubService', () => {
  let service: MessagingHubService;
  let channelStore: Map<string, MockChannelRecord>;
  let logStore: Map<number, MockLogRecord>;
  let nextLogId: number;
  let mockConnectivity: { isOnline: jest.Mock };
  let mockOutboundQueue: { enqueue: jest.Mock };
  let mockEncryption: { encrypt: jest.Mock; decrypt: jest.Mock };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockedDnsLookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as never);
    delete process.env.SMS_HTTP_ALLOWED_PRIVATE_HOSTS;
    channelStore = new Map();
    logStore = new Map();
    nextLogId = 1;

    mockConnectivity = {
      isOnline: jest.fn().mockReturnValue(true),
    };
    mockOutboundQueue = {
      enqueue: jest.fn().mockResolvedValue('job-1'),
    };
    mockEncryption = {
      encrypt: jest.fn((v: string) => `enc:${v}`),
      decrypt: jest.fn((v: string) => (v.startsWith('enc:') ? v.slice(4) : v)),
    };

    const mockPrisma = {
      notificationChannelConfig: {
        findMany: jest.fn(
          ({ where }: { where: { hospitalId: number; isEnabled?: boolean } }) =>
            Promise.resolve(
              Array.from(channelStore.values()).filter(
                (r) =>
                  r.hospitalId === where.hospitalId &&
                  (where.isEnabled === undefined ||
                    r.isEnabled === where.isEnabled),
              ),
            ),
        ),
        findUnique: jest.fn(
          ({
            where,
          }: {
            where: {
              hospitalId_channel: {
                hospitalId: number;
                channel: MessagingChannel;
              };
            };
          }) => {
            const key = `${where.hospitalId_channel.hospitalId}:${where.hospitalId_channel.channel}`;
            return Promise.resolve(channelStore.get(key) ?? null);
          },
        ),
        upsert: jest.fn(
          ({
            where,
            update,
            create,
          }: {
            where: {
              hospitalId_channel: {
                hospitalId: number;
                channel: MessagingChannel;
              };
            };
            update: {
              isEnabled: boolean;
              publicConfig: Record<string, unknown>;
              encryptedCredentials: string | null;
              updatedById: number | null;
            };
            create: {
              hospitalId: number;
              channel: MessagingChannel;
              isEnabled: boolean;
              publicConfig: Record<string, unknown>;
              encryptedCredentials: string | null;
              updatedById: number | null;
            };
          }) => {
            const key = `${where.hospitalId_channel.hospitalId}:${where.hospitalId_channel.channel}`;
            const existing = channelStore.get(key);
            const record: MockChannelRecord = existing
              ? {
                  ...existing,
                  ...update,
                  updatedAt: new Date(),
                }
              : {
                  id: channelStore.size + 1,
                  ...create,
                  updatedAt: new Date(),
                };
            channelStore.set(key, record);
            return Promise.resolve(record);
          },
        ),
      },
      notificationDeliveryLog: {
        create: jest.fn(
          ({
            data,
          }: {
            data: {
              hospitalId: number;
              channel: MessagingChannel;
              recipient: string;
              subject: string | null;
              body: string;
              eventType: string | null;
              status: MessageDeliveryStatus;
            };
          }) => {
            const id = nextLogId++;
            const now = new Date();
            const row: MockLogRecord = {
              id,
              hospitalId: data.hospitalId,
              channel: data.channel,
              recipient: data.recipient,
              subject: data.subject,
              body: data.body,
              eventType: data.eventType,
              status: data.status,
              providerMessageId: null,
              errorMessage: null,
              attempts: 0,
              metadata: null,
              sentAt: null,
              createdAt: now,
              updatedAt: now,
            };
            logStore.set(id, row);
            return Promise.resolve(row);
          },
        ),
        findFirst: jest.fn(
          ({ where }: { where: { id: number; hospitalId: number } }) => {
            const row = logStore.get(where.id);
            if (!row || row.hospitalId !== where.hospitalId) {
              return Promise.resolve(null);
            }
            return Promise.resolve(row);
          },
        ),
        update: jest.fn(
          ({
            where,
            data,
          }: {
            where: { id: number };
            data: Record<string, unknown>;
          }) => {
            const row = logStore.get(where.id);
            if (!row) {
              throw new Error('Not found');
            }
            const nextAttempts =
              data.attempts &&
              typeof data.attempts === 'object' &&
              'increment' in data.attempts
                ? row.attempts + 1
                : row.attempts;
            const updated: MockLogRecord = {
              ...row,
              ...(data.status
                ? { status: data.status as MessageDeliveryStatus }
                : {}),
              ...(data.providerMessageId !== undefined
                ? {
                    providerMessageId: data.providerMessageId as string | null,
                  }
                : {}),
              ...(data.errorMessage !== undefined
                ? { errorMessage: data.errorMessage as string | null }
                : {}),
              ...(data.sentAt !== undefined
                ? { sentAt: data.sentAt as Date | null }
                : {}),
              attempts: nextAttempts,
              updatedAt: new Date(),
            };
            logStore.set(where.id, updated);
            return Promise.resolve(updated);
          },
        ),
        findMany: jest.fn(() => Promise.resolve(Array.from(logStore.values()))),
        groupBy: jest.fn(() => Promise.resolve([])),
      },
    };

    const mockModuleRef = {
      get: jest.fn((token: unknown) => {
        if (token === ConnectivityService) return mockConnectivity;
        if (token === OutboundQueueService) return mockOutboundQueue;
        return null;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagingHubService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: EncryptionService, useValue: mockEncryption },
        { provide: ModuleRef, useValue: mockModuleRef },
      ],
    }).compile();

    service = module.get<MessagingHubService>(MessagingHubService);
  });

  it('encrypts credentials, masks them on GET, preserves on partial update, and clears when requested', async () => {
    const created = await service.upsertChannelConfig(
      1,
      MessagingChannel.TELEGRAM,
      {
        isEnabled: true,
        publicConfig: { defaultChatId: '-100123' },
        credentials: { botToken: 'secret-bot-token-xyz' },
      },
      10,
    );

    expect(created.hasCredentials).toBe(true);
    expect(created.credentialKeys).toEqual(['botToken']);
    expect(JSON.stringify(created)).not.toContain('secret-bot-token-xyz');
    expect(mockEncryption.encrypt).toHaveBeenCalled();

    // Update publicConfig without resending credentials -> secret preserved
    const updated = await service.upsertChannelConfig(
      1,
      MessagingChannel.TELEGRAM,
      {
        publicConfig: { defaultChatId: '-100999' },
      },
      10,
    );
    expect(updated.hasCredentials).toBe(true);
    expect(updated.publicConfig).toEqual({ defaultChatId: '-100999' });

    const listed = await service.listChannelConfigs(1);
    expect(listed).toHaveLength(4);
    expect(JSON.stringify(listed)).not.toContain('secret-bot-token-xyz');

    const cleared = await service.upsertChannelConfig(
      1,
      MessagingChannel.TELEGRAM,
      { clearCredentials: true },
      10,
    );
    expect(cleared.hasCredentials).toBe(false);
    expect(cleared.credentialKeys).toEqual([]);
  });

  it('rejects cloud metadata SSRF endpoint URLs and non-HTTP schemes for SMS_HTTP', async () => {
    await expect(
      service.upsertChannelConfig(1, MessagingChannel.SMS_HTTP, {
        publicConfig: {
          endpointUrl: 'http://169.254.169.254/latest/meta-data',
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.upsertChannelConfig(1, MessagingChannel.SMS_HTTP, {
        publicConfig: { endpointUrl: 'ftp://sms.example.com/send' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    for (const blockedUrl of [
      'http://127.0.0.1:8200/v1/sys/health',
      'http://localhost:9090/api/v1/targets',
      'http://vault:8200/v1/secret',
      'http://172.18.0.5/sms',
      'http://192.168.1.20/sms',
    ]) {
      await expect(
        service.upsertChannelConfig(1, MessagingChannel.SMS_HTTP, {
          publicConfig: { endpointUrl: blockedUrl },
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }

    // Explicit ops allowlist permits an intentional LAN GSM gateway while still blocking loopback & metadata
    process.env.SMS_HTTP_ALLOWED_PRIVATE_HOSTS = '192.168.1.20';
    const allowedLan = await service.upsertChannelConfig(
      1,
      MessagingChannel.SMS_HTTP,
      { publicConfig: { endpointUrl: 'http://192.168.1.20/sms' } },
    );
    expect(allowedLan.publicConfig).toEqual({
      endpointUrl: 'http://192.168.1.20/sms',
    });
    await expect(
      service.upsertChannelConfig(1, MessagingChannel.SMS_HTTP, {
        publicConfig: { endpointUrl: 'http://127.0.0.1:8080/sms' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.upsertChannelConfig(1, MessagingChannel.SMS_HTTP, {
        publicConfig: { endpointUrl: 'http://169.254.169.254/latest' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('blocks DNS rebinding targeting loopback or Docker bridge at SMS_HTTP dispatch time', async () => {
    await service.upsertChannelConfig(1, MessagingChannel.SMS_HTTP, {
      isEnabled: true,
      publicConfig: { endpointUrl: 'https://evil.example.com/sms' },
    });

    const postSpy = jest.spyOn(axios, 'post');
    mockedDnsLookup.mockResolvedValueOnce([
      { address: '127.0.0.1', family: 4 },
    ] as never);
    const loopbackRes = await service.dispatchMessage({
      hospitalId: 1,
      channel: MessagingChannel.SMS_HTTP,
      recipient: '+218911234567',
      body: 'blocked',
    });
    expect(loopbackRes.status).toBe(MessageDeliveryStatus.FAILED);
    expect(loopbackRes.errorMessage).toContain('DNS Rebinding');
    expect(postSpy).not.toHaveBeenCalled();

    mockedDnsLookup.mockResolvedValueOnce([
      { address: '172.17.0.2', family: 4 },
    ] as never);
    const bridgeRes = await service.dispatchMessage({
      hospitalId: 1,
      channel: MessagingChannel.SMS_HTTP,
      recipient: '+218911234567',
      body: 'blocked',
    });
    expect(bridgeRes.status).toBe(MessageDeliveryStatus.FAILED);
    expect(bridgeRes.errorMessage).toContain('DNS Rebinding');
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('dispatches via TELEGRAM and SMS_HTTP and marks logs SENT with providerMessageId', async () => {
    await service.upsertChannelConfig(1, MessagingChannel.TELEGRAM, {
      isEnabled: true,
      credentials: { botToken: 'tg-token-1' },
    });
    await service.upsertChannelConfig(1, MessagingChannel.SMS_HTTP, {
      isEnabled: true,
      publicConfig: {
        endpointUrl: 'https://sms.saraya.ly/send',
        phoneField: 'phone',
        messageField: 'text',
        senderId: 'SARAYA',
      },
      credentials: { apiKey: 'sms-api-key' },
    });

    mockedAxios.post.mockResolvedValueOnce({
      status: 200,
      data: { ok: true, result: { message_id: 42 } },
    });
    const tgLog = await service.dispatchMessage({
      hospitalId: 1,
      channel: MessagingChannel.TELEGRAM,
      recipient: '123456',
      body: 'Hello TG',
    });
    expect(tgLog.status).toBe(MessageDeliveryStatus.SENT);
    expect(tgLog.providerMessageId).toBe('42');

    mockedAxios.post.mockResolvedValueOnce({
      status: 200,
      data: { messageId: 'sms-msg-77' },
    });
    const smsLog = await service.dispatchMessage({
      hospitalId: 1,
      channel: MessagingChannel.SMS_HTTP,
      recipient: '+218911234567',
      body: 'Hello SMS',
    });
    expect(smsLog.status).toBe(MessageDeliveryStatus.SENT);
    expect(smsLog.providerMessageId).toBe('sms-msg-77');
    const postSpy = jest.spyOn(axios, 'post');
    expect(postSpy).toHaveBeenLastCalledWith(
      'https://sms.saraya.ly/send',
      { phone: '+218911234567', text: 'Hello SMS', sender: 'SARAYA' },
      {
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer sms-api-key',
        },
        timeout: 10000,
        maxRedirects: 0,
      },
    );
  });

  it('records FAILED status on transport error and succeeds on retryDelivery', async () => {
    await service.upsertChannelConfig(1, MessagingChannel.TELEGRAM, {
      isEnabled: true,
      credentials: { botToken: 'tg-token-1' },
    });

    mockedAxios.post.mockRejectedValueOnce(new Error('Network timeout'));
    const failed = await service.dispatchMessage({
      hospitalId: 1,
      channel: MessagingChannel.TELEGRAM,
      recipient: '123456',
      body: 'Retry me',
    });
    expect(failed.status).toBe(MessageDeliveryStatus.FAILED);
    expect(failed.errorMessage).toContain('Network timeout');
    expect(failed.attempts).toBe(1);

    mockedAxios.post.mockResolvedValueOnce({
      status: 200,
      data: { ok: true, result: { message_id: 99 } },
    });
    const retried = await service.retryDelivery(1, failed.id);
    expect(retried.status).toBe(MessageDeliveryStatus.SENT);
    expect(retried.providerMessageId).toBe('99');
    expect(retried.attempts).toBe(2);
    expect(retried.errorMessage).toBeNull();
  });

  it('queues message in OutboundQueue when offline', async () => {
    mockConnectivity.isOnline.mockReturnValue(false);

    const queued = await service.dispatchMessage({
      hospitalId: 1,
      channel: MessagingChannel.TELEGRAM,
      recipient: '123456',
      body: 'Offline message',
    });

    expect(queued.status).toBe(MessageDeliveryStatus.QUEUED);
    expect(mockOutboundQueue.enqueue).toHaveBeenCalledTimes(1);
    const firstArg = (
      mockOutboundQueue.enqueue.mock.calls[0] as [
        {
          type: string;
          hospitalId: number;
          payload: { deliveryLogId: number };
        },
      ]
    )[0];
    expect(firstArg.type).toBe('messaging-dispatch');
    expect(firstArg.hospitalId).toBe(1);
    expect(firstArg.payload.deliveryLogId).toBe(queued.id);
  });

  it('enforces tenant isolation when retrying another hospital delivery log', async () => {
    await service.upsertChannelConfig(1, MessagingChannel.TELEGRAM, {
      isEnabled: true,
      credentials: { botToken: 'tg-token-1' },
    });
    mockedAxios.post.mockRejectedValueOnce(new Error('Boom'));
    const failed = await service.dispatchMessage({
      hospitalId: 1,
      channel: MessagingChannel.TELEGRAM,
      recipient: '123456',
      body: 'Hospital 1 only',
    });

    await expect(service.retryDelivery(2, failed.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
