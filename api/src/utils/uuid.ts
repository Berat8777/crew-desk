import { BadRequestError } from './errors';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** For input that doesn't go through express-validator, i.e. socket payloads. */
export function requireUuid(value: unknown, name: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new BadRequestError(`${name} must be a UUID`);
  }
  return value;
}
