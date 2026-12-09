/**
 * /api/users – find other users to chat with.
 */
import { Router } from "express";
import { z } from "zod";
import * as users from "../services/user.service.js";
import { currentUser, requireAuth } from "../middleware/auth.js";
import { idSchema, parse } from "../utils/validation.js";

export const userRouter = Router();
userRouter.use(requireAuth);

userRouter.get("/", async (req, res) => {
  const { search } = parse(z.object({ search: z.string().optional() }), req.query);
  res.json({ users: await users.searchUsers(search, currentUser(req).userId) });
});

userRouter.get("/:userId", async (req, res) => {
  res.json({ user: await users.getUser(parse(idSchema, req.params.userId)) });
});
