import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../utils/errors';
import { newId } from '../utils/crypto';
import type { Logger, MetricsRegistry } from '../utils/logger';

export function requestContext(
  headerName: string,
  logger: Logger,
  metrics: MetricsRegistry,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.headers[headerName];
    const requestId = typeof incoming === 'string' && incoming.length > 0 && incoming.length <= 128
      ? incoming
      : newId();
    req.requestId = requestId;
    res.setHeader('x-request-id', requestId);

    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      metrics.recordHttp(res.statusCode, durationMs);
      logger.info('http_request', {
        requestId,
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        durationMs: Number(durationMs.toFixed(2)),
        userId: req.user?.id,
        role: req.user?.role,
      });
    });
    next();
  };
}

export function sendSuccess<T>(res: Response, data: T, status = 200, meta?: Record<string, unknown>) {
  return res.status(status).json({
    ok: true,
    requestId: res.req.requestId,
    data,
    ...(meta ? { meta } : {}),
  });
}

export function createErrorHandler(logger: Logger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        ok: false,
        requestId: req.requestId,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      });
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        ok: false,
        requestId: req.requestId,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request payload',
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      });
      return;
    }

    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE constraint failed')) {
      res.status(409).json({
        ok: false,
        requestId: req.requestId,
        error: { code: 'DUPLICATE_RESOURCE', message: 'A resource with the same unique key already exists' },
      });
      return;
    }

    // Never expose stack traces, SQL, or credentials to clients
    logger.error('unhandled_error', { requestId: req.requestId, path: req.originalUrl, error: msg });
    res.status(500).json({
      ok: false,
      requestId: req.requestId,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred. Quote requestId when contacting support.',
      },
    });
  };
}
