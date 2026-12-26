import type { NextFunction, Request, Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { sendError } from '../utils/response';
import { consumeAiRateLimit } from '../services/ai/rateLimit';

/** General limiter applied to the entire /api/v1 surface. */
export const generalRateLimit = rateLimit({
  windowMs: env.rateLimit.windowMs,
  limit: env.rateLimit.max,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    sendError(res, 429, 'TOO_MANY_REQUESTS', 'Too many requests, please try again later');
  },
});

/**
 * `POST /ai/query` limiter — keyed by authenticated user id (not IP), since
 * this guards against a single account hammering the (potentially paid)
 * upstream generation provider, not credential stuffing. Deliberately NOT
 * an `express-rate-limit` instance: it shares the exact same in-memory
 * bucket (`services/ai/rateLimit.ts::consumeAiRateLimit`) that the `@ai`
 * chat-mention path uses (that path bypasses Express middleware entirely,
 * being triggered from inside message creation) — two independent limiters
 * with the same numbers would let a user get up to 2x `AI_RATE_LIMIT_MAX`
 * against the paid upstream provider by mixing both channels.
 */
export function aiQueryRateLimit(req: Request, res: Response, next: NextFunction): void {
  const userId = req.user?.id ?? ipKeyGenerator(req.ip ?? '');
  if (!consumeAiRateLimit(userId)) {
    sendError(res, 429, 'TOO_MANY_REQUESTS', 'Too many AI requests, please slow down');
    return;
  }
  next();
}

/**
 * Caps login/register attempts per IP regardless of the email, so rotating
 * emails (password spraying, mass sign-up) doesn't get around the stricter
 * per-account limiter below.
 */
export const authIpRateLimit = rateLimit({
  windowMs: env.rateLimit.authWindowMs,
  limit: env.rateLimit.authIpMax,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    sendError(res, 429, 'TOO_MANY_REQUESTS', 'Too many attempts, please try again later');
  },
});

/**
 * Token refresh, counted per session owner so that a whole office behind one
 * IP doesn't share a single budget. The token isn't verified yet at this
 * point: a forged one only fills its own bucket, and the general per-IP
 * limiter still applies.
 */
export const refreshRateLimit = rateLimit({
  windowMs: env.rateLimit.authWindowMs,
  limit: env.rateLimit.authMax,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const token: unknown = req.body?.refreshToken;
    const subject = typeof token === 'string' ? jwt.decode(token)?.sub : undefined;
    return `${ipKeyGenerator(req.ip ?? '')}:${typeof subject === 'string' ? subject : ''}`;
  },
  handler: (_req, res) => {
    sendError(res, 429, 'TOO_MANY_REQUESTS', 'Too many attempts, please try again later');
  },
});

/** Uploads are buffered in memory, so they get a tighter budget than other calls. */
export const uploadRateLimit = rateLimit({
  windowMs: env.rateLimit.windowMs,
  limit: env.rateLimit.uploadMax,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? ''),
  handler: (_req, res) => {
    sendError(res, 429, 'TOO_MANY_REQUESTS', 'Too many uploads, please slow down');
  },
});

/** Strict per-account limiter for the auth endpoints — brute-force mitigation. */
export const authRateLimit = rateLimit({
  windowMs: env.rateLimit.authWindowMs,
  limit: env.rateLimit.authMax,
  standardHeaders: true,
  legacyHeaders: false,
  // Rate-limit by IP + email (when present) so one office IP behind NAT
  // doesn't lock every employee out after a handful of login attempts.
  // ipKeyGenerator() normalizes IPv6 addresses so a single client can't
  // dodge the limit by cycling through addresses in its /64.
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase() : '';
    return `${ipKeyGenerator(req.ip ?? '')}:${email}`;
  },
  handler: (_req, res) => {
    sendError(res, 429, 'TOO_MANY_REQUESTS', 'Too many attempts, please try again later');
  },
});
