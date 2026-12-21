import crypto from 'node:crypto';

export interface AppConfig {
  nodeEnv: string;
  appEnv: string;
  apiPort: number;
  webOrigin: string;
  logLevel: string;
  requestIdHeader: string;
  dbDriver: 'sqlite' | 'postgres';
  sqliteDbPath: string;
  databaseUrl?: string;
  jobsDriver: 'local' | 'redis';
  redisUrl?: string;
  reservationTtlSeconds: number;
  reservationSweepIntervalMs: number;
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  jwtAccessTtlSeconds: number;
  jwtRefreshTtlSeconds: number;
  rateLimitWindowMs: number;
  rateLimitMaxRequests: number;
  authRateLimitMax: number;
  uploadMaxBytes: number;
  uploadStorageDir: string;
  paymentWebhookSecret: string;
  shippingWebhookSecret: string;
  aiEnabled: boolean;
  aiEngineUrl: string;
  aiInternalToken: string;
  aiTimeoutMs: number;
  activePromptVersion: string;
}

function generateDevSecret(label: string): string {
  // Ephemeral deterministic-free fallback ONLY for local/test environments.
  // Production refuses to start without explicit secrets.
  if (process.env.NODE_ENV === 'production') {
    throw new Error(`Missing required production environment secret: ${label}`);
  }
  return crypto.createHash('sha256').update(`marketsphere-local-dev-${label}`).digest('hex');
}

export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const dbDriver =
    process.env.DB_DRIVER === 'postgres' || process.env.DATABASE_URL?.startsWith('postgres')
      ? 'postgres'
      : 'sqlite';

  return {
    nodeEnv,
    appEnv: process.env.APP_ENV || (nodeEnv === 'test' ? 'test' : 'local'),
    apiPort: Number(process.env.PORT || process.env.API_PORT || 4000),
    webOrigin: process.env.WEB_ORIGIN || 'http://localhost:3000',
    logLevel: process.env.LOG_LEVEL || (nodeEnv === 'test' ? 'error' : 'info'),
    requestIdHeader: (process.env.REQUEST_ID_HEADER || 'x-request-id').toLowerCase(),
    dbDriver,
    sqliteDbPath: process.env.SQLITE_DB_PATH || './data/marketsphere.db',
    databaseUrl: process.env.DATABASE_URL,
    jobsDriver: process.env.JOBS_DRIVER === 'redis' ? 'redis' : 'local',
    redisUrl: process.env.REDIS_URL,
    reservationTtlSeconds: Number(process.env.RESERVATION_TTL_SECONDS || 900),
    reservationSweepIntervalMs: Number(process.env.RESERVATION_SWEEP_INTERVAL_MS || 15000),
    jwtAccessSecret: process.env.JWT_ACCESS_SECRET || generateDevSecret('JWT_ACCESS_SECRET'),
    jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || generateDevSecret('JWT_REFRESH_SECRET'),
    jwtAccessTtlSeconds: Number(process.env.JWT_ACCESS_TTL_SECONDS || 900),
    jwtRefreshTtlSeconds: Number(process.env.JWT_REFRESH_TTL_SECONDS || 604800),
    rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60000),
    rateLimitMaxRequests: Number(process.env.RATE_LIMIT_MAX_REQUESTS || 200),
    authRateLimitMax: Number(process.env.AUTH_RATE_LIMIT_MAX || 40),
    uploadMaxBytes: Number(process.env.UPLOAD_MAX_BYTES || 2 * 1024 * 1024),
    uploadStorageDir: process.env.UPLOAD_STORAGE_DIR || './uploads',
    paymentWebhookSecret:
      process.env.PAYMENT_WEBHOOK_SECRET || generateDevSecret('PAYMENT_WEBHOOK_SECRET'),
    shippingWebhookSecret:
      process.env.SHIPPING_WEBHOOK_SECRET || generateDevSecret('SHIPPING_WEBHOOK_SECRET'),
    aiEnabled: process.env.AI_ENABLED !== 'false',
    aiEngineUrl: (() => {
      const raw = (process.env.AI_ENGINE_URL || 'http://localhost:8000').trim();
      if (raw.startsWith('http://') || raw.startsWith('https://')) return raw.replace(/\/+$/, '');
      return `http://${raw}`.replace(/\/+$/, '');
    })(),
    aiInternalToken: process.env.AI_INTERNAL_TOKEN || generateDevSecret('AI_INTERNAL_TOKEN'),
    aiTimeoutMs: Number(process.env.AI_TIMEOUT_MS || 8000),
    activePromptVersion: process.env.ACTIVE_PROMPT_VERSION || 'v2',
  };
}
