import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import * as https from 'https';
import * as fs from 'fs';

interface NphiesTokenResponse {
  access_token: string;
  expires_in?: number;
}

interface HttpErrorDetails {
  message: string;
  status?: number;
  data?: unknown;
  errorDescription?: string;
}

/**
 * خدمة المصادقة مع منصة NPHIES السعودية
 *
 * تستخدم OAuth 2.0 Client Credentials Grant
 * كل طلب يتطلب Access Token صالح
 * يتم تجديد التوكن تلقائياً قبل انتهاء صلاحيته
 *
 * @see https://www.nphies.sa/en/developers
 */
@Injectable()
export class NphiesAuthService {
  private readonly logger = new Logger(NphiesAuthService.name);

  private accessToken: string | null = null;
  private tokenExpiresAt: Date | null = null;

  // NPHIES Gateway URLs
  private readonly baseUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;

  // mTLS Agent
  private httpsAgent: https.Agent;

  constructor(
    private httpService: HttpService,
    private configService: ConfigService,
  ) {
    this.baseUrl = this.configService.get<string>(
      'NPHIES_BASE_URL',
      'https://HSB.nphies.sa',
    );
    this.clientId = this.configService.get<string>('NPHIES_CLIENT_ID', '');
    this.clientSecret = this.configService.get<string>(
      'NPHIES_CLIENT_SECRET',
      '',
    );

    this.initializeHttpsAgent();
  }

  private extractErrorDetails(error: unknown): HttpErrorDetails {
    const message = error instanceof Error ? error.message : String(error);
    if (typeof error !== 'object' || error === null) {
      return { message };
    }

    const record = error as {
      message?: unknown;
      response?: { status?: unknown; data?: unknown };
    };
    const resolvedMessage =
      typeof record.message === 'string' ? record.message : message;
    const status =
      typeof record.response?.status === 'number'
        ? record.response.status
        : undefined;
    const data = record.response?.data;
    const errorDescription =
      typeof data === 'object' &&
      data !== null &&
      'error_description' in data &&
      typeof (data as { error_description?: unknown }).error_description ===
        'string'
        ? (data as { error_description: string }).error_description
        : undefined;

    return { message: resolvedMessage, status, data, errorDescription };
  }

  /**
   * Initializes the HTTPS Agent with mTLS certificates.
   * If certificates are missing, falls back to a default agent (which will fail at NPHIES gateway,
   * but allows local tests to boot without crashing).
   */
  private initializeHttpsAgent() {
    const env = this.configService.get<string>('NODE_ENV', 'development');
    const isProduction = env === 'production';

    try {
      const certPath = this.configService.get<string>('NPHIES_CERT_PATH');
      const keyPath = this.configService.get<string>('NPHIES_KEY_PATH');

      if (
        certPath &&
        keyPath &&
        fs.existsSync(certPath) &&
        fs.existsSync(keyPath)
      ) {
        this.httpsAgent = new https.Agent({
          cert: fs.readFileSync(certPath),
          key: fs.readFileSync(keyPath),
          rejectUnauthorized: true,
        });
        this.logger.log('🛡️ NPHIES mTLS Agent initialized successfully.');
      } else if (isProduction) {
        // In production, create agent with TLS verification enabled
        // NPHIES requests will fail, but we don't silently disable security
        this.logger.error(
          '🚨 NPHIES mTLS Certificates NOT found in PRODUCTION! ' +
            'Set NPHIES_CERT_PATH and NPHIES_KEY_PATH. NPHIES integration will NOT work.',
        );
        this.httpsAgent = new https.Agent({ rejectUnauthorized: true });
      } else {
        this.logger.warn(
          '⚠️ NPHIES mTLS Certificates NOT found. ' +
            'Running without mTLS for local testing only (dev mode).',
        );
        this.httpsAgent = new https.Agent({ rejectUnauthorized: false });
      }
    } catch (error: unknown) {
      const { message } = this.extractErrorDetails(error);
      this.logger.error(
        `❌ Failed to initialize NPHIES mTLS Agent: ${message}`,
      );
      this.httpsAgent = new https.Agent({ rejectUnauthorized: isProduction });
    }
  }

  /**
   * الحصول على Access Token صالح
   * يعيد التوكن المخزن مؤقتاً إذا كان صالحاً، أو يطلب توكن جديد
   */
  async getAccessToken(): Promise<string> {
    if (this.isTokenValid()) {
      return this.accessToken!;
    }

    return this.refreshToken();
  }

  /**
   * طلب توكن جديد من NPHIES OAuth2 endpoint
   */
  private async refreshToken(): Promise<string> {
    try {
      const tokenUrl = `${this.baseUrl}/oauth2/token`;

      const params = new URLSearchParams();
      params.append('grant_type', 'client_credentials');
      params.append('client_id', this.clientId);
      params.append('client_secret', this.clientSecret);

      const response = await firstValueFrom(
        this.httpService.post<NphiesTokenResponse>(
          tokenUrl,
          params.toString(),
          {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            httpsAgent: this.httpsAgent,
          },
        ),
      );

      this.accessToken = response.data.access_token;
      // تعيين وقت الانتهاء مع هامش أمان 60 ثانية
      const expiresIn = (response.data.expires_in || 3600) - 60;
      this.tokenExpiresAt = new Date(Date.now() + expiresIn * 1000);

      this.logger.log('✅ تم الحصول على NPHIES Access Token بنجاح');
      return this.accessToken;
    } catch (error: unknown) {
      const { message, errorDescription } = this.extractErrorDetails(error);
      this.logger.error(
        `❌ فشل الحصول على NPHIES Token: ${errorDescription || message}`,
      );
      throw new Error(`NPHIES Authentication Failed: ${message}`);
    }
  }

  /**
   * فحص صلاحية التوكن الحالي
   */
  private isTokenValid(): boolean {
    if (!this.accessToken || !this.tokenExpiresAt) return false;
    return new Date() < this.tokenExpiresAt;
  }

  /**
   * جلب Base URL لاستخدامه في باقي الخدمات
   */
  getBaseUrl(): string {
    return this.baseUrl;
  }

  /**
   * إرسال طلب FHIR مع التوكن (helper مشترك)
   */
  async sendFhirRequest<T = Record<string, unknown>>(
    endpoint: string,
    bundle: unknown,
    method: 'POST' | 'GET' = 'POST',
  ): Promise<T> {
    const token = await this.getAccessToken();
    const url = `${this.baseUrl}${endpoint}`;

    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/fhir+json',
      Accept: 'application/fhir+json',
    };

    try {
      const response =
        method === 'POST'
          ? await firstValueFrom(
              this.httpService.post<T>(url, bundle, {
                headers,
                httpsAgent: this.httpsAgent,
              }),
            )
          : await firstValueFrom(
              this.httpService.get<T>(url, {
                headers,
                httpsAgent: this.httpsAgent,
              }),
            );

      return response.data;
    } catch (error: unknown) {
      const { status, data: detail } = this.extractErrorDetails(error);

      this.logger.error(
        `❌ NPHIES ${endpoint} failed [${status}]: ${JSON.stringify(detail)}`,
      );

      // إذا كان التوكن منتهي، أعد المحاولة مرة واحدة
      if (status === 401) {
        this.accessToken = null;
        const newToken = await this.refreshToken();
        headers.Authorization = `Bearer ${newToken}`;

        const retry =
          method === 'POST'
            ? await firstValueFrom(
                this.httpService.post<T>(url, bundle, {
                  headers,
                  httpsAgent: this.httpsAgent,
                }),
              )
            : await firstValueFrom(
                this.httpService.get<T>(url, {
                  headers,
                  httpsAgent: this.httpsAgent,
                }),
              );

        return retry.data;
      }

      throw error;
    }
  }
}
