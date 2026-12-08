import type { MessageHandler } from "./handler.js";

/**
 * TEMPORARY handler so the transport layer can be tested end-to-end before
 * Person 2's protocols and Person 4's auth exist. Replace it, don't extend it.
 *
 *   {"type":"hello","userId":"alice"}                       -> binds this connection to "alice"
 *   {"type":"message","id":"1","to":"bob","text":"hi"}      -> forwarded unchanged to bob's devices,
 *                                                              sender gets {"type":"ack","id":"1","delivered":n}
 */
export const stubHandler: MessageHandler = ({ client, manager, payload }) => {
  if (typeof payload !== "string") return;

  let msg: any;
  try {
    msg = JSON.parse(payload);
  } catch {
    manager.send(client, JSON.stringify({ type: "error", reason: "invalid JSON" }));
    return;
  }

  if (msg?.type === "hello" && typeof msg.userId === "string") {
    manager.bindUser(client, msg.userId);
    manager.send(client, JSON.stringify({ type: "hello_ok", userId: msg.userId }));
  } else if (msg?.type === "message" && typeof msg.to === "string") {
    // Forward the ORIGINAL bytes so the text arrives exactly as typed (no re-encoding).
    const delivered = manager.sendToUser(msg.to, payload);
    manager.send(client, JSON.stringify({ type: "ack", id: msg.id ?? null, delivered }));
  } else {
    manager.send(client, JSON.stringify({ type: "error", reason: "unknown message" }));
  }
};
