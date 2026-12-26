import { Server } from 'socket.io';
import { assertChannelMember } from '../../services/authz.service';
import { requireUuid } from '../../utils/uuid';
import { ackSuccess } from '../ack';
import { onEvent } from '../onEvent';
import type { AppSocket } from '../index';

export function registerChannelHandlers(_io: Server, socket: AppSocket): void {
  onEvent(socket, 'channel:join', async (payload, ack) => {
    const channelId = requireUuid(payload.channelId, 'channelId');
    await assertChannelMember(socket.data.user.id, channelId);
    await socket.join(`channel:${channelId}`);
    ack(ackSuccess({ channelId }));
  });

  onEvent(socket, 'channel:leave', async ({ channelId }, ack) => {
    await socket.leave(`channel:${String(channelId)}`);
    ack(ackSuccess({ channelId }));
  });
}
