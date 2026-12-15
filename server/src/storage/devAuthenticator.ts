import { UnauthorizedError, type Authenticator } from "./types.js";

/**
 * TEMPORARY login for development and tests, until Person 4's JWT login is
 * connected: the token "dev-<userId>" logs in as that user, e.g. "dev-3".
 *
 * There is no password, so anyone can log in as anyone. Replace it with
 * Person 4's verifyToken (same Authenticator interface) before the demo.
 */
export const devAuthenticator: Authenticator = {
  async verify(token: string): Promise<number> {
    const match = /^dev-([1-9]\d{0,9})$/.exec(token);
    const userId = match ? Number(match[1]) : NaN;
    if (!Number.isSafeInteger(userId) || userId > 0xffff_ffff) throw new UnauthorizedError('dev tokens look like "dev-3"');
    return userId;
  },
  nameOf: (userId) => `dev user ${userId}`,
};

/** The dev token for a user id. */
export const devToken = (userId: number): string => `dev-${userId}`;
