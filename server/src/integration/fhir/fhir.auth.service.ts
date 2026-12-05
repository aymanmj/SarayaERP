import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import Redis from 'ioredis';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { InMemoryRedis } from '../../common/in-memory-redis';

const AUTH_CODE_TTL_SECONDS = 300;
const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 3600;
const PKCE_VERIFIER_REGEX = /^[A-Za-z0-9._~-]{43,128}$/;
const PKCE_CHALLENGE_REGEX = /^[A-Za-z0-9_-]{43,128}$/;

interface StoredAuthorizationCode {
  clientId: string;
  redirectUri: string;
  scope: string;
  patientId: number;
  hospitalId: number;
  codeChallenge: string;
  createdAt: string;
}

interface StoredRefreshToken {
  clientId: string;
  patientId: number;
  hospitalId: number;
  scope: string;
  createdAt: string;
}

export interface PatientConsentAuthorizeParams {
  clientId: string;
  redirectUri: string;
  scope: string;
  state?: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  patientId: number;
  hospitalId: number;
}

export interface GenerateTokenExtraParams {
  redirectUri?: string;
  codeVerifier?: string;
  refreshToken?: string;
}

interface FhirDecodedToken {
  type?: string;
  patient?: string;
  client_id?: string;
  scope?: string;
  [key: string]: unknown;
}

/**
 * Restricted FHIR authorization service.
 *
 * Currently supports confidential client credentials with:
 * - Registered app validation (client_id + client_secret)
 * - Dynamic patient context binding (no hardcoded IDs)
 * - Full scope parsing including wildcard read/write
 * - A client_credentials grant only. Interactive launch is disabled until
 *   consent, PKCE and redirect validation are implemented and verified.
 *
 * @see https://hl7.org/fhir/smart-app-launch/
 */

interface RegisteredApp {
  clientId: string;
  clientSecret: string; // bcrypt hash or plain for env comparison
  name: string;
  redirectUris: string[];
  grantTypes: ('client_credentials' | 'authorization_code' | 'refresh_token')[];
  defaultScopes: string;
  allowedScopes?: string;
  hospitalId?: number;
  isPublic?: boolean;
}

@Injectable()
export class FhirAuthService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FhirAuthService.name);

  // Redis client for auth codes with TTL
  private redisClient: Redis;

  private createInMemoryFallback(): Redis {
    return new InMemoryRedis() as unknown as Redis;
  }

  constructor(
    private jwtService: JwtService,
    private prisma: PrismaService,
    private config: ConfigService,
  ) {}

  onModuleInit() {
    const host = this.config.get<string>('REDIS_HOST') || 'localhost';
    const port = this.config.get<number>('REDIS_PORT') || 6379;
    const password = this.config.get<string>('REDIS_PASSWORD');
    const isMock =
      this.config.get<string>('REDIS_MOCK') === 'true' ||
      process.env.REDIS_MOCK === 'true';

    if (isMock) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error('REDIS_MOCK is not allowed in production.');
      }
      this.redisClient = this.createInMemoryFallback();
      return;
    }

    try {
      this.redisClient = new Redis({
        host,
        port,
        password,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      });
      this.redisClient.on('error', (err) => {
        if (process.env.NODE_ENV === 'production') {
          this.logger.error(
            'Redis connection failed in FhirAuthService. Fallback to In-Memory is disabled in production.',
            err,
          );
          return;
        }
        this.logger.warn(
          'Redis connection failed in FhirAuthService. Switching to In-Memory Redis fallback.',
        );
        this.redisClient = this.createInMemoryFallback();
      });
    } catch (err) {
      if (process.env.NODE_ENV === 'production') {
        this.logger.error(
          'Failed to initialize Redis in FhirAuthService. Fallback to In-Memory is disabled in production.',
          err,
        );
        throw err;
      }
      this.logger.error(
        'Failed to initialize Redis in FhirAuthService, using In-Memory fallback:',
        err,
      );
      this.redisClient = this.createInMemoryFallback();
    }
  }

  onModuleDestroy() {
    if (this.redisClient) {
      try {
        this.redisClient.disconnect();
      } catch {
        // Ignore disconnect errors for mock or already closed connections
      }
    }
  }

  /**
   * Returns the list of registered FHIR apps.
   * In production, this would query a database table.
   * For now, we support env-based configuration + a default dev app.
   */
  private getRegisteredApps(): RegisteredApp[] {
    const apps: RegisteredApp[] = [];

    // Primary enterprise client (configured via environment)
    const envClientId =
      this.config.get<string>('FHIR_CLIENT_ID') || 'enterprise_fhir_client';
    const envClientSecret = this.config.get<string>('FHIR_CLIENT_SECRET');

    apps.push({
      clientId: envClientId,
      clientSecret: envClientSecret || '__dev_secret_must_be_configured__',
      name: 'Enterprise FHIR Client',
      redirectUris: [
        'http://localhost:3000/callback',
        'https://saraya-erp.com/callback',
      ],
      grantTypes: ['client_credentials', 'authorization_code', 'refresh_token'],
      defaultScopes: 'user/*.read launch/patient',
      allowedScopes:
        this.config.get<string>('FHIR_ALLOWED_SCOPES') ||
        'user/*.read launch/patient',
      hospitalId:
        Number(this.config.get<string>('FHIR_HOSPITAL_ID')) || undefined,
    });

    // Additional registered apps can be added here or loaded from DB
    const extraAppsJson = this.config.get<string>('FHIR_REGISTERED_APPS');
    if (extraAppsJson) {
      try {
        const extra = JSON.parse(extraAppsJson) as RegisteredApp[];
        apps.push(...extra);
      } catch {
        this.logger.warn('FHIR_REGISTERED_APPS env var contains invalid JSON');
      }
    }

    return apps;
  }

  /**
   * Validates client credentials against registered apps.
   * Returns the matched app or throws UnauthorizedException.
   */
  private validateClient(
    clientId: string,
    clientSecret?: string,
    allowPublic = false,
  ): RegisteredApp {
    const apps = this.getRegisteredApps();
    const app = apps.find((a) => a.clientId === clientId);

    if (!app) {
      throw new UnauthorizedException(
        `Unknown client_id: ${clientId}. Application must be registered.`,
      );
    }

    if (allowPublic && app.isPublic) {
      return app;
    }

    // In development mode (no FHIR_CLIENT_SECRET set), skip secret validation
    const isDev =
      ['development', 'test'].includes(
        this.config.get<string>('NODE_ENV') || 'development',
      ) && !this.config.get<string>('FHIR_CLIENT_SECRET');

    if (!isDev) {
      if (
        !clientSecret ||
        !app.clientSecret ||
        app.clientSecret === '__dev_secret_must_be_configured__'
      ) {
        throw new UnauthorizedException(
          'client_secret is required for registered applications',
        );
      }
      const actual = Buffer.from(clientSecret);
      const expected = Buffer.from(app.clientSecret);
      if (
        actual.length !== expected.length ||
        !timingSafeEqual(actual, expected)
      ) {
        throw new UnauthorizedException('Invalid client_secret');
      }
    }

    return app;
  }

  /**
   * Unauthenticated legacy authorize route remains disabled (fail-closed).
   * Interactive SMART App Launch must go through authenticated patient consent + PKCE S256.
   */
  authorize(
    ...request: [
      clientId: string,
      scope: string,
      redirectUri: string,
      launchPatient?: string,
    ]
  ): Promise<{ code: string; state: string }> {
    void request;
    return Promise.reject(
      new UnauthorizedException(
        'Interactive SMART launch requires authenticated patient consent and PKCE S256',
      ),
    );
  }

  async createPatientConsentAuthorization(
    params: PatientConsentAuthorizeParams,
  ): Promise<{
    code: string;
    state?: string;
    redirect_uri: string;
    expires_in: number;
    scope: string;
  }> {
    const app = this.getRegisteredApps().find(
      (candidate) => candidate.clientId === params.clientId,
    );
    if (!app) {
      throw new UnauthorizedException(
        `Unknown client_id: ${params.clientId}. Application must be registered.`,
      );
    }
    if (!app.grantTypes.includes('authorization_code')) {
      throw new BadRequestException(
        'authorization_code grant is not enabled for this client',
      );
    }
    if (!params.redirectUri || !app.redirectUris.includes(params.redirectUri)) {
      throw new BadRequestException('Unregistered redirect_uri');
    }
    if (params.codeChallengeMethod !== 'S256') {
      throw new BadRequestException('PKCE code_challenge_method must be S256');
    }
    if (!PKCE_CHALLENGE_REGEX.test(params.codeChallenge ?? '')) {
      throw new BadRequestException('Invalid PKCE code_challenge format');
    }

    if (
      app.hospitalId &&
      Number.isSafeInteger(app.hospitalId) &&
      app.hospitalId !== params.hospitalId
    ) {
      throw new UnauthorizedException(
        'FHIR client is bound to a different facility',
      );
    }

    const patientRecord = await this.prisma.patient.findFirst({
      where: {
        id: params.patientId,
        hospitalId: params.hospitalId,
        isDeleted: false,
      },
      select: { id: true },
    });
    if (!patientRecord) {
      throw new UnauthorizedException('Patient record is not accessible');
    }

    const finalScope = (params.scope || 'patient/*.read launch/patient').trim();
    const requestedScopes = finalScope.split(/\s+/).filter(Boolean);
    if (!requestedScopes.length) {
      throw new BadRequestException('At least one scope must be requested');
    }

    const allowed = (app.allowedScopes || app.defaultScopes)
      .split(/\s+/)
      .filter(Boolean);
    for (const requested of requestedScopes) {
      if (requested.startsWith('system/') || requested.startsWith('user/')) {
        throw new UnauthorizedException(
          'Patient consent cannot grant system or staff scopes',
        );
      }
      if (!this.scopeSatisfies(allowed, requested)) {
        throw new UnauthorizedException(
          'Requested scope exceeds registered application permissions',
        );
      }
    }

    const code = randomBytes(32).toString('base64url');
    const record: StoredAuthorizationCode = {
      clientId: app.clientId,
      redirectUri: params.redirectUri,
      scope: requestedScopes.join(' '),
      patientId: params.patientId,
      hospitalId: params.hospitalId,
      codeChallenge: params.codeChallenge,
      createdAt: new Date().toISOString(),
    };

    await this.redisClient.set(
      `fhir:smart:code:${code}`,
      JSON.stringify(record),
      'EX',
      AUTH_CODE_TTL_SECONDS,
    );

    return {
      code,
      ...(params.state ? { state: params.state } : {}),
      redirect_uri: params.redirectUri,
      expires_in: AUTH_CODE_TTL_SECONDS,
      scope: record.scope,
    };
  }

  /**
   * SMART Token Endpoint
   *
   * Supports:
   * - client_credentials: Confidential backend service applications
   * - authorization_code: SMART App Launch with PKCE S256 + patient consent
   * - refresh_token: Rotating single-use offline refresh tokens
   */
  async generateToken(
    grantType: string,
    clientId: string,
    clientSecret?: string,
    scope?: string,
    code?: string,
    patient?: string,
    extra?: GenerateTokenExtraParams,
  ) {
    if (grantType === 'authorization_code') {
      return this.exchangeAuthorizationCode(
        clientId,
        clientSecret,
        code,
        extra?.redirectUri,
        extra?.codeVerifier,
      );
    }

    if (grantType === 'refresh_token') {
      return this.exchangeRefreshToken(
        clientId,
        clientSecret,
        extra?.refreshToken,
      );
    }

    // Validate confidential client for client_credentials
    const app = this.validateClient(clientId, clientSecret, false);

    if (
      this.config.get<string>('NODE_ENV') === 'production' &&
      (!Number.isSafeInteger(app.hospitalId) ||
        !app.hospitalId ||
        app.hospitalId <= 0)
    ) {
      throw new UnauthorizedException(
        'FHIR application must be assigned to a hospital',
      );
    }

    if (code || grantType !== 'client_credentials') {
      throw new BadRequestException(
        'Unsupported grant_type or unexpected authorization code',
      );
    }

    if (!app.grantTypes.includes(grantType)) {
      throw new BadRequestException(
        `Grant type '${grantType}' not allowed for this application. Allowed: ${app.grantTypes.join(', ')}`,
      );
    }

    const finalScope = scope || app.defaultScopes;
    const allowed = (app.allowedScopes || app.defaultScopes)
      .split(/\s+/)
      .filter(Boolean);
    for (const requested of finalScope.split(/\s+/).filter(Boolean)) {
      if (!this.scopeSatisfies(allowed, requested)) {
        throw new UnauthorizedException(
          'Requested scope exceeds registered application permissions',
        );
      }
    }
    if (
      finalScope.split(/\s+/).some((s) => s.startsWith('patient/')) &&
      !patient
    ) {
      throw new BadRequestException(
        'Patient-scoped access requires a patient context',
      );
    }
    const patientContext: string | undefined = patient;

    // Validate patient exists if context is provided
    if (patientContext) {
      const patientId = parseInt(patientContext);
      if (
        !/^[1-9]\d*$/.test(patientContext) ||
        !Number.isSafeInteger(patientId)
      ) {
        throw new BadRequestException(
          'patient parameter must be a valid numeric ID',
        );
      }
      const exists = await this.prisma.patient.findUnique({
        where: {
          id: patientId,
          ...(app.hospitalId ? { hospitalId: app.hospitalId } : {}),
        },
      });
      if (!exists) {
        throw new BadRequestException(`Patient with ID ${patientId} not found`);
      }
    }

    // Build JWT payload
    const jwtSecret =
      this.config.get<string>('JWT_SECRET') ||
      'fhir-super-secret-key-enterprise';

    const payload: Record<string, any> = {
      iss: 'https://saraya-erp.com/api/fhir',
      sub: clientId,
      aud: 'https://saraya-erp.com/api/fhir',
      client_id: clientId,
      scope: finalScope,
      hospitalId: app.hospitalId,
    };

    // Only inject patient context if explicitly provided — NEVER hardcode
    if (patientContext) {
      payload.patient = patientContext;
    }

    const accessToken = this.jwtService.sign(payload, {
      expiresIn: '1h',
      secret: jwtSecret,
    });

    this.logger.log(
      `🔑 FHIR Token issued for ${clientId} | scope: ${finalScope} | patient: ${patientContext || 'NONE (system-level)'}`,
    );

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 3600,
      scope: finalScope,
      ...(patientContext ? { patient: patientContext } : {}),
    };
  }

  private async issuePatientSmartTokens(params: {
    clientId: string;
    patientId: number;
    hospitalId: number;
    scope: string;
  }) {
    const jwtSecret =
      this.config.get<string>('JWT_SECRET') ||
      'fhir-super-secret-key-enterprise';

    const payload = {
      iss: 'https://saraya-erp.com/api/fhir',
      sub: String(params.patientId),
      aud: 'https://saraya-erp.com/api/fhir',
      client_id: params.clientId,
      scope: params.scope,
      hospitalId: params.hospitalId,
      patient: String(params.patientId),
      type: 'smart_patient',
    };

    const accessToken = this.jwtService.sign(payload, {
      expiresIn: '1h',
      secret: jwtSecret,
    });

    let refreshToken: string | undefined;
    if (params.scope.split(/\s+/).includes('offline_access')) {
      refreshToken = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(refreshToken).digest('hex');
      const refreshRecord: StoredRefreshToken = {
        clientId: params.clientId,
        patientId: params.patientId,
        hospitalId: params.hospitalId,
        scope: params.scope,
        createdAt: new Date().toISOString(),
      };
      await this.redisClient.set(
        `fhir:smart:refresh:${tokenHash}`,
        JSON.stringify(refreshRecord),
        'EX',
        REFRESH_TOKEN_TTL_SECONDS,
      );
    }

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 3600,
      scope: params.scope,
      patient: String(params.patientId),
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
    };
  }

  private async exchangeAuthorizationCode(
    clientId: string,
    clientSecret: string | undefined,
    code: string | undefined,
    redirectUri: string | undefined,
    codeVerifier: string | undefined,
  ) {
    const app = this.validateClient(clientId, clientSecret, true);
    if (!app.grantTypes.includes('authorization_code')) {
      throw new BadRequestException(
        'authorization_code grant not allowed for this application',
      );
    }
    if (!code || !redirectUri || !codeVerifier) {
      throw new BadRequestException(
        'code, redirect_uri, and code_verifier are required',
      );
    }
    if (!PKCE_VERIFIER_REGEX.test(codeVerifier)) {
      throw new BadRequestException('Invalid PKCE code_verifier format');
    }

    const key = `fhir:smart:code:${code}`;
    const raw = await this.redisClient.get(key);
    await this.redisClient.del(key);
    if (!raw) {
      throw new UnauthorizedException(
        'Authorization code is invalid, expired, or already used',
      );
    }

    let stored: StoredAuthorizationCode;
    try {
      stored = JSON.parse(raw) as StoredAuthorizationCode;
    } catch {
      throw new UnauthorizedException('Corrupted authorization code state');
    }

    if (stored.clientId !== clientId || stored.redirectUri !== redirectUri) {
      throw new UnauthorizedException(
        'client_id or redirect_uri mismatch on authorization code exchange',
      );
    }

    const expectedChallenge = createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');
    const a = Buffer.from(expectedChallenge, 'utf8');
    const b = Buffer.from(stored.codeChallenge, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid PKCE code_verifier');
    }

    return this.issuePatientSmartTokens({
      clientId: stored.clientId,
      patientId: stored.patientId,
      hospitalId: stored.hospitalId,
      scope: stored.scope,
    });
  }

  private async exchangeRefreshToken(
    clientId: string,
    clientSecret: string | undefined,
    refreshToken: string | undefined,
  ) {
    const app = this.validateClient(clientId, clientSecret, true);
    if (!app.grantTypes.includes('refresh_token')) {
      throw new BadRequestException(
        'refresh_token grant not allowed for this application',
      );
    }
    if (!refreshToken) {
      throw new BadRequestException('refresh_token is required');
    }

    const tokenHash = createHash('sha256').update(refreshToken).digest('hex');
    const key = `fhir:smart:refresh:${tokenHash}`;
    const raw = await this.redisClient.get(key);
    await this.redisClient.del(key);
    if (!raw) {
      throw new UnauthorizedException(
        'Refresh token is invalid, expired, or already rotated',
      );
    }

    let stored: StoredRefreshToken;
    try {
      stored = JSON.parse(raw) as StoredRefreshToken;
    } catch {
      throw new UnauthorizedException('Corrupted refresh token state');
    }

    if (stored.clientId !== clientId) {
      throw new UnauthorizedException('Refresh token client_id mismatch');
    }

    const blacklisted = await this.isPatientConsentBlacklisted(
      stored.patientId,
    );
    if (blacklisted) {
      throw new UnauthorizedException('Patient consent has been revoked');
    }

    return this.issuePatientSmartTokens({
      clientId: stored.clientId,
      patientId: stored.patientId,
      hospitalId: stored.hospitalId,
      scope: stored.scope,
    });
  }

  /**
   * Enterprise-grade FHIR Scope Validation.
   *
   * Supports the full SMART v2 scope syntax:
   * - Explicit: patient/Patient.read, patient/Observation.write
   * - Wildcard: patient/*.read, patient/*.write, user/*.read, system/*.write
   * - Combined: user/*.* (full access)
   *
   * Scope prefixes:
   * - patient/ : Access restricted to a specific patient context
   * - user/    : Access based on the authenticated user's permissions
   * - system/  : Backend service access (no user/patient context)
   *
   * @returns Decoded JWT payload with scope and patient context
   */
  async validateToken(token: string, requiredScope?: string) {
    const jwtSecret =
      this.config.get<string>('JWT_SECRET') ||
      'fhir-super-secret-key-enterprise';

    try {
      const decoded = this.jwtService.verify<FhirDecodedToken>(token, {
        secret: jwtSecret,
      });

      // Check if it is an MPI consent token and verify it against the blacklist
      if (decoded && decoded.type === 'mpi_consent' && decoded.patient) {
        const patientId = parseInt(decoded.patient, 10);
        const orgId = decoded.client_id?.startsWith('org_')
          ? parseInt(decoded.client_id.replace('org_', ''), 10)
          : undefined;

        const isBlacklisted = await this.isPatientConsentBlacklisted(
          patientId,
          orgId,
        );
        if (isBlacklisted) {
          throw new UnauthorizedException('Patient consent has been revoked');
        }
      }

      if (requiredScope) {
        const rawScope = typeof decoded.scope === 'string' ? decoded.scope : '';
        const grantedScopes: string[] = rawScope.split(' ').filter(Boolean);

        if (!this.scopeSatisfies(grantedScopes, requiredScope)) {
          throw new UnauthorizedException(
            `Insufficient scope. Required: "${requiredScope}". Granted: "${rawScope}"`,
          );
        }
      }

      return decoded;
    } catch (e: unknown) {
      if (e instanceof UnauthorizedException) throw e;
      const message =
        e instanceof Error && e.message ? e.message : 'Invalid FHIR JWT Token';
      throw new UnauthorizedException(message);
    }
  }

  /**
   * Checks if a patient's consent token has been blacklisted in Redis (instant revocation)
   * or falls back to verifying active consent records in the database.
   */
  async isPatientConsentBlacklisted(
    patientId: number,
    orgId?: number,
  ): Promise<boolean> {
    try {
      const globalBlacklist = await this.redisClient.get(
        `blacklist:patient:consent:${patientId}`,
      );
      if (globalBlacklist === 'true') return true;

      if (orgId) {
        const orgBlacklist = await this.redisClient.get(
          `blacklist:patient:consent:${patientId}:org:${orgId}`,
        );
        if (orgBlacklist === 'true') return true;
      }
    } catch (redisErr) {
      this.logger.error(
        'Redis blacklist check failed, falling back to database verification:',
        redisErr,
      );

      // Fallback: Check if there is any active verified OTP for this patient (and org)
      const validConsentCount = await this.prisma.patientOtp.count({
        where: {
          patientId,
          verified: true,
          ...(orgId ? { requestingOrganizationId: orgId } : {}),
        },
      });
      return validConsentCount === 0;
    }
    return false;
  }

  /**
   * Determines if any of the granted scopes satisfy the required scope.
   *
   * Required scope format: "prefix/Resource.action"
   * Examples: "patient/Observation.write", "system/Subscription.read"
   *
   * Matching rules:
   *   patient/Observation.write  satisfies  patient/Observation.write  (exact)
   *   patient/*.write            satisfies  patient/Observation.write  (wildcard resource)
   *   patient/*.*                satisfies  patient/Observation.write  (wildcard all)
   *   user/*.read                satisfies  patient/Patient.read       (user covers patient reads)
   *   system/*.write             satisfies  system/Subscription.write  (system wildcard)
   */
  private scopeSatisfies(
    grantedScopes: string[],
    requiredScope: string,
  ): boolean {
    // Parse the required scope: "prefix/Resource.action"
    const reqMatch = requiredScope.match(
      /^(patient|user|system)\/(\w+|\*)\.(\w+|\*)$/,
    );
    if (!reqMatch) {
      // If required scope doesn't match expected format, do exact string match
      return grantedScopes.includes(requiredScope);
    }

    const [, reqPrefix, reqResource, reqAction] = reqMatch;

    for (const granted of grantedScopes) {
      // Exact match
      if (granted === requiredScope) return true;

      // Parse granted scope
      const grantMatch = granted.match(
        /^(patient|user|system)\/(\w+|\*)\.(\w+|\*)$/,
      );
      if (!grantMatch) continue;

      const [, grantPrefix, grantResource, grantAction] = grantMatch;

      // Check prefix compatibility:
      // - user/* can satisfy patient/* requests (user has broader access)
      // - system/* can satisfy any prefix (system is the broadest)
      // - patient/* can only satisfy patient/* requests
      const prefixOk =
        grantPrefix === reqPrefix ||
        grantPrefix === 'system' ||
        (grantPrefix === 'user' && reqPrefix === 'patient');

      if (!prefixOk) continue;

      // Check resource compatibility: * matches any resource
      const resourceOk = grantResource === '*' || grantResource === reqResource;
      if (!resourceOk) continue;

      // Check action compatibility: * matches any action (read or write)
      const actionOk = grantAction === '*' || grantAction === reqAction;
      if (!actionOk) continue;

      // All three match
      return true;
    }

    return false;
  }
}
