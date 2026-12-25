import { getIo } from './index';
import { logger } from '../utils/logger';

/**
 * Rooms are joined at connection time, so a permission that is revoked later
 * has to be applied to the user's live sockets as well. Best-effort: the
 * change is already saved, and nothing is connected when the socket layer
 * isn't running.
 */
function withIo(action: (io: ReturnType<typeof getIo>) => void): void {
  try {
    action(getIo());
  } catch (err) {
    logger.debug({ err }, 'skipped live socket update');
  }
}

/** Stops a removed member from receiving the channel's events. */
export function leaveChannelRoom(userId: string, channelId: string): void {
  withIo((io) => io.in(`user:${userId}`).socketsLeave(`channel:${channelId}`));
}

/** Drops every connection of a suspended or deleted user. */
export function disconnectUser(userId: string): void {
  withIo((io) => io.in(`user:${userId}`).disconnectSockets(true));
}
