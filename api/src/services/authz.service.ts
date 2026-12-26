import {
  ChannelMember,
  Ticket,
  LeaveRequest,
  Message,
  MeetingParticipant,
  File,
  FileAttachment,
  User,
  Department,
} from '../models';
import { ForbiddenError, NotFoundError, UnauthorizedError } from '../utils/errors';
import { verifyAccessToken } from './token.service';
import type { AttachableType, UserRole } from '../utils/constants';
import type { AuthenticatedUser } from '../types/express';

/**
 * Resolves an access token to the user it belongs to, for both REST and
 * Socket.IO. Status and role are read from the database rather than from the
 * token, so suspending, deleting or demoting someone takes effect at once
 * instead of when their token expires.
 */
export async function authenticateToken(token: string): Promise<AuthenticatedUser> {
  const payload = verifyAccessToken(token);
  const user = await User.findByPk(payload.sub, { attributes: ['id', 'role', 'status'] });
  if (!user || user.status !== 'active') {
    throw new UnauthorizedError('Account is no longer active');
  }
  return { id: user.id, role: user.role, orgId: payload.orgId };
}

export async function isActiveUser(userId: string): Promise<boolean> {
  return (await User.count({ where: { id: userId, status: 'active' } })) > 0;
}

/** Throws if the user is not a member of the channel. Returns the membership row otherwise. */
export async function assertChannelMember(
  userId: string,
  channelId: string,
): Promise<InstanceType<typeof ChannelMember>> {
  const membership = await ChannelMember.findOne({ where: { channelId, userId } });
  if (!membership) {
    throw new ForbiddenError('You are not a member of this channel');
  }
  return membership;
}

/** Throws unless the user is a channel-level admin OR a global admin. */
export async function assertChannelAdmin(userId: string, role: UserRole, channelId: string): Promise<void> {
  if (role === 'admin') return;
  const membership = await ChannelMember.findOne({ where: { channelId, userId } });
  if (!membership || membership.channelRole !== 'admin') {
    throw new ForbiddenError('Requires channel admin or global admin');
  }
}

/** Only the sender: an edit by anyone else would put words in their mouth. */
export function assertMessageEditable(senderId: string, userId: string): void {
  if (senderId === userId) return;
  throw new ForbiddenError('Only the sender can edit this message');
}

export function assertMessageDeletable(senderId: string, userId: string, role: UserRole): void {
  if (senderId === userId || role === 'admin') return;
  throw new ForbiddenError('Only the sender or an admin can delete this message');
}

/** Title, description, priority and department. Moving and assigning cards stays open to everyone on the board. */
export function assertCanEditTicket(ticket: InstanceType<typeof Ticket>, userId: string, role: UserRole): void {
  if (role === 'admin' || ticket.createdById === userId || ticket.assignedToId === userId) return;
  throw new ForbiddenError('Only the creator, the assignee or an admin can edit this ticket');
}

/** Meetings are visible to the people invited to them and to admins. */
export async function assertCanViewMeeting(meetingId: string, userId: string, role: UserRole): Promise<void> {
  if (role === 'admin') return;
  const participant = await MeetingParticipant.findOne({ where: { meetingId, userId } });
  if (!participant) throw new ForbiddenError('You are not invited to this meeting');
}

/** Ticket close: assignee or global admin only. */
export async function assertCanCloseTicket(ticketId: string, userId: string, role: UserRole): Promise<void> {
  if (role === 'admin') return;
  const ticket = await Ticket.findByPk(ticketId);
  if (!ticket) throw new NotFoundError('Ticket not found');
  if (ticket.assignedToId !== userId) {
    throw new ForbiddenError('Only the assignee or an admin can close this ticket');
  }
}

export function assertOwnsLeaveRequestOrPrivileged(
  leaveRequest: InstanceType<typeof LeaveRequest>,
  userId: string,
  role: UserRole,
): void {
  if (leaveRequest.userId === userId || role === 'hr' || role === 'admin') return;
  throw new ForbiddenError('You do not have access to this leave request');
}

/**
 * True if `managerId` is the `Department.managerId` of the department
 * `targetUserId` belongs to. A user with no department, or whose department
 * has no manager set, has no manager — always false in that case (this is
 * also why leaveRequest.service.ts auto-skips the manager stage for those
 * requesters, see createLeaveRequest()).
 */
export async function isManagerOfUser(managerId: string, targetUserId: string): Promise<boolean> {
  const targetUser = await User.findByPk(targetUserId);
  if (!targetUser || !targetUser.departmentId) return false;
  const department = await Department.findByPk(targetUser.departmentId);
  return Boolean(department && department.managerId === managerId);
}

/** Department ids where `userId` is the manager — surfaced on the user DTO as `managedDepartmentIds` (see user.service.ts). */
export async function getManagedDepartmentIds(userId: string): Promise<string[]> {
  const departments = await Department.findAll({ where: { managerId: userId }, attributes: ['id'] });
  return departments.map((d) => d.id);
}

/**
 * Leave balance visibility (`GET /leave-requests/balance?userId=`): self,
 * hr/admin, or the manager of the target user's department. Reuses the same manager-relationship check the review
 * flow uses rather than a role check, since "manager" isn't a role.
 */
export async function assertCanViewLeaveBalance(callerId: string, role: UserRole, targetUserId: string): Promise<void> {
  if (callerId === targetUserId || role === 'hr' || role === 'admin') return;
  if (await isManagerOfUser(callerId, targetUserId)) return;
  throw new ForbiddenError('You do not have access to this leave balance');
}

/** Ticket comment edit/delete: author or global admin only (mirrors assertMessageDeletable). */
export function assertCanEditTicketComment(authorId: string, userId: string, role: UserRole): void {
  if (authorId === userId || role === 'admin') return;
  throw new ForbiddenError('Only the comment author or an admin can edit/delete this comment');
}

/** Ticket deletion: creator or global admin only (mirrors assertMessageDeletable). */
export async function assertCanDeleteTicket(ticketId: string, userId: string, role: UserRole): Promise<void> {
  if (role === 'admin') return;
  const ticket = await Ticket.findByPk(ticketId);
  if (!ticket) throw new NotFoundError('Ticket not found');
  if (ticket.createdById !== userId) {
    throw new ForbiddenError('Only the creator or an admin can delete this ticket');
  }
}

/**
 * Checks whether `userId` is allowed to create a FileAttachment linking an
 * already-uploaded file to a given resource. Ticket attachments are
 * intentionally unrestricted beyond "any authenticated user" — tickets have
 * no read-visibility restriction in this app (see ticket.service.ts).
 */
export async function assertCanAttachFile(
  userId: string,
  role: UserRole,
  attachableType: AttachableType,
  attachableId: string,
): Promise<void> {
  switch (attachableType) {
    case 'message': {
      const message = await Message.findByPk(attachableId);
      if (!message) throw new NotFoundError('Message not found');
      if (message.senderId !== userId && role !== 'admin') {
        throw new ForbiddenError('Only the message sender or an admin can attach files to this message');
      }
      return;
    }
    case 'leave_request': {
      const leaveRequest = await LeaveRequest.findByPk(attachableId);
      if (!leaveRequest) throw new NotFoundError('Leave request not found');
      assertOwnsLeaveRequestOrPrivileged(leaveRequest, userId, role);
      return;
    }
    case 'meeting': {
      const participant = await MeetingParticipant.findOne({ where: { meetingId: attachableId, userId } });
      if (!participant && role !== 'admin') {
        throw new ForbiddenError('Only meeting participants or an admin can attach files to this meeting');
      }
      return;
    }
    case 'user_avatar': {
      if (attachableId !== userId && role !== 'admin') {
        throw new ForbiddenError('You can only set your own avatar');
      }
      return;
    }
    case 'ticket':
      // No read/write visibility restriction on tickets in this app.
      return;
    default:
      throw new ForbiddenError('Unsupported attachable type');
  }
}

async function canReadAttachment(
  userId: string,
  role: UserRole,
  attachableType: AttachableType,
  attachableId: string,
): Promise<boolean> {
  switch (attachableType) {
    case 'message': {
      const message = await Message.findByPk(attachableId);
      if (!message) return false;
      const membership = await ChannelMember.findOne({ where: { channelId: message.channelId, userId } });
      return Boolean(membership);
    }
    case 'leave_request': {
      const leaveRequest = await LeaveRequest.findByPk(attachableId);
      if (!leaveRequest) return false;
      return leaveRequest.userId === userId || role === 'hr' || role === 'admin';
    }
    case 'meeting': {
      const participant = await MeetingParticipant.findOne({ where: { meetingId: attachableId, userId } });
      return Boolean(participant);
    }
    case 'ticket':
      // No read-visibility restriction on tickets in this app.
      return true;
    case 'user_avatar':
      // Avatars are visible org-wide.
      return true;
    default:
      return false;
  }
}

/**
 * Checks whether `userId` may download a file: the uploader and global
 * admins always can; otherwise access follows the resource(s) the file is
 * attached to (a file with no attachments yet is only visible to its
 * uploader/admin).
 */
export async function assertCanAccessFile(
  userId: string,
  role: UserRole,
  file: InstanceType<typeof File>,
): Promise<void> {
  if (role === 'admin' || file.uploadedById === userId) return;

  const attachments = await FileAttachment.findAll({ where: { fileId: file.id } });
  for (const attachment of attachments) {
    if (await canReadAttachment(userId, role, attachment.attachableType, attachment.attachableId)) {
      return;
    }
  }

  throw new ForbiddenError('You do not have access to this file');
}
