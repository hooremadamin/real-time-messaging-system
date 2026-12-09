/**
 * Password hashing with bcrypt.
 * bcrypt adds a random salt to every hash and is deliberately slow
 * (cost factor BCRYPT_ROUNDS), which makes brute-forcing leaked hashes expensive.
 * The database only ever stores the hash, never the password.
 */
import bcrypt from "bcryptjs";
import { env } from "../config/env.js";

export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, env.BCRYPT_ROUNDS);
}

export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}
