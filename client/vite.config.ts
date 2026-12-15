import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The app talks to ONE address: /api (Person 4's HTTP API) and /ws (the
// WebSocket server) both go to the messaging server. In development Vite
// forwards them to it; in production the server itself serves the built app.
const server = process.env.SERVER_URL ?? "http://localhost:3000";

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // reachable from phones on the same Wi-Fi
    port: 5173,
    proxy: {
      "/api": { target: server, changeOrigin: true },
      "/ws": { target: server.replace(/^http/, "ws"), ws: true },
      // Person 1's live monitoring page and its data.
      "/dashboard": { target: server },
      "/health": { target: server },
    },
    // The shared protocol code lives outside this folder (../protocol).
    fs: { allow: [path.resolve(__dirname, "..")] },
  },
  build: { outDir: "dist", target: "es2022" },
});
