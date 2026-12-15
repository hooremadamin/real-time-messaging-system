<p align="center"><img src="docs/brand/pulse-logo-dark.svg" alt="Pulse — You just got a Pulse!" width="320"></p>

# Pulse — real-time client-server messaging

**You just got a Pulse!** Pulse is a chat app for phones on the same Wi-Fi, talking to one laptop server.
A university project for **CSEN 503 – Introduction to Communication Networks**.

## Overview

This project aims to develop a real-time messaging platform using a client-server architecture. Multiple clients connect to a central server, exchange messages, and receive messages from other connected clients.

The project also explores communication protocols and network performance, including message delivery, latency, message size, and throughput.

## Technology Stack

### Current backend
- Node.js
- TypeScript
- Express.js
- WebSockets (`ws`)

### Planned technologies
- React
- PostgreSQL
- Prisma
- Authentication
- Automated testing
- Docker

## Current Backend Features

- Central HTTP and WebSocket server.
- Multiple simultaneous WebSocket connections.
- Client connection and disconnection handling.
- Message broadcasting to connected clients.
- Health-check endpoint.
- Basic server metrics endpoint.

## Project Structure

```text
real-time-messaging-system/
│
├── server/
│   ├── src/
│   │   └── server.ts
│   ├── package.json
│   ├── package-lock.json
│   └── tsconfig.json
│
├── .gitignore
├── package.json
└── README.md
```

## Getting Started

### Quickest way (Windows): double-click `start-pulse.bat`

It sets up everything that is missing on this computer and starts the server:

1. Installs Node.js and Docker Desktop if needed (with `winget`). After installing Docker
   Desktop, open it once, finish its setup, then double-click `start-pulse.bat` again.
2. Starts Docker Desktop and the PostgreSQL database.
3. Creates `backend/.env` with a random login secret.
4. Installs the packages, creates the database tables and the demo users, and builds the app.
5. Asks whether to let phones on the Wi-Fi connect (a Windows Firewall rule for port 3000,
   private networks only).
6. Starts the server and opens the app in the browser. Keep its window open; Ctrl+C stops it.

The first run takes a few minutes; later runs skip what is already done and start in seconds.
The steps are in [`scripts/start-pulse.ps1`](scripts/start-pulse.ps1).

### Manual setup

### Prerequisites

- Node.js, npm and Git
- Docker Desktop (runs the PostgreSQL database)

### Run the whole app (laptop + phones on the same Wi-Fi)

```bash
git clone https://github.com/hooremadamin/real-time-messaging-system.git
cd real-time-messaging-system

# 1. Database
docker compose up -d

# 2. Backend settings and tables (first time only)
cd backend
cp .env.example .env          # then put a long random value in JWT_SECRET
npm install
npx prisma generate
npx prisma migrate deploy
npx tsx scripts/seed.ts       # optional: demo users and a demo group
cd ..

# 3. Build the phone app
cd client && npm install && npm run build && cd ..

# 4. Start the server
cd server && npm install && npm run dev
```

The server prints the addresses to open:

- **Laptop:** `http://localhost:3000` (live dashboard at `/dashboard`)
- **Phones:** `http://<laptop-ip>:3000`, the "Phones" line it prints

To work on the app with instant reload, also run `npm run dev` in `client/` and
open `http://localhost:5173`. It forwards `/api` and `/ws` to the server.

To run the server without a database (messages kept in memory, dev logins
`dev-1` to `dev-4`), set `STORAGE=memory` before `npm run dev`.

### Tests

```bash
cd server && npm test          # protocol, reliability and server tests
cd server && npm run smoke:db  # end to end against the real database (server must be running)
cd client && npm test          # app logic
```

## Backend Endpoints

| Endpoint | Purpose |
|---|---|
| `/` | Server welcome response |
| `/health` | Health check |
| `/metrics` | Basic server metrics |

## Team Collaboration

The project is developed collaboratively using Git and GitHub.

- `main` is the shared stable branch.
- New features and fixes should be developed on separate branches.
- Changes should be submitted through pull requests before merging into `main`.

## Academic Context

**Course:** CSEN 503 – Introduction to Communication Networks  
**Project:** Real-Time Client-Server Messaging System  
**Team Size:** 4 students
