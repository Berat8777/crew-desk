import { getIo } from './index';
import { logger } from '../utils/logger';
import type { UserRole } from '../utils/constants';

/**
 * Rooms are joined at connection time, so access that is granted or revoked
 * later has to be applied to the user's live sockets as well. Best-effort: the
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

/** Lets new members receive the channel's events without reconnecting. */
export function joinChannelRoom(userIds: string[], channelId: string): void {
  withIo((io) => io.in(userIds.map((id) => `user:${id}`)).socketsJoin(`channel:${channelId}`));
}

/** Stops a removed member from receiving the channel's events. */
export function leaveChannelRoom(userId: string, channelId: string): void {
  withIo((io) => io.in(`user:${userId}`).socketsLeave(`channel:${channelId}`));
}

/** Applies a role change to connections that are already open. */
export function updateUserRole(userId: string, role: UserRole): void {
  withIo((io) => {
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.user?.id === userId) socket.data.user.role = role;
    }
  });
}

/** Drops every connection of a suspended or deleted user. */
export function disconnectUser(userId: string): void {
  withIo((io) => io.in(`user:${userId}`).disconnectSockets(true));
}
