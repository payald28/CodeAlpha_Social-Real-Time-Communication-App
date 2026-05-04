/**
 * NexMeet Backend Server
 * =======================
 * Production-ready Node.js server with:
 *   - Express REST API for auth & room management
 *   - Socket.io for WebRTC signaling
 *   - JWT authentication (HS256)
 *   - Multer for file uploads
 *   - Helmet for security headers
 *   - Rate limiting
 *   - CORS configuration
 *   - In-memory room & user management (swap for Redis/DB in prod)
 */

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// ── Config ────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const JWT_EXPIRY = '24h';
const MAX_ROOM_SIZE = 10;
const UPLOAD_DIR = path.join(__dirname, 'uploads');

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ── In-Memory Stores (Replace with DB in production) ─────────
const users = new Map();     // userId -> { id, username, displayName, passwordHash }
const rooms = new Map();     // roomId -> { id, host, participants: Set, createdAt }
const socketToUser = new Map(); // socketId -> { userId, username, displayName, roomId }

// ── Express Setup ─────────────────────────────────────────────
const app = express();
const server = http.createServer(app);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      connectSrc: ["'self'", "wss:", "ws:"],
      mediaSrc: ["'self'", "blob:"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
    }
  }
}));

app.use(cors({
  origin: process.env.CLIENT_ORIGIN || 'http://localhost:8080',
  credentials: true
}));

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '.')));

// Rate limiting
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,
  message: { error: 'Too many requests, please try again later.' }
});
const apiLimiter = rateLimit({ windowMs: 60 * 1000, max: 100 });

app.use('/api/auth', authLimiter);
app.use('/api', apiLimiter);

// File upload config
const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + crypto.randomBytes(6).toString('hex');
    cb(null, uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB
  fileFilter: (req, file, cb) => {
    // Block executable files
    const blocked = ['.exe', '.bat', '.sh', '.cmd', '.msi', '.ps1'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (blocked.includes(ext)) {
      return cb(new Error('File type not allowed'));
    }
    cb(null, true);
  }
});

// ── JWT Helpers ───────────────────────────────────────────────
function generateToken(user) {
  return jwt.sign(
    { userId: user.id, username: user.username, displayName: user.displayName },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRY }
  );
}

function verifyToken(token) {
  try { return jwt.verify(token, JWT_SECRET); }
  catch { return null; }
}

function authMiddleware(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });
  const decoded = verifyToken(auth.slice(7));
  if (!decoded) return res.status(401).json({ error: 'Invalid token' });
  req.user = decoded;
  next();
}

// ── REST API ──────────────────────────────────────────────────

// POST /api/auth/register
app.post('/api/auth/register', async (req, res) => {
  const { username, displayName, password } = req.body;

  if (!username || !displayName || !password)
    return res.status(400).json({ error: 'All fields required' });
  if (username.length < 3 || username.length > 30)
    return res.status(400).json({ error: 'Username must be 3-30 characters' });
  if (password.length < 6)
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  if (!/^[a-zA-Z0-9_]+$/.test(username))
    return res.status(400).json({ error: 'Username can only contain letters, numbers, underscore' });

  const existing = [...users.values()].find(u => u.username === username);
  if (existing) return res.status(409).json({ error: 'Username already taken' });

  const id = 'USR-' + crypto.randomBytes(8).toString('hex');
  const passwordHash = await bcrypt.hash(password, 12);
  const user = { id, username, displayName, passwordHash, createdAt: new Date() };
  users.set(id, user);

  const token = generateToken(user);
  res.status(201).json({ token, user: { id, username, displayName } });
});

// POST /api/auth/login
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password)
    return res.status(400).json({ error: 'Username and password required' });

  const user = [...users.values()].find(u => u.username === username);
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

  const token = generateToken(user);
  res.json({ token, user: { id: user.id, username: user.username, displayName: user.displayName } });
});

// POST /api/auth/verify
app.post('/api/auth/verify', authMiddleware, (req, res) => {
  res.json({ valid: true, user: req.user });
});

// POST /api/rooms — create room
app.post('/api/rooms', authMiddleware, (req, res) => {
  const roomId = 'NX-' + crypto.randomBytes(3).toString('hex').toUpperCase();
  const room = {
    id: roomId, host: req.user.userId,
    participants: new Set(), createdAt: new Date()
  };
  rooms.set(roomId, room);
  res.status(201).json({ roomId, createdAt: room.createdAt });
});

// GET /api/rooms/:id — room info
app.get('/api/rooms/:id', authMiddleware, (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.status(404).json({ error: 'Room not found' });
  res.json({
    id: room.id, host: room.host,
    participantCount: room.participants.size,
    createdAt: room.createdAt
  });
});

// POST /api/upload — file upload
app.post('/api/upload', authMiddleware, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file provided' });
  res.json({
    id: path.basename(req.file.filename, path.extname(req.file.filename)),
    originalName: req.file.originalname,
    filename: req.file.filename,
    size: req.file.size,
    mimetype: req.file.mimetype,
    url: `/api/files/${req.file.filename}`
  });
});

// GET /api/files/:filename — download file
app.get('/api/files/:filename', authMiddleware, (req, res) => {
  const filename = path.basename(req.params.filename); // prevent path traversal
  const filePath = path.join(UPLOAD_DIR, filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found' });
  res.download(filePath);
});

// ── Socket.io Signaling Server ────────────────────────────────
const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_ORIGIN || 'http://localhost:8080',
    credentials: true
  },
  pingInterval: 10000,
  pingTimeout: 5000
});

// Auth middleware for Socket.io
io.use((socket, next) => {
  const token = socket.handshake.auth.token;
  if (!token) return next(new Error('Authentication required'));
  const decoded = verifyToken(token);
  if (!decoded) return next(new Error('Invalid token'));
  socket.user = decoded;
  next();
});

io.on('connection', (socket) => {
  console.log(`[Socket] Connected: ${socket.user.username} (${socket.id})`);

  // ─ Join Room ─────────────────────────────────────────────
  socket.on('join-room', ({ roomId }) => {
    // Leave previous room
    const prev = socketToUser.get(socket.id);
    if (prev?.roomId) leaveRoom(socket, prev.roomId);

    // Get or create room
    if (!rooms.has(roomId)) {
      rooms.set(roomId, { id: roomId, host: socket.user.userId, participants: new Set(), createdAt: new Date() });
    }

    const room = rooms.get(roomId);
    if (room.participants.size >= MAX_ROOM_SIZE) {
      socket.emit('error', { message: `Room is full (max ${MAX_ROOM_SIZE} participants)` });
      return;
    }

    socket.join(roomId);
    room.participants.add(socket.id);

    socketToUser.set(socket.id, {
      userId: socket.user.userId,
      username: socket.user.username,
      displayName: socket.user.displayName,
      roomId
    });

    // Notify existing participants
    socket.to(roomId).emit('peer-joined', {
      peerId: socket.id,
      user: { id: socket.user.userId, username: socket.user.username, displayName: socket.user.displayName }
    });

    // Send current participants to new joiner
    const participants = [...room.participants]
      .filter(id => id !== socket.id)
      .map(id => {
        const u = socketToUser.get(id);
        return u ? { peerId: id, user: { id: u.userId, username: u.username, displayName: u.displayName } } : null;
      })
      .filter(Boolean);

    socket.emit('room-joined', { roomId, participants });
    console.log(`[Room] ${socket.user.username} joined ${roomId} (${room.participants.size} total)`);
  });

  // ─ WebRTC Signaling ──────────────────────────────────────
  socket.on('offer', ({ to, sdp }) => {
    socket.to(to).emit('offer', { from: socket.id, sdp, user: socket.user });
  });

  socket.on('answer', ({ to, sdp }) => {
    socket.to(to).emit('answer', { from: socket.id, sdp });
  });

  socket.on('ice-candidate', ({ to, candidate }) => {
    socket.to(to).emit('ice-candidate', { from: socket.id, candidate });
  });

  // ─ Chat ──────────────────────────────────────────────────
  socket.on('chat-message', ({ roomId, text }) => {
    const user = socketToUser.get(socket.id);
    if (!user || user.roomId !== roomId) return;
    if (!text || text.length > 2000) return;

    io.to(roomId).emit('chat-message', {
      from: { id: user.userId, username: user.username, displayName: user.displayName },
      text: text.substring(0, 2000),
      timestamp: Date.now()
    });
  });

  // ─ Whiteboard ────────────────────────────────────────────
  socket.on('whiteboard-data', ({ roomId, data }) => {
    const user = socketToUser.get(socket.id);
    if (!user || user.roomId !== roomId) return;
    socket.to(roomId).emit('whiteboard-data', { from: socket.id, data });
  });

  // ─ File notification ─────────────────────────────────────
  socket.on('file-shared', ({ roomId, fileInfo }) => {
    const user = socketToUser.get(socket.id);
    if (!user || user.roomId !== roomId) return;
    socket.to(roomId).emit('file-shared', {
      from: { id: user.userId, displayName: user.displayName },
      fileInfo
    });
  });

  // ─ Disconnect ────────────────────────────────────────────
  socket.on('disconnect', () => {
    const user = socketToUser.get(socket.id);
    if (user?.roomId) {
      leaveRoom(socket, user.roomId);
    }
    socketToUser.delete(socket.id);
    console.log(`[Socket] Disconnected: ${socket.user.username}`);
  });

  socket.on('leave-room', ({ roomId }) => leaveRoom(socket, roomId));
});

function leaveRoom(socket, roomId) {
  const room = rooms.get(roomId);
  if (room) {
    room.participants.delete(socket.id);
    socket.to(roomId).emit('peer-left', { peerId: socket.id });
    socket.leave(roomId);

    // Clean up empty rooms (after 30s grace period)
    if (room.participants.size === 0) {
      setTimeout(() => {
        const r = rooms.get(roomId);
        if (r && r.participants.size === 0) rooms.delete(roomId);
      }, 30000);
    }
  }
}

// ── Health Check ──────────────────────────────────────────────
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    rooms: rooms.size,
    connections: io.engine.clientsCount,
    timestamp: new Date()
  });
});

// ── Error Handler ─────────────────────────────────────────────
app.use((err, req, res, next) => {
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large (max 50MB)' });
  console.error('[Error]', err.message);
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
});

// ── Start ─────────────────────────────────────────────────────
server.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════╗
║         NexMeet Server               ║
║  Running on http://localhost:${PORT}     ║
╚══════════════════════════════════════╝
  `);
});

module.exports = { app, server, io };
