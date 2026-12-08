import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { Metrics } from "../monitoring/metrics.js";

/**one live websocket connection (one browser tab/phone) */
export interface Client {
    id: string;
    socket: WebSocket;
    remoteAddress: string;
    connectionAt: number;
    /** set once the client indentifies themselves (stub: "hello" message, final: JWT from person 4)*/
    userId?: string;
    isAlive: boolean;
    lastPingAt: number;
    rttMs: number | null;
}

export type Payload = string | Buffer;

/**
 * Owns every open connection:
 *  - registry (by connection id and by user id; a user may have several devices),
 *  - safe sending (never throws, always counted in the metrics),
 *  - heartbeat that detects silently-dead connections (airplane mode, Wi-Fi drop).
 */

export class ConnectionManager {
    private readonly clients = new Map<string, Client>();
    private readonly byUser = new Map<string, Set<string>>();
    private heartbeatTimer?: NodeJS.Timeout;

    constructor(private readonly metrics: Metrics) {}

    get activeCount(): number {
        return this.clients.size;
    }

    list(): Client[] {
        return [...this.clients.values()];
    }

    register(socket: WebSocket, remoteAddress: string): Client {
        const client: Client = {
            id: randomUUID(),
            socket,
            remoteAddress,
            connectedAt: Date.now(),
            isAlive: true,
            lastPingAt: 0,
            rttMs: null,
        };
        this.clients.set(client.id, client);
        this.metrics.recordConnect(this.clients.size);
        console.log(`[+] ${client.id.slice(0, 8)} connected from ${remoteAddress} (active: ${this.clients.size})`);
        return client;
    }

    /** Idempotent: safe to call from both the "close" and "error" paths. */
    unregister(client: Client): void {
        if(!this.clients.delete(client.id)) return;
        if (client.userId) {
            const set = this.byUser.get(client.userId);
            set?.delete(client.id);
            if(set?.size === 0) this.byUser.delete(client.userId);
        }
        this.metrics.recordDisconnect();
        console.log(`[-] ${client.id.slice(0, 8)} disconnected (active: ${this.clients.size})`);
    }

    /**line70 Associate a connection with a user so messages can be routed to that user's devices. */
    bindUser(client: Client, userId: string): void {
        if (client.userId) this.byUser.get(client.userId)?.delete(client.id);
        client.userId = userId;
        if(!this.byUser.has(userId)) this.byUser.set(userId, new Set());
        this.byUser.get(userId)!.add(client.id);
    }

    isUserOnline(userId: string): boolean {
        return (this.byUser.get(userId)?.size ?? 0) > 0;
    }
    /** Send to one connection. Returns false instead of throwing if the socket is gone. */
    send(client: Client, payload: Payload): boolean {
        if (client.socket.readyState !== WebSocket.OPEN) return false;
        try {
            client.socket.send(payload);
            this.metrics.recordOutgoing(Buffer.byteLength(payload));
            return true;
        } catch (error){
            console.error(`send failed to ${client.id.slice(0, 8)}:`, (error as Error).message);
            return false;
        }
    }
    /** Send to every device of a user. Returns how many devices received it. */
    sendToUser(userId: string, payload: Payload): number {
        let delivered = 0;
        for (const id of this.byUser.get(userId) ?? []){
            const client = this.clients.get(id);
            if (client && this.send(client, payload)) delivered++;
        }
        return delivered;
    }
    broadcast(payload: Payload, exceptId?: string): number {
        let delivered = 0;
        for (const client of this.clients.values()) {
            if (client.id !== exceptId && this.send(client, payload)) delivered++;
        }
        return delivered;
    }
    onPong(client: Client): void {
    client.isAlive = true;
    client.rttMs = Date.now() - client.lastPingAt;
    this.metrics.recordRtt(client.rttMs);
    }
  /**
   * Every `intervalMs` ping all clients. A client that did not answer the previous
   * ping is terminated, so a phone that vanished (airplane mode) disappears from the
   * active-connection count within 2 * intervalMs.
   */
  startHeartbeat(intervalMs: number): void {
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients.values()) {
        if (!client.isAlive) {
          console.log(`[!] ${client.id.slice(0, 8)} missed heartbeat, terminating`);
          client.socket.terminate(); // triggers "close" -> unregister
          this.unregister(client);
          continue;
        }
        client.isAlive = false;
        client.lastPingAt = Date.now();
        try {
          client.socket.ping();
        } catch {
          client.socket.terminate();
        }
      }
    }, intervalMs);
    this.heartbeatTimer.unref();
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
  }

  closeAll(): void {
    for (const client of this.clients.values()) client.socket.close(1001, "server shutting down");
  }

}