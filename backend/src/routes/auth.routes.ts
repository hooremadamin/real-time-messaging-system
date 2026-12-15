/**
 * /api/auth – registration, login, current user.
 */
import { Router } from "express";
import { z } from "zod";
import * as users from "../services/user.service.js";
import { currentUser, requireAuth } from "../middleware/auth.js";
import { displayNameSchema, parse, passwordSchema, usernameSchema } from "../utils/validation.js";

export const authRouter = Router();

const RegisterBody = z.object({
  username: usernameSchema,
  password: passwordSchema,
  displayName: displayNameSchema.optional(),
});

const LoginBody = z.object({
  username: z.string().trim().min(1).transform((u) => u.toLowerCase()),
  password: z.string().min(1),
});

authRouter.post("/register", async (req, res) => {
  const body = parse(RegisterBody, req.body);
  res.status(201).json(await users.register(body));
});

authRouter.post("/login", async (req, res) => {
  const body = parse(LoginBody, req.body);
  res.json(await users.login(body));
});

authRouter.get("/me", requireAuth, async (req, res) => {
  res.json({ user: await users.getUser(currentUser(req).userId) });
});
