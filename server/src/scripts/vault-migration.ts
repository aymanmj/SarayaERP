import axios from 'axios';

interface VaultKvV2Response {
  data?: {
    data?: Record<string, string | undefined>;
  };
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 🚀 Legacy to Vault Seamless Migration Script
 *
 * Runs automatically during Docker entrypoint.
 * If Vault is fresh (empty) but the server has legacy `.env` configurations injected via
 * the host machine (process.env), this script pushes them to HashiCorp Vault automatically.
 * Ensures ZERO downtime for remote clients updating via ghcr.
 */
async function migrateToVault() {
  const vaultUrl = process.env.VAULT_ADDR;
  const vaultToken = process.env.VAULT_TOKEN;

  // Only run if Vault is configured in the environment
  if (!vaultUrl || !vaultToken) {
    console.log(
      '⚠️  VAULT_ADDR or VAULT_TOKEN not found in process.env. Skipping auto-migration.',
    );
    return;
  }

  // Check if Vault is already seeded
  try {
    const response = await axios.get<VaultKvV2Response>(
      `${vaultUrl}/v1/secret/data/saraya`,
      {
        headers: { 'X-Vault-Token': vaultToken },
        timeout: 5000,
        validateStatus: (status) => status < 500, // Handle 404 cleanly
      },
    );

    const existingSecrets = response.data?.data?.data;
    if (response.status === 200 && existingSecrets) {
      const legacySecrets: Record<string, string | undefined> = {
        DATABASE_URL: process.env.DATABASE_URL,
        JWT_SECRET: process.env.JWT_SECRET,
        JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET,
        JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN,
        JWT_REFRESH_EXPIRES_IN: process.env.JWT_REFRESH_EXPIRES_IN,
        ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
        ENCRYPTION_SALT: process.env.ENCRYPTION_SALT,
        FHIR_CLIENT_SECRET: process.env.FHIR_CLIENT_SECRET,
        SMTP_PASSWORD: process.env.SMTP_PASSWORD,
        REDIS_PASSWORD: process.env.REDIS_PASSWORD,
        TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
        TELEGRAM_BOT_URL: process.env.TELEGRAM_BOT_URL,
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      };

      let needsUpdate = false;
      const updatedSecrets: Record<string, string | undefined> = {
        ...existingSecrets,
      };

      for (const [key, value] of Object.entries(legacySecrets)) {
        if (value && existingSecrets[key] === undefined) {
          updatedSecrets[key] = value;
          needsUpdate = true;
          console.log(`➕ Added missing key to Vault: ${key}`);
        }
      }

      if (needsUpdate) {
        console.log('🔄 Syncing missing keys to Vault...');
        await axios.post(
          `${vaultUrl}/v1/secret/data/saraya`,
          {
            data: updatedSecrets,
          },
          {
            headers: { 'X-Vault-Token': vaultToken },
          },
        );
        console.log('✅ Vault successfully updated with new keys.');
      } else {
        console.log(
          '✅ HashiCorp Vault is already fully seeded. Migration skipped.',
        );
      }
      return;
    }

    if (response.status === 404) {
      console.log(
        '🔄 Fresh Vault detected. Checking for legacy environment variables to migrate...',
      );

      // Collect legacy variables to migrate
      const legacySecrets = {
        DATABASE_URL: process.env.DATABASE_URL,
        JWT_SECRET: process.env.JWT_SECRET,
        JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET,
        JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN,
        JWT_REFRESH_EXPIRES_IN: process.env.JWT_REFRESH_EXPIRES_IN,
        ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
        ENCRYPTION_SALT: process.env.ENCRYPTION_SALT,
        FHIR_CLIENT_SECRET: process.env.FHIR_CLIENT_SECRET,
        SMTP_PASSWORD: process.env.SMTP_PASSWORD,
        REDIS_PASSWORD: process.env.REDIS_PASSWORD,
        TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
        TELEGRAM_BOT_URL: process.env.TELEGRAM_BOT_URL,
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      };

      // Filter out mapped secrets to see if any exist
      const populatedSecrets = Object.fromEntries(
        Object.entries(legacySecrets).filter(
          ([, v]) => v !== undefined && v !== null && v !== '',
        ),
      );

      if (Object.keys(populatedSecrets).length === 0) {
        console.log(
          '⚠️  No legacy secrets found in environment to migrate. Continuing...',
        );
        return;
      }

      // Initialize KV Engine just in case
      try {
        await axios.post(
          `${vaultUrl}/v1/sys/mounts/secret`,
          {
            type: 'kv',
            options: { version: '2' },
          },
          { headers: { 'X-Vault-Token': vaultToken } },
        );
      } catch (e: unknown) {
        const status = axios.isAxiosError(e) ? e.response?.status : undefined;
        if (status !== 400) {
          console.log(`ℹ️ Note: KV Engine check: ${getErrorMessage(e)}`);
        }
      }

      // Push to Vault
      await axios.post(
        `${vaultUrl}/v1/secret/data/saraya`,
        {
          data: populatedSecrets,
        },
        {
          headers: { 'X-Vault-Token': vaultToken },
        },
      );

      console.log(
        '✅ BINGO! Legacy secrets successfully migrated to HashiCorp Vault!',
      );
      console.log(
        '🛡️  Your system is now enterprise-grade. Please remove sensitive keys from your .env file on the host.',
      );
    }
  } catch (error: unknown) {
    console.error(
      `❌ Migration check failed to connect to Vault: ${getErrorMessage(error)}`,
    );
  }
}

migrateToVault().catch((err) => {
  console.error('Fatal Migration Error:', err);
});
