import express, { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import type { AppConfig } from './config';
import type { MarketDatabase } from './db/database';
import { Logger, MetricsRegistry } from './utils/logger';
import { createErrorHandler, requestContext } from './middleware/http';
import { createCommerceRouter } from './routes/commerce';
import { createAiRouter } from './routes/ai';
import { Errors } from './utils/errors';

export interface AppContext {
  app: express.Express;
  db: MarketDatabase;
  config: AppConfig;
  logger: Logger;
  metrics: MetricsRegistry;
}

export function createApp(db: MarketDatabase, config: AppConfig): AppContext {
  const app = express();
  const logger = new Logger(config.logLevel);
  const metrics = new MetricsRegistry();

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      origin:
        config.webOrigin === '*'
          ? true
          : [
              ...config.webOrigin.split(',').map((s) => s.trim()).filter(Boolean),
              'http://localhost:3000',
            ],
      credentials: true,
    }),
  );

  // Capture raw body for HMAC webhook verification (Assessment 08)
  app.use(
    express.json({
      limit: '4mb',
      verify: (req: Request, _res: Response, buf: Buffer) => {
        req.rawBody = buf.toString('utf8');
      },
    }),
  );

  app.use(requestContext(config.requestIdHeader, logger, metrics));

  // Rate limiting (Assessment 04)
  const apiLimiter = rateLimit({
    windowMs: config.rateLimitWindowMs,
    max: config.nodeEnv === 'test' ? 10000 : config.rateLimitMaxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      ok: false,
      error: { code: 'RATE_LIMITED', message: 'Too many requests, please retry later.' },
    },
  });
  const authLimiter = rateLimit({
    windowMs: config.rateLimitWindowMs,
    max: config.nodeEnv === 'test' ? 10000 : config.authRateLimitMax,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      ok: false,
      error: { code: 'AUTH_RATE_LIMITED', message: 'Too many auth attempts, please retry later.' },
    },
  });

  // Liveness, readiness, and Prometheus metrics
  app.get('/', (_req, res) => {
    res.json({
      ok: true,
      service: 'marketsphere-api',
      status: 'healthy',
      health: '/health',
      ready: '/ready',
      metrics: '/metrics',
      apiBase: '/api/v1',
    });
  });

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'marketsphere-api',
      status: 'healthy',
      env: config.appEnv,
      dbDriver: config.dbDriver,
      aiEnabled: config.aiEnabled,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/ready', (_req, res) => {
    const dbOk = db.ping();
    res.status(dbOk ? 200 : 503).json({
      ok: dbOk,
      service: 'marketsphere-api',
      checks: { database: dbOk ? 'up' : 'down' },
    });
  });

  app.get('/metrics', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send(metrics.toPrometheus());
  });

  // Versioned API v1
  const v1 = express.Router();
  v1.use(apiLimiter);
  v1.use(createCommerceRouter(db, config, metrics, authLimiter));
  v1.use(createAiRouter(db, config, metrics));
  app.use('/api/v1', v1);

  // 404 handler
  app.use((_req, _res, next) => {
    next(Errors.notFound('API endpoint not found', 'ROUTE_NOT_FOUND'));
  });

  app.use(createErrorHandler(logger));

  return { app, db, config, logger, metrics };
}
