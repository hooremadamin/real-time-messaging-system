# Real-Time Client-Server Messaging System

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

### Prerequisites

- Node.js
- npm
- Git

### 1. Clone the repository

```bash
git clone https://github.com/hooremadamin/real-time-messaging-system.git
cd real-time-messaging-system
```

### 2. Install backend dependencies

```bash
cd server
npm install
```

### 3. Start the development server

On Windows PowerShell:

```powershell
npm.cmd run dev
```

On other terminals:

```bash
npm run dev
```

The server runs on port `3000`.

- HTTP: `http://localhost:3000`
- WebSocket: `ws://localhost:3000`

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
