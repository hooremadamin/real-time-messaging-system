/**
 * Users: registration, login and lookup.
 */
import { prisma } from "../db/prisma.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import { signToken } from "../auth/jwt.js";
import { conflict, notFound, unauthorized } from "../utils/errors.js";
import { toUserDTO, type UserDTO } from "./dto.js";
import { Prisma } from "../generated/prisma/client.js";

export interface AuthResult {
  token: string;
  user: UserDTO;
}

/** Creates an account. `username` must already be validated/lower-cased. */
export async function register(input: {
  username: string;
  password: string;
  displayName?: string;
}): Promise<AuthResult> {
  const passwordHash = await hashPassword(input.password);
  try {
    const user = await prisma.user.create({
      data: {
        username: input.username,
        displayName: input.displayName?.trim() || input.username,
        passwordHash,
      },
    });
    return { token: signToken({ userId: user.id, username: user.username }), user: toUserDTO(user) };
  } catch (err) {
    // Unique constraint on username: someone already registered this name.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw conflict("Username is already taken", "USERNAME_TAKEN");
    }
    throw err;
  }
}

/**
 * Checks username + password. The same error is returned for "no such user"
 * and "wrong password" so attackers cannot discover which usernames exist.
 */
export async function login(input: { username: string; password: string }): Promise<AuthResult> {
  const user = await prisma.user.findUnique({ where: { username: input.username } });
  const ok = user ? await verifyPassword(input.password, user.passwordHash) : false;
  if (!user || !ok) throw unauthorized("Invalid username or password", "INVALID_CREDENTIALS");
  return { token: signToken({ userId: user.id, username: user.username }), user: toUserDTO(user) };
}

export async function getUser(userId: number): Promise<UserDTO> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound("User not found", "USER_NOT_FOUND");
  return toUserDTO(user);
}

/** Lists users (optionally filtered by username/display name) to start chats with. */
export async function searchUsers(query: string | undefined, excludeUserId: number, limit = 50): Promise<UserDTO[]> {
  const q = query?.trim();
  const users = await prisma.user.findMany({
    where: {
      id: { not: excludeUserId },
      ...(q
        ? {
            OR: [
              { username: { contains: q, mode: "insensitive" } },
              { displayName: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    orderBy: { username: "asc" },
    take: limit,
  });
  return users.map(toUserDTO);
}

/** Call from the socket layer when a user's last socket disconnects. */
export async function touchLastSeen(userId: number): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { lastSeenAt: new Date() } }).catch(() => undefined);
}
