/**
 * Group chats: create, discover, join, leave and manage participants.
 *
 * Roles and permissions:
 *   action                         OWNER  ADMIN  MEMBER
 *   send / read messages             ✓      ✓      ✓
 *   rename group                     ✓      ✓      -
 *   add members                      ✓      ✓      -
 *   remove a MEMBER                  ✓      ✓      -
 *   remove an ADMIN                  ✓      -      -
 *   promote / demote (ADMIN<->MEMBER)✓      -      -
 *   leave                            ✓*     ✓      ✓
 * (*) when the owner leaves, ownership passes to the longest-standing admin,
 *     or else the longest-standing member. When the last member leaves, the
 *     group and its messages are deleted.
 */
import { prisma } from "../db/prisma.js";
import { chatEvents } from "../realtime/events.js";
import { badRequest, forbidden, notFound } from "../utils/errors.js";
import { assertMember, getMemberIds, loadConversation } from "./conversation.service.js";
import { membersInclude, toConversationDTO, toMemberDTO, type ConversationDTO } from "./dto.js";
import type { MemberRole } from "../generated/prisma/client.js";

const MANAGERS: MemberRole[] = ["OWNER", "ADMIN"];

/** Loads a membership and checks it belongs to a GROUP conversation. */
async function assertGroupMember(groupId: number, userId: number) {
  const membership = await assertMember(groupId, userId);
  if (membership.conversation.type !== "GROUP") throw badRequest("This conversation is not a group", "NOT_A_GROUP");
  return membership;
}

async function assertUsersExist(userIds: number[]): Promise<void> {
  const found = await prisma.user.count({ where: { id: { in: userIds } } });
  if (found !== userIds.length) throw notFound("One or more users do not exist", "USER_NOT_FOUND");
}

async function emitUpdated(groupId: number): Promise<ConversationDTO> {
  const conversation = await loadConversation(groupId);
  chatEvents.emit("conversation:updated", {
    conversation,
    recipientIds: conversation.members.map((m) => m.userId),
  });
  return conversation;
}

/** Creates a group. The creator becomes OWNER; `memberIds` become MEMBERs. */
export async function createGroup(creatorId: number, input: { name: string; memberIds?: number[] }) {
  const memberIds = [...new Set(input.memberIds ?? [])].filter((id) => id !== creatorId);
  if (memberIds.length) await assertUsersExist(memberIds);

  const created = await prisma.conversation.create({
    data: {
      type: "GROUP",
      name: input.name,
      createdById: creatorId,
      members: {
        create: [{ userId: creatorId, role: "OWNER" }, ...memberIds.map((userId) => ({ userId, role: "MEMBER" as const }))],
      },
    },
    include: membersInclude,
  });
  const conversation = toConversationDTO(created);
  chatEvents.emit("conversation:created", { conversation, recipientIds: [creatorId, ...memberIds] });
  return conversation;
}

export interface GroupListItem {
  id: number;
  name: string | null;
  memberCount: number;
  isMember: boolean;
  createdAt: string;
}

/** All groups (optionally filtered by name), so users can find one to join. */
export async function listGroups(userId: number, search?: string): Promise<GroupListItem[]> {
  const q = search?.trim();
  const groups = await prisma.conversation.findMany({
    where: { type: "GROUP", ...(q ? { name: { contains: q, mode: "insensitive" } } : {}) },
    include: {
      _count: { select: { members: true } },
      members: { where: { userId }, select: { userId: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    memberCount: g._count.members,
    isMember: g.members.length > 0,
    createdAt: g.createdAt.toISOString(),
  }));
}

/** The current user joins a group by id. Joining twice is harmless. */
export async function joinGroup(groupId: number, userId: number): Promise<ConversationDTO> {
  const group = await prisma.conversation.findUnique({ where: { id: groupId }, select: { type: true } });
  if (!group || group.type !== "GROUP") throw notFound("Group not found", "GROUP_NOT_FOUND");

  const existing = await prisma.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId: groupId, userId } },
  });
  if (existing) return loadConversation(groupId);

  // New members start their delivery cursor at the current newest message, so
  // offline sync does not flood them with the group's old history. They can
  // still scroll back through it with the history endpoint.
  const newest = await prisma.message.findFirst({ where: { conversationId: groupId }, orderBy: { id: "desc" } });
  const member = await prisma.conversationMember.create({
    data: { conversationId: groupId, userId, role: "MEMBER", lastDeliveredMessageId: newest?.id ?? 0 },
    include: { user: { select: { id: true, username: true, displayName: true } } },
  });

  chatEvents.emit("conversation:members-added", { conversationId: groupId, members: [toMemberDTO(member)], addedBy: userId });
  const conversation = await emitUpdated(groupId);
  chatEvents.emit("conversation:created", { conversation, recipientIds: [userId] });
  return conversation;
}

/** The current user leaves a group (ownership is handed over if needed). */
export async function leaveGroup(groupId: number, userId: number): Promise<{ deleted: boolean }> {
  const membership = await assertGroupMember(groupId, userId);

  const result = await prisma.$transaction(async (tx) => {
    await tx.conversationMember.delete({ where: { conversationId_userId: { conversationId: groupId, userId } } });

    const remaining = await tx.conversationMember.findMany({
      where: { conversationId: groupId },
      orderBy: { joinedAt: "asc" },
    });
    if (remaining.length === 0) {
      await tx.conversation.delete({ where: { id: groupId } });
      return { deleted: true };
    }
    if (membership.role === "OWNER") {
      const heir = remaining.find((m) => m.role === "ADMIN") ?? remaining[0]!;
      await tx.conversationMember.update({
        where: { conversationId_userId: { conversationId: groupId, userId: heir.userId } },
        data: { role: "OWNER" },
      });
    }
    return { deleted: false };
  });

  chatEvents.emit("conversation:members-removed", { conversationId: groupId, removedUserIds: [userId], removedBy: userId });
  if (!result.deleted) await emitUpdated(groupId);
  return result;
}

/** OWNER/ADMIN adds users to a group. Users already in it are skipped. */
export async function addMembers(groupId: number, actorId: number, userIds: number[]): Promise<ConversationDTO> {
  const actor = await assertGroupMember(groupId, actorId);
  if (!MANAGERS.includes(actor.role)) throw forbidden("Only the owner or admins can add members");

  const ids = [...new Set(userIds)];
  await assertUsersExist(ids);
  const already = new Set(await getMemberIds(groupId));
  const toAdd = ids.filter((id) => !already.has(id));
  if (toAdd.length === 0) return loadConversation(groupId);

  const newest = await prisma.message.findFirst({ where: { conversationId: groupId }, orderBy: { id: "desc" } });
  await prisma.conversationMember.createMany({
    data: toAdd.map((userId) => ({ conversationId: groupId, userId, role: "MEMBER" as const, lastDeliveredMessageId: newest?.id ?? 0 })),
    skipDuplicates: true,
  });

  const conversation = await emitUpdated(groupId);
  chatEvents.emit("conversation:members-added", {
    conversationId: groupId,
    members: conversation.members.filter((m) => toAdd.includes(m.userId)),
    addedBy: actorId,
  });
  chatEvents.emit("conversation:created", { conversation, recipientIds: toAdd });
  return conversation;
}

/** OWNER/ADMIN removes someone. Admins can only remove regular members; nobody can remove the owner. */
export async function removeMember(groupId: number, actorId: number, targetUserId: number): Promise<ConversationDTO> {
  if (targetUserId === actorId) throw badRequest("Use the leave endpoint to leave a group", "USE_LEAVE");
  const actor = await assertGroupMember(groupId, actorId);
  if (!MANAGERS.includes(actor.role)) throw forbidden("Only the owner or admins can remove members");

  const target = await prisma.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId: groupId, userId: targetUserId } },
  });
  if (!target) throw notFound("That user is not in this group", "NOT_A_MEMBER");
  if (target.role === "OWNER") throw forbidden("The owner cannot be removed");
  if (target.role === "ADMIN" && actor.role !== "OWNER") throw forbidden("Only the owner can remove an admin");

  await prisma.conversationMember.delete({ where: { conversationId_userId: { conversationId: groupId, userId: targetUserId } } });
  chatEvents.emit("conversation:members-removed", { conversationId: groupId, removedUserIds: [targetUserId], removedBy: actorId });
  return emitUpdated(groupId);
}

/** OWNER promotes a member to ADMIN or demotes an admin to MEMBER. */
export async function setMemberRole(
  groupId: number,
  actorId: number,
  targetUserId: number,
  role: "ADMIN" | "MEMBER",
): Promise<ConversationDTO> {
  const actor = await assertGroupMember(groupId, actorId);
  if (actor.role !== "OWNER") throw forbidden("Only the owner can change roles");
  if (targetUserId === actorId) throw badRequest("The owner cannot change their own role");

  const updated = await prisma.conversationMember.updateMany({
    where: { conversationId: groupId, userId: targetUserId },
    data: { role },
  });
  if (updated.count === 0) throw notFound("That user is not in this group", "NOT_A_MEMBER");
  return emitUpdated(groupId);
}

/** OWNER/ADMIN renames the group. */
export async function renameGroup(groupId: number, actorId: number, name: string): Promise<ConversationDTO> {
  const actor = await assertGroupMember(groupId, actorId);
  if (!MANAGERS.includes(actor.role)) throw forbidden("Only the owner or admins can rename the group");
  await prisma.conversation.update({ where: { id: groupId }, data: { name } });
  return emitUpdated(groupId);
}
