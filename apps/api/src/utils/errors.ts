export type UserRole =
  | 'customer'
  | 'seller'
  | 'warehouse_operator'
  | 'support_agent'
  | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  tenantId: string;
  sellerId?: string | null;
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

export const Errors = {
  badRequest: (message: string, details?: unknown, code = 'BAD_REQUEST') =>
    new AppError(400, code, message, details),
  unauthorized: (message = 'Authentication required', code = 'UNAUTHORIZED') =>
    new AppError(401, code, message),
  forbidden: (message = 'You do not have permission for this action', code = 'FORBIDDEN') =>
    new AppError(403, code, message),
  notFound: (message = 'Resource not found', code = 'NOT_FOUND') =>
    new AppError(404, code, message),
  conflict: (message: string, code = 'CONFLICT', details?: unknown) =>
    new AppError(409, code, message, details),
  unprocessable: (message: string, code = 'INVALID_STATE_TRANSITION', details?: unknown) =>
    new AppError(422, code, message, details),
  tooMany: (message = 'Rate limit exceeded', code = 'RATE_LIMITED') =>
    new AppError(429, code, message),
  serviceUnavailable: (message: string, code = 'SERVICE_UNAVAILABLE') =>
    new AppError(503, code, message),
};
