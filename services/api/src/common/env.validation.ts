export interface EnvConfig {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  DATABASE_URL?: string;
  REDIS_URL?: string;
  JWT_SECRET?: string;
  BOT_TOKEN?: string;
  BOT_USERNAME?: string;
  BOT_MODE?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  WEBAPP_URL?: string;
  CORS_ORIGINS?: string;
  GOOGLE_CLIENT_ID?: string;
  ADMIN_TELEGRAM_IDS?: string;
  JWT_ACCESS_TTL_SECONDS: number;
  JWT_REFRESH_TTL_DAYS: number;
  TELEGRAM_AUTH_MAX_AGE_SECONDS: number;
  /** Beta access seed defaults (DB row wins once created). 0 = unlimited. */
  BETA_MAX_USERS: number;
  BETA_INVITE_ONLY: boolean;
  /** 'on' forces maintenance mode regardless of the DB row. */
  MAINTENANCE_MODE?: string;
  /** 'true' mounts Swagger UI at /docs. Default OFF everywhere (QA-34). */
  ENABLE_SWAGGER?: string;
}

/** Safe env loading: validates shape, never logs secret values. */
export function validateEnv(raw: Record<string, unknown>): EnvConfig {
  const nodeEnv = String(raw.NODE_ENV ?? 'development');
  if (!['development', 'test', 'production'].includes(nodeEnv)) {
    throw new Error(`Invalid NODE_ENV: ${nodeEnv}`);
  }
  const port = Number(raw.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid PORT: must be an integer between 1 and 65535');
  }
  if (nodeEnv === 'production') {
    for (const key of ['DATABASE_URL', 'JWT_SECRET'] as const) {
      if (!raw[key]) throw new Error(`Missing required env in production: ${key}`);
    }
  }
  const optional = (k: string) => (raw[k] ? String(raw[k]) : undefined);
  const positiveInt = (k: string, fallback: number) => {
    const v = Number(raw[k] ?? fallback);
    if (!Number.isInteger(v) || v <= 0) throw new Error(`Invalid ${k}: must be a positive integer`);
    return v;
  };
  return {
    NODE_ENV: nodeEnv as EnvConfig['NODE_ENV'],
    PORT: port,
    DATABASE_URL: optional('DATABASE_URL'),
    REDIS_URL: optional('REDIS_URL'),
    JWT_SECRET: optional('JWT_SECRET'),
    BOT_TOKEN: optional('BOT_TOKEN'),
    BOT_USERNAME: optional('BOT_USERNAME'),
    BOT_MODE: optional('BOT_MODE'),
    TELEGRAM_WEBHOOK_SECRET: optional('TELEGRAM_WEBHOOK_SECRET'),
    WEBAPP_URL: optional('WEBAPP_URL'),
    CORS_ORIGINS: optional('CORS_ORIGINS'),
    GOOGLE_CLIENT_ID: optional('GOOGLE_CLIENT_ID'),
    ADMIN_TELEGRAM_IDS: optional('ADMIN_TELEGRAM_IDS'),
    JWT_ACCESS_TTL_SECONDS: positiveInt('JWT_ACCESS_TTL_SECONDS', 900),
    JWT_REFRESH_TTL_DAYS: positiveInt('JWT_REFRESH_TTL_DAYS', 30),
    TELEGRAM_AUTH_MAX_AGE_SECONDS: positiveInt('TELEGRAM_AUTH_MAX_AGE_SECONDS', 86400),
    BETA_MAX_USERS: (() => {
      const v = Number(raw.BETA_MAX_USERS ?? 0);
      if (!Number.isInteger(v) || v < 0) {
        throw new Error('Invalid BETA_MAX_USERS: must be a non-negative integer (0 = unlimited)');
      }
      return v;
    })(),
    MAINTENANCE_MODE: optional('MAINTENANCE_MODE'),
    ENABLE_SWAGGER: optional('ENABLE_SWAGGER'),
    BETA_INVITE_ONLY: ['true', '1', 'yes'].includes(
      String(raw.BETA_INVITE_ONLY ?? '')
        .trim()
        .toLowerCase(),
    ),
  };
}
