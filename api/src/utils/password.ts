const MIN_LENGTH = 8;
/** bcrypt silently ignores everything after this many bytes. */
const MAX_BYTES = 72;

export const PASSWORD_RULE = `Password must be ${MIN_LENGTH} to ${MAX_BYTES} characters`;

export function isAcceptablePassword(value: unknown): boolean {
  return typeof value === 'string' && value.length >= MIN_LENGTH && Buffer.byteLength(value) <= MAX_BYTES;
}
