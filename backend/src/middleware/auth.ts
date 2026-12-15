/**
 * Express middleware that requires a valid JWT in `Authorization: Bearer <token>`.
 * On success the authenticated user is available as `req.user`.
 */
import type { NextFunction, Request, Response } from "express";
import { verifyToken, type AuthUser } from "../auth/jwt.js";
import { unauthorized } from "../utils/errors.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : undefined;
  req.user = verifyToken(token);
  next();
}

/** Returns the authenticated user (only call inside routes behind requireAuth). */
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
