import type { Request } from 'express';
import type { RequestMeta } from '../services/auth.service';

/** Client details stored with each refresh token. */
export function requestMeta(req: Request): RequestMeta {
  return {
    userAgent: req.headers['user-agent'] ?? null,
    ip: req.ip ?? null,
  };
}
