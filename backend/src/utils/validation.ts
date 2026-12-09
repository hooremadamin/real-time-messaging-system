/**
 * Shared zod schemas for request input. Used by both the REST routes and
 * (optionally) the socket layer, so both validate input the same way.
 */
import { z } from "zod";

export const idSchema = z.coerce.number().int().positive();

export const usernameSchema = z
  .string()
  .trim()
  .min(3, "Username must be at least 3 characters")
  .max(32, "Username must be at most 32 characters")
  .regex(/^[a-zA-Z0-9_.-]+$/, "Username may only contain letters, digits, _ . -")
  .transform((u) => u.toLowerCase());

export const passwordSchema = z
  .string()
  .min(6, "Password must be at least 6 characters")
  .max(72, "Password must be at most 72 characters"); // bcrypt only uses the first 72 bytes

export const displayNameSchema = z.string().trim().min(1).max(64);

export const groupNameSchema = z.string().trim().min(1, "Group name is required").max(100);

/** Message text is kept exactly as typed: no trimming, only a length check. */
export const messageContentSchema = z
  .string()
  .max(10_000, "Message is too long (max 10000 characters)")
  .refine((s) => s.trim().length > 0, "Message cannot be empty");

export const clientMessageIdSchema = z.string().min(1).max(64);

/** Parses `input` with `schema`; throws a ZodError (-> 400) if invalid. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  return schema.parse(input);
}
