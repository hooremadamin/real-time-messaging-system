/**
 * Server-side monitoring statistics.
 *
 * Tracks cumulative counters, a short sliding window for rates
 * (messages/s and bytes/s) and recent ping round-trip samples (latency).
 */

const WINDOW_SECONDS = 5; // rates are averaged over the last 5 seconds
const MAX_RTT_SAMPLES = 200;

interface Bucket {
  messagesIn: number;
  messagesOut: number;
  bytesIn: number;
  bytesOut: number;
}

export interface MetricsSnapshot {
  activeConnections: number;
  peakConnections: number;
  totalConnectionsEver: number;
  totalDisconnects: number;
  messagesReceived: number;
  messagesTransmitted: number;
  bytesReceived: number;
  bytesTransmitted: number;
  /** Messages received from clients per second (last 5 s). */
  inRatePerSec: number;
  /** Messages the server transmitted to clients per second (last 5 s). */
  outRatePerSec: number;
  bytesInPerSec: number;
  bytesOutPerSec: number;
  /** Average / p95 / max server<->client ping round-trip time over recent samples. */
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  maxLatencyMs: number | null;
  uptimeSeconds: number;
}

export class Metrics {
  private readonly startedAt = Date.now();
  private readonly buckets = new Map<number, Bucket>();
  private readonly rttSamples: number[] = [];

  private peak = 0;
  private connectionsEver = 0;
  private disconnects = 0;
  private msgIn = 0;
  private msgOut = 0;
  private bytesIn = 0;
  private bytesOut = 0;

  private bucket(now = Date.now()): Bucket {
    const second = Math.floor(now / 1000);
    let b = this.buckets.get(second);
    if (!b) {
      b = { messagesIn: 0, messagesOut: 0, bytesIn: 0, bytesOut: 0 };
      this.buckets.set(second, b);
      for (const key of this.buckets.keys()) {
        if (key < second - WINDOW_SECONDS) this.buckets.delete(key);
      }
    }
    return b;
  }

  recordConnect(activeNow: number): void {
    this.connectionsEver++;
    this.peak = Math.max(this.peak, activeNow);
  }

  recordDisconnect(): void {
    this.disconnects++;
  }

  /** A message arrived from a client. */
  recordIncoming(bytes: number): void {
    this.msgIn++;
    this.bytesIn += bytes;
    const b = this.bucket();
    b.messagesIn++;
    b.bytesIn += bytes;
  }

  /** The server sent a message to a client. */
  recordOutgoing(bytes: number): void {
    this.msgOut++;
    this.bytesOut += bytes;
    const b = this.bucket();
    b.messagesOut++;
    b.bytesOut += bytes;
  }

  recordRtt(ms: number): void {
    this.rttSamples.push(ms);
    if (this.rttSamples.length > MAX_RTT_SAMPLES) this.rttSamples.shift();
  }

  snapshot(activeConnections: number): MetricsSnapshot {
    this.bucket(); // prune stale seconds
    const nowSecond = Math.floor(Date.now() / 1000);
    const sum = { in: 0, out: 0, bytesIn: 0, bytesOut: 0 };
    for (const [second, b] of this.buckets) {
      if (second >= nowSecond - WINDOW_SECONDS + 1) {
        sum.in += b.messagesIn;
        sum.out += b.messagesOut;
        sum.bytesIn += b.bytesIn;
        sum.bytesOut += b.bytesOut;
      }
    }
    const sorted = [...this.rttSamples].sort((a, b) => a - b);
    const avg = sorted.length ? sorted.reduce((s, v) => s + v, 0) / sorted.length : null;
    const round = (n: number | null, d = 2) => (n === null ? null : Number(n.toFixed(d)));

    return {
      activeConnections,
      peakConnections: this.peak,
      totalConnectionsEver: this.connectionsEver,
      totalDisconnects: this.disconnects,
      messagesReceived: this.msgIn,
      messagesTransmitted: this.msgOut,
      bytesReceived: this.bytesIn,
      bytesTransmitted: this.bytesOut,
      inRatePerSec: round(sum.in / WINDOW_SECONDS) ?? 0,
      outRatePerSec: round(sum.out / WINDOW_SECONDS) ?? 0,
      bytesInPerSec: Math.round(sum.bytesIn / WINDOW_SECONDS),
      bytesOutPerSec: Math.round(sum.bytesOut / WINDOW_SECONDS),
      avgLatencyMs: round(avg),
      p95LatencyMs: sorted.length ? round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]) : null,
      maxLatencyMs: sorted.length ? round(sorted[sorted.length - 1]) : null,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
    };
  }
}
