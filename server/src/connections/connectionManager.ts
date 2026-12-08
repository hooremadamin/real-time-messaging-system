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

}