//central configuration, every value can be overridden with an environment variable, so the same code can run on a laptop,in tests and on demo day
const num = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return value !== undefined && Number.isFinite(parsed) ? parsed : fallback;
};

export interface ServerConfig {
  port: number;
  /** How often the server pings every client (ms). A dead client is dropped after at most 2 intervals. */
  heartbeatMs: number;
  /** Largest WebSocket frame accepted (bytes). Protects the server from oversized messages. */
  maxPayloadBytes: number;
}

export const defaultConfig: ServerConfig = {
  port: num(process.env.PORT, 3000),
  heartbeatMs: num(process.env.HEARTBEAT_MS, 4000), // worst case detection = 8 s (< 10 s rubric limit)
  maxPayloadBytes: num(process.env.MAX_PAYLOAD_BYTES, 1024 * 1024),
};
