import assert from "node:assert/strict";
import { test } from "node:test";
import { wordsFor } from "./api.ts";

test("every server error becomes one plain sentence", () => {
  assert.equal(wordsFor(0, "NETWORK"), "errNetwork");
  assert.equal(wordsFor(401, "INVALID_CREDENTIALS"), "errWrongLogin");
  assert.equal(wordsFor(409, "USERNAME_TAKEN"), "errUsernameTaken");
  assert.equal(wordsFor(400, "VALIDATION_ERROR"), "errInvalidInput");
  assert.equal(wordsFor(403, "NOT_A_MEMBER"), "errNotMember");
  assert.equal(wordsFor(403, "FORBIDDEN"), "errForbidden");
  assert.equal(wordsFor(404, "CONVERSATION_NOT_FOUND"), "errNotFound");
  assert.equal(wordsFor(401, "TOKEN_EXPIRED"), "sessionExpired");
  assert.equal(wordsFor(500, "INTERNAL"), "errServer");
});
