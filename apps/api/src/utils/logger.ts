export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const REDACT_KEYS = new Set([
  'password',
  'passwordHash',
  'password_hash',
  'authorization',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'apiKey',
  'api_key',
  'cardNumber',
  'cvv',
  'cookie',
]);

function redact(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACT_KEYS.has(k) || REDACT_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redact(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export class Logger {
  private readonly minLevel: number;

  constructor(level = 'info') {
    this.minLevel = LEVELS[level as LogLevel] ?? LEVELS.info;
  }

  private emit(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    if (LEVELS[level] < this.minLevel) return;
    const entry = {
      ts: new Date().toISOString(),
      level,
      service: 'marketsphere-api',
      msg: message,
      ...(meta ? (redact(meta) as Record<string, unknown>) : {}),
    };
    const line = JSON.stringify(entry);
    if (level === 'error') {
      process.stderr.write(line + '\n');
    } else {
      process.stdout.write(line + '\n');
    }
  }

  debug(msg: string, meta?: Record<string, unknown>) { this.emit('debug', msg, meta); }
  info(msg: string, meta?: Record<string, unknown>) { this.emit('info', msg, meta); }
  warn(msg: string, meta?: Record<string, unknown>) { this.emit('warn', msg, meta); }
  error(msg: string, meta?: Record<string, unknown>) { this.emit('error', msg, meta); }
}

export class MetricsRegistry {
  public httpRequestsTotal = 0;
  public httpErrorsTotal = 0;
  public httpDurationMsSum = 0;
  public checkoutsTotal = 0;
  public oversellPreventedTotal = 0;
  public webhooksProcessedTotal = 0;
  public webhooksDuplicateTotal = 0;
  public webhooksRejectedTotal = 0;
  public reservationsExpiredTotal = 0;
  public aiRequestsTotal = 0;
  public aiFallbackTotal = 0;
  public readonly statusCounts = new Map<number, number>();
  private readonly startedAt = Date.now();

  recordHttp(status: number, durationMs: number): void {
    this.httpRequestsTotal += 1;
    this.httpDurationMsSum += durationMs;
    if (status >= 400) this.httpErrorsTotal += 1;
    this.statusCounts.set(status, (this.statusCounts.get(status) ?? 0) + 1);
  }

  toPrometheus(): string {
    const uptimeSeconds = Math.floor((Date.now() - this.startedAt) / 1000);
    const lines = [
      '# HELP marketsphere_uptime_seconds API process uptime in seconds',
      '# TYPE marketsphere_uptime_seconds gauge',
      `marketsphere_uptime_seconds ${uptimeSeconds}`,
      '# HELP marketsphere_http_requests_total Total HTTP requests handled',
      '# TYPE marketsphere_http_requests_total counter',
      `marketsphere_http_requests_total ${this.httpRequestsTotal}`,
      '# HELP marketsphere_http_errors_total Total HTTP 4xx/5xx responses',
      '# TYPE marketsphere_http_errors_total counter',
      `marketsphere_http_errors_total ${this.httpErrorsTotal}`,
      '# HELP marketsphere_http_request_duration_ms_sum Sum of request latencies in ms',
      '# TYPE marketsphere_http_request_duration_ms_sum counter',
      `marketsphere_http_request_duration_ms_sum ${this.httpDurationMsSum.toFixed(2)}`,
      '# HELP marketsphere_checkouts_total Total successful checkout orders created',
      '# TYPE marketsphere_checkouts_total counter',
      `marketsphere_checkouts_total ${this.checkoutsTotal}`,
      '# HELP marketsphere_oversell_prevented_total Concurrent/excess stock attempts blocked',
      '# TYPE marketsphere_oversell_prevented_total counter',
      `marketsphere_oversell_prevented_total ${this.oversellPreventedTotal}`,
      '# HELP marketsphere_webhooks_processed_total Unique verified webhooks processed',
      '# TYPE marketsphere_webhooks_processed_total counter',
      `marketsphere_webhooks_processed_total ${this.webhooksProcessedTotal}`,
      '# HELP marketsphere_webhooks_duplicate_total Duplicate webhooks safely deduplicated',
      '# TYPE marketsphere_webhooks_duplicate_total counter',
      `marketsphere_webhooks_duplicate_total ${this.webhooksDuplicateTotal}`,
      '# HELP marketsphere_webhooks_rejected_total Webhooks rejected for invalid signature',
      '# TYPE marketsphere_webhooks_rejected_total counter',
      `marketsphere_webhooks_rejected_total ${this.webhooksRejectedTotal}`,
      '# HELP marketsphere_reservations_expired_total Expired inventory reservations released',
      '# TYPE marketsphere_reservations_expired_total counter',
      `marketsphere_reservations_expired_total ${this.reservationsExpiredTotal}`,
      '# HELP marketsphere_ai_requests_total AI proxy requests',
      '# TYPE marketsphere_ai_requests_total counter',
      `marketsphere_ai_requests_total ${this.aiRequestsTotal}`,
      '# HELP marketsphere_ai_fallback_total AI requests that degraded gracefully',
      '# TYPE marketsphere_ai_fallback_total counter',
      `marketsphere_ai_fallback_total ${this.aiFallbackTotal}`,
    ];
    return lines.join('\n') + '\n';
  }
}
