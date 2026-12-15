/**
 * JSON Web Tokens. After login the client receives a signed token and sends it
 * with every request (HTTP header `Authorization: Bearer <token>`, or in the
 * socket handshake). The server verifies the signature with JWT_SECRET, so it
 * knows who the user is without a database lookup or server-side session.
 */
import jwt, { type SignOptions } from "jsonwebtoken";
import { env } from "../config/env.js";
import { unauthorized } from "../utils/errors.js";

/** The identity extracted from a valid token. */
export interface AuthUser {
  userId: number;
  username: string;
}

interface TokenPayload {
  sub: string; // user id (JWT standard "subject" claim is a string)
  username: string;
}

export function signToken(user: AuthUser): string {
  const payload: TokenPayload = { sub: String(user.userId), username: user.username };
  return jwt.sign(payload, env.JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: env.JWT_EXPIRES_IN as SignOptions["expiresIn"],
  });
}

/**
 * Verifies a token and returns the user it belongs to.
 * Throws a 401 AppError if the token is missing, expired or tampered with.
 * The socket layer should call this in its connection/handshake handler.
 */
export function verifyToken(token: string | undefined | null): AuthUser {
  if (!token) throw unauthorized("Missing token");
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ["HS256"] }) as TokenPayload;
    const userId = Number(decoded.sub);
    if (!Number.isInteger(userId)) throw new Error("bad subject");
    return { userId, username: decoded.username };
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) throw unauthorized("Token expired", "TOKEN_EXPIRED");
    throw unauthorized("Invalid token", "INVALID_TOKEN");
  }
}
