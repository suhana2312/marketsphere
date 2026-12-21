import { Request, Response, NextFunction } from 'express';
import type { AppConfig } from '../config';
import { Errors, type AuthUser, type UserRole } from '../utils/errors';
import { verifyJwt } from '../utils/crypto';

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      user?: AuthUser;
      rawBody?: string;
    }
  }
}

export function createAuthMiddleware(config: AppConfig) {
  function extractToken(req: Request): string | null {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) return null;
    return auth.slice('Bearer '.length).trim();
  }

  const requireAuth = (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractToken(req);
    if (!token) return next(Errors.unauthorized('Missing Bearer access token'));
    try {
      const payload = verifyJwt(token, config.jwtAccessSecret, 'access');
      req.user = {
        id: payload.sub,
        email: payload.email,
        fullName: payload.fullName,
        role: payload.role,
        tenantId: payload.tenantId,
        sellerId: payload.sellerId ?? null,
      };
      next();
    } catch {
      next(Errors.unauthorized('Invalid or expired access token'));
    }
  };

  const optionalAuth = (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractToken(req);
    if (!token) return next();
    try {
      const payload = verifyJwt(token, config.jwtAccessSecret, 'access');
      req.user = {
        id: payload.sub,
        email: payload.email,
        fullName: payload.fullName,
        role: payload.role,
        tenantId: payload.tenantId,
        sellerId: payload.sellerId ?? null,
      };
    } catch {
      // Ignore invalid optional token; route treats caller as anonymous
    }
    next();
  };

  const requireRoles = (...allowed: UserRole[]) => {
    return (req: Request, _res: Response, next: NextFunction): void => {
      if (!req.user) return next(Errors.unauthorized());
      if (!allowed.includes(req.user.role)) {
        return next(Errors.forbidden(`Role '${req.user.role}' is not authorized for this resource`));
      }
      next();
    };
  };

  return { requireAuth, optionalAuth, requireRoles };
}
