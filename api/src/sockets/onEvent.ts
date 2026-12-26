import { ackError } from './ack';
import { logger } from '../utils/logger';
import { UnauthorizedError } from '../utils/errors';
import { isActiveUser } from '../services/authz.service';
import type { AppSocket } from './index';

export type Ack = (response: unknown) => void;

/**
 * Registers a handler for a client event. Both arguments come straight from
 * the client, so neither can be trusted to have the declared shape: an
 * exception that escapes a Socket.IO listener takes the whole process down.
 * A missing payload becomes `{}`, a missing or non-function ack a no-op, and
 * every error ends up in the ack.
 */
export function onEvent(
  socket: AppSocket,
  event: string,
  handler: (payload: Record<string, unknown>, ack: Ack) => void | Promise<void>,
): void {
  socket.on(event, async (rawPayload: unknown, rawAck: unknown) => {
    const payload =
      typeof rawPayload === 'object' && rawPayload !== null ? (rawPayload as Record<string, unknown>) : {};
    const ack: Ack = typeof rawAck === 'function' ? (rawAck as Ack) : () => {};
    try {
      await handler(payload, ack);
    } catch (err) {
      logger.warn({ err, event }, 'socket event failed');
      ack(ackError(err));
    }
  });
}

/** For events that write data: an account suspended a moment ago must not get one last message in. */
export async function assertStillActive(socket: AppSocket): Promise<void> {
  if (!(await isActiveUser(socket.data.user.id))) {
    socket.disconnect(true);
    throw new UnauthorizedError('Account is no longer active');
  }
}
