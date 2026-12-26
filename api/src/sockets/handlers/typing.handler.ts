import { Server } from 'socket.io';
import { onEvent } from '../onEvent';
import type { AppSocket } from '../index';

function emitTyping(socket: AppSocket, channelId: unknown, isTyping: boolean): void {
  const room = `channel:${String(channelId)}`;
  // Only members are in the room, so this is also the membership check.
  if (!socket.rooms.has(room)) return;
  // socket.to() (not io.to()) — broadcasts to the room excluding the sender.
  socket.to(room).emit('typing', { channelId, userId: socket.data.user.id, isTyping });
}

export function registerTypingHandlers(_io: Server, socket: AppSocket): void {
  onEvent(socket, 'typing:start', ({ channelId }) => emitTyping(socket, channelId, true));
  onEvent(socket, 'typing:stop', ({ channelId }) => emitTyping(socket, channelId, false));
}
