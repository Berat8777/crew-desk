import { NextFunction, Request, Response } from 'express';
import { authenticateToken } from '../services/authz.service';
import { UnauthorizedError } from '../utils/errors';

export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    next(new UnauthorizedError('Missing or malformed Authorization header'));
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  try {
    req.user = await authenticateToken(token);
    next();
  } catch (err) {
    next(err);
  }
}
