/**
 * /api/groups – create, discover, join, leave, manage participants.
 * Sending/reading group messages uses /api/conversations/:id/messages.
 */
import { Router } from "express";
import { z } from "zod";
import * as groups from "../services/group.service.js";
import { currentUser, requireAuth } from "../middleware/auth.js";
import { groupNameSchema, idSchema, parse } from "../utils/validation.js";

export const groupRouter = Router();
groupRouter.use(requireAuth);

groupRouter.post("/", async (req, res) => {
  const body = parse(z.object({ name: groupNameSchema, memberIds: z.array(idSchema).max(200).optional() }), req.body);
  res.status(201).json({ conversation: await groups.createGroup(currentUser(req).userId, body) });
});

groupRouter.get("/", async (req, res) => {
  const { search } = parse(z.object({ search: z.string().optional() }), req.query);
  res.json({ groups: await groups.listGroups(currentUser(req).userId, search) });
});

groupRouter.patch("/:groupId", async (req, res) => {
  const id = parse(idSchema, req.params.groupId);
  const { name } = parse(z.object({ name: groupNameSchema }), req.body);
  res.json({ conversation: await groups.renameGroup(id, currentUser(req).userId, name) });
});

groupRouter.post("/:groupId/join", async (req, res) => {
  const id = parse(idSchema, req.params.groupId);
  res.json({ conversation: await groups.joinGroup(id, currentUser(req).userId) });
});

groupRouter.post("/:groupId/leave", async (req, res) => {
  const id = parse(idSchema, req.params.groupId);
  res.json(await groups.leaveGroup(id, currentUser(req).userId));
});

groupRouter.post("/:groupId/members", async (req, res) => {
  const id = parse(idSchema, req.params.groupId);
  const { userIds } = parse(z.object({ userIds: z.array(idSchema).min(1).max(200) }), req.body);
  res.json({ conversation: await groups.addMembers(id, currentUser(req).userId, userIds) });
});

groupRouter.delete("/:groupId/members/:userId", async (req, res) => {
  const id = parse(idSchema, req.params.groupId);
  const target = parse(idSchema, req.params.userId);
  res.json({ conversation: await groups.removeMember(id, currentUser(req).userId, target) });
});

groupRouter.patch("/:groupId/members/:userId", async (req, res) => {
  const id = parse(idSchema, req.params.groupId);
  const target = parse(idSchema, req.params.userId);
  const { role } = parse(z.object({ role: z.enum(["ADMIN", "MEMBER"]) }), req.body);
  res.json({ conversation: await groups.setMemberRole(id, currentUser(req).userId, target, role) });
});
