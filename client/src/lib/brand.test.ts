import assert from "node:assert/strict";
import { test } from "node:test";
import { tabTitle, totalUnread } from "./brand.ts";

test("the tab says Pulse when nothing is unread", () => {
  assert.equal(tabTitle("en", 0), "Pulse");
  assert.equal(tabTitle("ar", 0), "نبض");
});

test("unread messages turn the tab into the signature line, with the count", () => {
  assert.equal(tabTitle("en", 3), "(3) You just got a Pulse!");
  assert.equal(tabTitle("ar", 3), "(٣) وصلتك نبضة!");
});

test("unread is added up over every chat, ignoring missing or negative counts", () => {
  assert.equal(totalUnread([{ unreadCount: 2 }, {}, { unreadCount: 1 }, { unreadCount: -4 }]), 3);
  assert.equal(totalUnread([]), 0);
});
