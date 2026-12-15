import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDay, t } from "./i18n.ts";

test("English counts", () => {
  assert.equal(t("en", "members", { count: 1 }), "1 member");
  assert.equal(t("en", "members", { count: 3 }), "3 members");
  assert.equal(t("en", "waitingToSend", { count: 2 }), "2 messages waiting to send.");
});

test("Arabic counts follow Arabic plural rules and Arabic digits", () => {
  assert.equal(t("ar", "members", { count: 1 }), "عضو واحد");
  assert.equal(t("ar", "members", { count: 2 }), "عضوان");
  assert.equal(t("ar", "members", { count: 3 }), "٣ أعضاء");
  assert.equal(t("ar", "members", { count: 11 }), "١١ عضوًا");
  assert.equal(t("ar", "members", { count: 100 }), "١٠٠ عضو");
  assert.equal(t("ar", "unread", { count: 2 }), "رسالتان غير مقروءة");
});

test("every Arabic entry exists and is not left in English", () => {
  for (const key of ["appName", "send", "delivered", "offlineBanner"] as const) {
    assert.match(t("ar", key), /[؀-ۿ]/, key);
  }
});

test("Today / Yesterday headings", () => {
  const now = new Date(2026, 11, 15, 12).getTime();
  assert.equal(formatDay(new Date(2026, 11, 15, 8).getTime(), "en", now), "Today");
  assert.equal(formatDay(new Date(2026, 11, 14, 23).getTime(), "en", now), "Yesterday");
  assert.equal(formatDay(new Date(2026, 11, 14, 23).getTime(), "ar", now), "أمس");
});
