import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Startup Security Validator
 *
 * Validates that all critical security secrets are properly configured
 * before the application starts serving requests.
 *
 * In PRODUCTION: Refuses to start if critical secrets are missing.
 * In DEVELOPMENT: Logs warnings but allows startup with defaults.
 *
 * Works alongside HashiCorp Vault — checks that Vault has populated
 * the required environment variables or that they were set manually.
 */
@Injectable()
export class StartupSecurityValidator implements OnModuleInit {
  private readonly logger = new Logger(StartupSecurityValidator.name);

  constructor(private readonly config: ConfigService) {}

  onModuleInit() {
    const env = this.config.get<string>('NODE_ENV', 'development');
    const isProduction = env === 'production';

    this.logger.log(`🔐 Running security validation (env: ${env})...`);

    const placeholderPattern =
      /change[_ -]?me|change[_ -]?in[_ -]?production|your[_ -].*(?:secret|key|password|salt|token)/i;

    const criticalSecrets: Array<{
      key: string;
      description: string;
      minLength: number;
      dangerousDefaults: string[];
    }> = [
      {
        key: 'JWT_SECRET',
        description: 'JWT signing secret for authentication tokens',
        minLength: 32,
        dangerousDefaults: [
          'dev_secret_change_me',
          'fallback_secret',
          'secret',
          'test',
        ],
      },
      {
        key: 'ENCRYPTION_KEY',
        description:
          'AES-256 encryption key for patient PII (nationalId, phone, email)',
        minLength: 32,
        dangerousDefaults: ['your-secret-key-32-chars-long-!!!'],
      },
      {
        key: 'ENCRYPTION_SALT',
        description: 'Salt for key derivation (scrypt)',
        minLength: 16,
        dangerousDefaults: ['saraya-default-salt-123'],
      },
    ];

    let hasCriticalFailure = false;

    // Check critical secrets
    for (const secret of criticalSecrets) {
      const value = this.config.get<string>(secret.key);

      if (!value || !value.trim()) {
        if (isProduction) {
          this.logger.error(
            `🚨 CRITICAL: ${secret.key} is NOT SET! ${secret.description}. ` +
              `Application cannot start in production without this secret. ` +
              `Set it via environment variable or HashiCorp Vault.`,
          );
          hasCriticalFailure = true;
        } else {
          this.logger.warn(
            `⚠️ DEV WARNING: ${secret.key} is not set. Using fallback default. ` +
              `This is acceptable for development but NEVER for production.`,
          );
        }
        continue;
      }

      // Check for dangerous default values
      const isPlaceholder = placeholderPattern.test(value);
      if (
        secret.dangerousDefaults.includes(value) ||
        isPlaceholder ||
        value.trim().length < secret.minLength
      ) {
        if (isProduction) {
          this.logger.error(
            `🚨 CRITICAL: ${secret.key} is a placeholder or is shorter than ${secret.minLength} characters! ` +
              `This is a severe security risk. Generate a proper secret: ` +
              `node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"`,
          );
          hasCriticalFailure = true;
        } else {
          this.logger.warn(
            `⚠️ DEV WARNING: ${secret.key} uses a default value. ` +
              `Generate a proper secret before deploying to production.`,
          );
        }
      }
    }

    // Ensure core cryptographic secrets are independent in production
    if (isProduction) {
      const jwtSecret = this.config.get<string>('JWT_SECRET')?.trim();
      const encKey = this.config.get<string>('ENCRYPTION_KEY')?.trim();
      const encSalt = this.config.get<string>('ENCRYPTION_SALT')?.trim();
      const corePairs: Array<
        [string, string | undefined, string, string | undefined]
      > = [
        ['JWT_SECRET', jwtSecret, 'ENCRYPTION_KEY', encKey],
        ['JWT_SECRET', jwtSecret, 'ENCRYPTION_SALT', encSalt],
        ['ENCRYPTION_KEY', encKey, 'ENCRYPTION_SALT', encSalt],
      ];
      for (const [k1, v1, k2, v2] of corePairs) {
        if (v1 && v2 && v1 === v2) {
          this.logger.error(
            `🚨 CRITICAL: ${k1} and ${k2} must be independent values in production!`,
          );
          hasCriticalFailure = true;
        }
      }

      const deploymentMode = (
        this.config.get<string>('SARAYA_DEPLOYMENT_MODE') ?? ''
      )
        .trim()
        .toLowerCase();
      if (deploymentMode === 'production') {
        if (
          (this.config.get<string>('RUN_DEMO_SEED') ?? '')
            .trim()
            .toLowerCase() === 'true'
        ) {
          this.logger.error(
            '🚨 CRITICAL: RUN_DEMO_SEED=true is forbidden when SARAYA_DEPLOYMENT_MODE=production!',
          );
          hasCriticalFailure = true;
        }
        if (
          (this.config.get<string>('ENABLE_DIAGNOSTIC_ENDPOINTS') ?? '')
            .trim()
            .toLowerCase() === 'true'
        ) {
          this.logger.error(
            '🚨 CRITICAL: ENABLE_DIAGNOSTIC_ENDPOINTS=true is forbidden when SARAYA_DEPLOYMENT_MODE=production!',
          );
          hasCriticalFailure = true;
        }
      }
    }

    // Validate VAULT_TOKEN whenever Vault authentication is configured
    const vaultToken = this.config.get<string>('VAULT_TOKEN');
    if (vaultToken !== undefined && vaultToken !== '') {
      const trimmedVaultToken = vaultToken.trim();
      const dangerousVaultTokens = ['saraya-root-token-dev', 'root', 'dev'];
      if (
        !trimmedVaultToken ||
        dangerousVaultTokens.includes(trimmedVaultToken.toLowerCase()) ||
        placeholderPattern.test(trimmedVaultToken)
      ) {
        if (isProduction) {
          this.logger.error(
            '🚨 CRITICAL: VAULT_TOKEN uses an unsafe or placeholder token! ' +
              'Provide a production Vault token before starting.',
          );
          hasCriticalFailure = true;
        } else {
          this.logger.warn(
            '⚠️ DEV WARNING: VAULT_TOKEN uses a non-production or placeholder token. ' +
              'Replace it before deploying to production.',
          );
        }
      }
    }

    // In production, refuse to start with critical failures
    if (isProduction && hasCriticalFailure) {
      this.logger.error(
        `\n` +
          `╔══════════════════════════════════════════════════════╗\n` +
          `║  🛑 APPLICATION STARTUP BLOCKED                     ║\n` +
          `║                                                      ║\n` +
          `║  Critical security secrets are missing or unsafe.    ║\n` +
          `║  Configure them via HashiCorp Vault or env vars.     ║\n` +
          `║                                                      ║\n` +
          `║  Required:                                           ║\n` +
          `║  • JWT_SECRET (authentication)                       ║\n` +
          `║  • ENCRYPTION_KEY (patient data encryption)          ║\n` +
          `║  • ENCRYPTION_SALT (key derivation salt)             ║\n` +
          `║                                                      ║\n` +
          `║  See: vault-migration.ts for auto-setup              ║\n` +
          `╚══════════════════════════════════════════════════════╝`,
      );
      throw new Error(
        'SECURITY_STARTUP_BLOCKED: Critical secrets missing in production environment',
      );
    }

    this.logger.log('✅ Security validation passed.');
  }
}
