# ⬡ NexMeet — Real-Time Collaboration App

A production-grade video conferencing and collaboration platform built with **WebRTC**, **Socket.io**, and **Node.js**.

---

## ✨ Features

| Feature | Technology |
|---|---|
| **Multi-user Video Calling** | WebRTC (peer-to-peer mesh) |
| **Screen Sharing** | `getDisplayMedia()` API |
| **File Sharing** | Multer (server) + DataChannel (P2P) |
| **Interactive Whiteboard** | HTML5 Canvas + BroadcastChannel sync |
| **Real-time Chat** | Socket.io + WebRTC DataChannel |
| **User Authentication** | JWT (HS256) + bcrypt password hashing |
| **Data Encryption** | AES-GCM (Web Crypto API) + TLS in transit |
| **Rate Limiting** | express-rate-limit |
| **Security Headers** | helmet.js |

---

## 🗂️ Project Structure

```
nexmeet/
├── index.html        # Main SPA entry point
├── styles.css        # All UI styles (CSS variables, dark theme)
├── app.js            # Frontend: WebRTC, signaling, whiteboard, UI
├── server.js         # Backend: Express + Socket.io server
├── package.json      # Node.js dependencies
└── uploads/          # Server-side file storage (auto-created)
```

---

## 🚀 Quick Start

### Option A — Frontend Only (Demo Mode)
Open `index.html` directly in a browser.  
Signaling uses the **BroadcastChannel API** — open multiple tabs of the same file to simulate a multi-user call.

```bash
# Or serve with a local server:
npx serve . -p 8080
# Open http://localhost:8080 in multiple tabs
```

### Option B — Full Stack (Production Mode)

**Prerequisites:** Node.js 18+

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
export JWT_SECRET="your-super-secret-key-here"
export PORT=3000
export CLIENT_ORIGIN="http://localhost:8080"

# 3. Start the server
npm start

# 4. Open http://localhost:3000
```

**Development (with auto-reload):**
```bash
npm run dev
```

---

## 🏗️ Architecture

### WebRTC Mesh Topology
```
                    ┌─────────────┐
         ┌──────────│  Signaling  │──────────┐
         │          │  Server     │          │
         │          └─────────────┘          │
         │                                   │
    ┌────▼────┐    Direct P2P    ┌────────────▼───┐
    │ Peer A  │◄────────────────►│    Peer B      │
    └─────────┘                  └────────────────┘
         │                                   │
         └──────────────┬────────────────────┘
                        │
                   ┌────▼────┐
                   │ Peer C  │
                   └─────────┘
```

### Connection Flow
```
1. User authenticates  →  JWT issued
2. User creates/joins room  →  Socket.io room join
3. Server notifies existing peers  →  "peer-joined" event
4. Peers exchange SDP Offer/Answer  →  via Socket.io relay
5. ICE candidates exchanged  →  via Socket.io relay
6. Direct P2P connection established  →  WebRTC DataChannel + MediaStream
7. Data flows directly peer-to-peer  →  encrypted via DTLS/SRTP
```

### Security Model
- **Authentication**: JWT tokens with 24-hour expiry
- **Passwords**: bcrypt with cost factor 12
- **Transport**: All signaling over TLS (WSS in production)
- **Media**: WebRTC enforces DTLS-SRTP (mandatory encryption)
- **Data channels**: DTLS encrypted end-to-end
- **Demo crypto**: AES-GCM via Web Crypto API for additional message encryption
- **File uploads**: Extension allowlist, 50MB limit, path traversal protection
- **Rate limiting**: Auth endpoints (20 req/15min), API (100 req/min)
- **Headers**: helmet.js security headers

---

## 🔌 API Reference

### REST Endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/auth/register` | None | Create account |
| POST | `/api/auth/login` | None | Sign in |
| POST | `/api/auth/verify` | JWT | Verify token |
| POST | `/api/rooms` | JWT | Create room |
| GET | `/api/rooms/:id` | JWT | Room info |
| POST | `/api/upload` | JWT | Upload file |
| GET | `/api/files/:filename` | JWT | Download file |
| GET | `/api/health` | None | Server health |

### Socket.io Events

**Client → Server:**
| Event | Payload | Description |
|---|---|---|
| `join-room` | `{ roomId }` | Join a meeting room |
| `offer` | `{ to, sdp }` | Send WebRTC offer |
| `answer` | `{ to, sdp }` | Send WebRTC answer |
| `ice-candidate` | `{ to, candidate }` | ICE candidate |
| `chat-message` | `{ roomId, text }` | Send chat |
| `whiteboard-data` | `{ roomId, data }` | Whiteboard sync |
| `file-shared` | `{ roomId, fileInfo }` | File notification |
| `leave-room` | `{ roomId }` | Leave room |

**Server → Client:**
| Event | Payload | Description |
|---|---|---|
| `room-joined` | `{ roomId, participants }` | Joined successfully |
| `peer-joined` | `{ peerId, user }` | New peer arrived |
| `peer-left` | `{ peerId }` | Peer disconnected |
| `offer` | `{ from, sdp, user }` | Incoming offer |
| `answer` | `{ from, sdp }` | Incoming answer |
| `ice-candidate` | `{ from, candidate }` | Incoming ICE |
| `chat-message` | `{ from, text, timestamp }` | Incoming message |
| `whiteboard-data` | `{ from, data }` | Whiteboard update |
| `file-shared` | `{ from, fileInfo }` | File shared |

---

## 🌐 Production Deployment

### Environment Variables
```bash
PORT=3000
JWT_SECRET=<random 256-bit hex>
CLIENT_ORIGIN=https://yourdomain.com
NODE_ENV=production
```

### Nginx Reverse Proxy
```nginx
server {
    listen 443 ssl;
    server_name yourdomain.com;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

### TURN Server (Required for production)
WebRTC P2P fails behind symmetric NATs without TURN. Use [coturn](https://github.com/coturn/coturn):

```bash
# Install coturn
apt install coturn

# Add to server.js ICE_SERVERS:
{
  urls: 'turn:your-turn-server.com:3478',
  username: 'your-username',
  credential: 'your-password'
}
```

### Scaling
For multiple server instances, replace:
- `BroadcastChannel` → Socket.io with Redis adapter (`@socket.io/redis-adapter`)
- In-memory `Map` stores → Redis or PostgreSQL
- Local file storage → AWS S3 or Cloudflare R2

```bash
# Add Redis adapter
npm install @socket.io/redis-adapter ioredis

# In server.js
const { createAdapter } = require('@socket.io/redis-adapter');
const { createClient } = require('ioredis');
const pub = createClient({ host: 'redis' });
const sub = pub.duplicate();
io.adapter(createAdapter(pub, sub));
```

---

## 🧪 Testing Multi-User

1. Open `http://localhost:3000` in **Chrome Tab 1**
2. Register/login as `user1`
3. Click **"Start Meeting"** → copy the Room ID
4. Open `http://localhost:3000` in **Chrome Tab 2** (or different browser)
5. Register/login as `user2`
6. Paste Room ID → click **"Join"**
7. Both peers connect via WebRTC ✅

---

## 📦 Dependencies

| Package | Version | Purpose |
|---|---|---|
| express | ^4.18 | HTTP server & REST API |
| socket.io | ^4.6 | Real-time signaling |
| jsonwebtoken | ^9.0 | JWT auth |
| bcryptjs | ^2.4 | Password hashing |
| multer | ^1.4 | File uploads |
| helmet | ^7.1 | Security headers |
| express-rate-limit | ^7.1 | Rate limiting |
| cors | ^2.8 | CORS handling |

---

## 📋 Browser Support

| Feature | Chrome | Firefox | Safari | Edge |
|---|---|---|---|---|
| WebRTC Video | ✅ 80+ | ✅ 78+ | ✅ 14+ | ✅ 80+ |
| Screen Share | ✅ | ✅ | ✅ 13+ | ✅ |
| DataChannel | ✅ | ✅ | ✅ | ✅ |
| Web Crypto | ✅ | ✅ | ✅ | ✅ |

---

*Built with ❤️ using WebRTC · Socket.io · Node.js · Web Crypto API*
