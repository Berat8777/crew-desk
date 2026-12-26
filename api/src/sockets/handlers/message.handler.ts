import { Server } from 'socket.io';
import * as messageService from '../../services/message.service';
import { broadcastMessageRead, broadcastNewMessage } from '../broadcast';
import { ackSuccess } from '../ack';
import { assertStillActive, onEvent } from '../onEvent';
import { logger } from '../../utils/logger';
import { requireUuid } from '../../utils/uuid';
import { BadRequestError } from '../../utils/errors';
import { handleMessageForAiMention } from '../../services/ai/aiMention.service';
import type { AppSocket } from '../index';

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new BadRequestError(`${name} must be a string`);
  return value;
}

export function registerMessageHandlers(io: Server, socket: AppSocket): void {
  onEvent(socket, 'message:send', async (payload, ack) => {
    const channelId = requireUuid(payload.channelId, 'channelId');
    const replyToMessageId =
      payload.replyToMessageId == null ? undefined : requireUuid(payload.replyToMessageId, 'replyToMessageId');
    const body = optionalString(payload.body, 'body');
    const tempId = optionalString(payload.tempId, 'tempId');
    await assertStillActive(socket);

    const message = await messageService.createMessage({
      channelId,
      senderId: socket.data.user.id,
      body,
      replyToMessageId,
    });
    const dto = await messageService.toMessageDTO(message);

    broadcastNewMessage(io, dto, tempId);

    void handleMessageForAiMention(dto, socket.data.user.role).catch((err) => {
      logger.warn({ err, messageId: dto.id }, 'ai mention handling failed');
    });

    ack(ackSuccess(dto));
  });

  onEvent(socket, 'message:read', async (payload, ack) => {
    const result = await messageService.markRead(
      socket.data.user.id,
      requireUuid(payload.channelId, 'channelId'),
      requireUuid(payload.lastReadMessageId, 'lastReadMessageId'),
    );
    broadcastMessageRead(io, result);
    ack(ackSuccess(result));
  });
}
