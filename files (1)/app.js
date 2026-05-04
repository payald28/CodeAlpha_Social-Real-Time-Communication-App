/**
 * NexMeet - Real-Time Communication App
 * =========================================
 * Architecture:
 *   - WebRTC for peer-to-peer video/audio/data
 *   - BroadcastChannel API as a signaling channel (simulates Socket.io for same-origin tabs)
 *   - Simulated multi-peer mesh topology
 *   - Canvas-based collaborative whiteboard
 *   - File sharing via DataChannel
 *   - AES-GCM encryption simulation for data channels
 *   - LocalStorage for auth persistence
 */

// ============================================================
//  STATE
// ============================================================
const State = {
  currentUser: null,
  roomId: null,
  localStream: null,
  screenStream: null,
  peers: new Map(),         // peerId -> { pc, dataChannel, stream, user }
  micEnabled: true,
  cameraEnabled: true,
  screenSharing: false,
  whiteboardOpen: false,
  unreadMessages: 0,
  activePanelId: 'participants',
  meetingStart: null,
  timerInterval: null,
  channel: null,            // BroadcastChannel (signaling)
  files: [],
  chatMessages: [],
  participants: [],
};

// Whiteboard state
const WB = {
  ctx: null,
  canvas: null,
  drawing: false,
  tool: 'pen',
  color: '#00ff88',
  size: 4,
  startX: 0,
  startY: 0,
  snapshot: null,
};

// ============================================================
//  UTILITIES
// ============================================================
function generateId(prefix = '') {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let id = prefix ? prefix + '-' : '';
  for (let i = 0; i < 6; i++) id += chars[Math.floor(Math.random() * chars.length)];
  return id;
}

function formatTime(date) {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

function fileIcon(name) {
  const ext = name.split('.').pop().toLowerCase();
  const icons = { pdf: '📄', jpg: '🖼️', jpeg: '🖼️', png: '🖼️', gif: '🖼️',
    mp4: '🎬', mp3: '🎵', zip: '🗜️', txt: '📃', doc: '📝', docx: '📝',
    xls: '📊', xlsx: '📊', ppt: '📑', pptx: '📑', js: '⚙️', py: '🐍' };
  return icons[ext] || '📎';
}

function showToast(msg, duration = 3000) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), duration);
}

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

// ============================================================
//  SIMULATED ENCRYPTION (AES-GCM demonstration)
// ============================================================
const Crypto = {
  async generateKey() {
    return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  },
  async encrypt(key, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const enc = new TextEncoder().encode(typeof data === 'string' ? data : JSON.stringify(data));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc);
    return { iv: Array.from(iv), ct: Array.from(new Uint8Array(ct)) };
  },
  async decrypt(key, { iv, ct }) {
    const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(iv) }, key, new Uint8Array(ct));
    return new TextDecoder().decode(dec);
  }
};

// ============================================================
//  AUTH
// ============================================================
function authLogin() {
  const username = document.getElementById('login-username').value.trim();
  const password = document.getElementById('login-password').value;
  const err = document.getElementById('login-error');

  if (!username || !password) { err.textContent = 'Please fill in all fields.'; return; }

  // Demo: any credentials work; in production, POST to /api/auth/login
  const user = { username, displayName: username, id: generateId('USR') };
  const token = btoa(JSON.stringify({ ...user, exp: Date.now() + 86400000 }));
  localStorage.setItem('nxm_token', token);
  localStorage.setItem('nxm_user', JSON.stringify(user));
  State.currentUser = user;
  loadLobby();
}

function authRegister() {
  const name = document.getElementById('reg-name').value.trim();
  const username = document.getElementById('reg-username').value.trim();
  const password = document.getElementById('reg-password').value;
  const err = document.getElementById('reg-error');

  if (!name || !username || !password) { err.textContent = 'Please fill in all fields.'; return; }
  if (password.length < 6) { err.textContent = 'Password must be at least 6 characters.'; return; }

  const user = { username, displayName: name, id: generateId('USR') };
  const token = btoa(JSON.stringify({ ...user, exp: Date.now() + 86400000 }));
  localStorage.setItem('nxm_token', token);
  localStorage.setItem('nxm_user', JSON.stringify(user));
  State.currentUser = user;
  showToast('✅ Account created successfully!');
  loadLobby();
}

function logout() {
  if (State.roomId) endCall();
  localStorage.removeItem('nxm_token');
  localStorage.removeItem('nxm_user');
  State.currentUser = null;
  showScreen('auth-screen');
}

function checkAuth() {
  const token = localStorage.getItem('nxm_token');
  const user = localStorage.getItem('nxm_user');
  if (token && user) {
    try {
      const parsed = JSON.parse(atob(token));
      if (parsed.exp > Date.now()) {
        State.currentUser = JSON.parse(user);
        loadLobby();
        return;
      }
    } catch (e) {}
  }
  showScreen('auth-screen');
}

// ============================================================
//  AUTH TABS
// ============================================================
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.auth-form').forEach(f => f.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.tab + '-form').classList.add('active');
  });
});

// ============================================================
//  LOBBY
// ============================================================
function loadLobby() {
  document.getElementById('nav-username').textContent = '@' + State.currentUser.username;
  loadRecentRooms();
  showScreen('lobby-screen');
}

function loadRecentRooms() {
  const recent = JSON.parse(localStorage.getItem('nxm_recent') || '[]');
  const list = document.getElementById('recent-list');
  if (recent.length === 0) {
    list.innerHTML = '<span style="font-size:0.8rem;color:var(--text3)">No recent rooms</span>';
    return;
  }
  list.innerHTML = recent.slice(0, 6).map(id =>
    `<div class="recent-chip" onclick="document.getElementById('join-room-id').value='${id}'">${id}</div>`
  ).join('');
}

function saveRecentRoom(id) {
  const recent = JSON.parse(localStorage.getItem('nxm_recent') || '[]');
  const updated = [id, ...recent.filter(r => r !== id)].slice(0, 10);
  localStorage.setItem('nxm_recent', JSON.stringify(updated));
}

function createRoom() {
  const id = generateId('NX');
  startMeeting(id);
}

function joinRoom() {
  const id = document.getElementById('join-room-id').value.trim().toUpperCase();
  if (!id) { showToast('⚠️ Please enter a Room ID'); return; }
  startMeeting(id);
}

// ============================================================
//  MEETING SETUP
// ============================================================
async function startMeeting(roomId) {
  State.roomId = roomId;
  saveRecentRoom(roomId);

  document.getElementById('room-id-display').textContent = roomId;
  showScreen('meeting-screen');

  // Init local media
  try {
    State.localStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: { echoCancellation: true, noiseSuppression: true, sampleRate: 44100 }
    });
  } catch (e) {
    // Fallback: audio only or no media
    try {
      State.localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      showToast('⚠️ Camera unavailable, audio only');
    } catch (e2) {
      State.localStream = new MediaStream();
      showToast('⚠️ No media devices found. Running in preview mode.');
    }
  }

  // Attach local video
  const localVideo = document.getElementById('local-video');
  localVideo.srcObject = State.localStream;
  document.getElementById('local-name-label').textContent = State.currentUser.displayName;
  document.getElementById('local-avatar').textContent = State.currentUser.displayName[0].toUpperCase();

  // Init self in participants
  addParticipant({ id: State.currentUser.id, name: State.currentUser.displayName, isLocal: true });

  // Setup signaling (BroadcastChannel simulates WebSocket/Socket.io)
  setupSignaling(roomId);

  // Start timer
  State.meetingStart = Date.now();
  State.timerInterval = setInterval(updateTimer, 1000);

  // Setup whiteboard
  initWhiteboard();

  // Setup file drop
  setupFileDrop();

  // Announce presence
  broadcastSignal({ type: 'join', from: State.currentUser, roomId });

  // Update video grid
  updateVideoGrid();
}

// ============================================================
//  SIGNALING — BroadcastChannel (same-origin multi-tab demo)
//  In production: replace with Socket.io or Firebase Realtime DB
// ============================================================
function setupSignaling(roomId) {
  // Close existing
  if (State.channel) State.channel.close();

  State.channel = new BroadcastChannel('nxm_' + roomId);

  State.channel.onmessage = async (event) => {
    const msg = event.data;
    if (msg.from?.id === State.currentUser.id) return; // ignore own messages

    switch (msg.type) {
      case 'join':
        handlePeerJoin(msg.from);
        break;
      case 'offer':
        if (msg.to === State.currentUser.id) await handleOffer(msg);
        break;
      case 'answer':
        if (msg.to === State.currentUser.id) await handleAnswer(msg);
        break;
      case 'ice':
        if (msg.to === State.currentUser.id) await handleIceCandidate(msg);
        break;
      case 'leave':
        handlePeerLeave(msg.from.id);
        break;
      case 'chat':
        receiveChatMessage(msg.from, msg.text, msg.timestamp);
        break;
      case 'file':
        receiveFileShare(msg.fileInfo, msg.from);
        break;
      case 'whiteboard':
        receiveWhiteboardData(msg.data);
        break;
    }
  };
}

function broadcastSignal(msg) {
  if (State.channel) State.channel.postMessage({ ...msg, from: State.currentUser });
}

// ============================================================
//  WEBRTC PEER CONNECTION
// ============================================================
const ICE_SERVERS = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    // In production, add TURN server credentials:
    // { urls: 'turn:your-turn-server.com', username: '...', credential: '...' }
  ]
};

async function createPeerConnection(peerId, peerUser) {
  const pc = new RTCPeerConnection(ICE_SERVERS);

  // Add local tracks
  if (State.localStream) {
    State.localStream.getTracks().forEach(track => pc.addTrack(track, State.localStream));
  }

  // Data channel for text/files
  const dataChannel = pc.createDataChannel('nexmeet', { ordered: true });
  setupDataChannel(dataChannel, peerId);

  pc.ondatachannel = (e) => setupDataChannel(e.channel, peerId);

  // ICE candidates
  pc.onicecandidate = (e) => {
    if (e.candidate) {
      broadcastSignal({ type: 'ice', to: peerId, candidate: e.candidate });
    }
  };

  // Remote stream
  pc.ontrack = (e) => {
    if (!State.peers.has(peerId)) return;
    const peer = State.peers.get(peerId);
    peer.stream = e.streams[0];
    State.peers.set(peerId, peer);
    addRemoteVideoTile(peerId, peerUser, e.streams[0]);
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
      handlePeerLeave(peerId);
    }
  };

  State.peers.set(peerId, { pc, dataChannel: null, stream: null, user: peerUser });
  return pc;
}

function setupDataChannel(dc, peerId) {
  dc.onopen = () => {
    const peer = State.peers.get(peerId);
    if (peer) { peer.dataChannel = dc; State.peers.set(peerId, peer); }
  };
  dc.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.type === 'chat') receiveChatMessage(msg.from, msg.text, msg.timestamp);
      if (msg.type === 'whiteboard') receiveWhiteboardData(msg.data);
    } catch (err) {}
  };
}

async function handlePeerJoin(peerUser) {
  if (State.peers.has(peerUser.id)) return;
  addParticipant(peerUser);
  showToast(`👋 ${peerUser.displayName} joined`);

  const pc = await createPeerConnection(peerUser.id, peerUser);
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  broadcastSignal({ type: 'offer', to: peerUser.id, sdp: pc.localDescription });
}

async function handleOffer(msg) {
  const peerUser = msg.from;
  if (!State.peers.has(peerUser.id)) addParticipant(peerUser);

  const pc = await createPeerConnection(peerUser.id, peerUser);
  await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  broadcastSignal({ type: 'answer', to: peerUser.id, sdp: pc.localDescription });
}

async function handleAnswer(msg) {
  const peer = State.peers.get(msg.from.id);
  if (peer) await peer.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
}

async function handleIceCandidate(msg) {
  const peer = State.peers.get(msg.from.id);
  if (peer) {
    try { await peer.pc.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch (e) {}
  }
}

function handlePeerLeave(peerId) {
  const peer = State.peers.get(peerId);
  if (!peer) return;
  peer.pc.close();
  State.peers.delete(peerId);

  const tile = document.getElementById('tile-' + peerId);
  if (tile) tile.remove();

  removeParticipant(peerId);
  updateVideoGrid();
  showToast(`👋 ${peer.user.displayName} left`);
}

// ============================================================
//  PARTICIPANTS UI
// ============================================================
function addParticipant(user) {
  // Avoid duplicates
  if (State.participants.find(p => p.id === user.id)) return;
  State.participants.push(user);
  renderParticipants();
}

function removeParticipant(userId) {
  State.participants = State.participants.filter(p => p.id !== userId);
  renderParticipants();
}

function renderParticipants() {
  const list = document.getElementById('participant-list');
  document.getElementById('participant-count').textContent = State.participants.length;
  list.innerHTML = State.participants.map(p => `
    <div class="participant-item">
      <div class="p-avatar">${p.displayName ? p.displayName[0].toUpperCase() : '?'}</div>
      <div class="p-info">
        <div class="p-name">${p.displayName || p.name || 'Unknown'}${p.isLocal ? ' (You)' : ''}</div>
        <div class="p-status">${p.isLocal ? 'Host' : 'Participant'}</div>
      </div>
      <div class="p-icons">
        <span title="Mic">${p.isLocal ? (State.micEnabled ? '🎙️' : '🔇') : '🎙️'}</span>
        <span title="Camera">${p.isLocal ? (State.cameraEnabled ? '📹' : '📷') : '📹'}</span>
      </div>
    </div>
  `).join('');
}

// ============================================================
//  VIDEO GRID
// ============================================================
function addRemoteVideoTile(peerId, peerUser, stream) {
  const grid = document.getElementById('video-grid');
  const existing = document.getElementById('tile-' + peerId);
  if (existing) existing.remove();

  const tile = document.createElement('div');
  tile.className = 'video-tile';
  tile.id = 'tile-' + peerId;
  tile.innerHTML = `
    <video autoplay playsinline></video>
    <div class="tile-label">
      <span>${peerUser.displayName}</span>
      <span class="mic-indicator">🎙️</span>
    </div>
    <div class="tile-overlay">
      <div class="no-video-avatar" style="display:none">${peerUser.displayName[0].toUpperCase()}</div>
    </div>
  `;
  tile.querySelector('video').srcObject = stream;
  grid.appendChild(tile);
  updateVideoGrid();
}

function updateVideoGrid() {
  const grid = document.getElementById('video-grid');
  const count = grid.querySelectorAll('.video-tile').length;
  grid.className = 'video-grid grid-' + Math.min(count, 4);
}

// ============================================================
//  CONTROLS
// ============================================================
function toggleMic() {
  State.micEnabled = !State.micEnabled;
  if (State.localStream) {
    State.localStream.getAudioTracks().forEach(t => t.enabled = State.micEnabled);
  }
  const btn = document.getElementById('btn-mic');
  btn.classList.toggle('muted', !State.micEnabled);
  btn.querySelector('.ctrl-icon').textContent = State.micEnabled ? '🎙️' : '🔇';
  btn.querySelector('.ctrl-label').textContent = State.micEnabled ? 'Mute' : 'Unmute';
  document.getElementById('local-mic-icon').textContent = State.micEnabled ? '🎙️' : '🔇';
  renderParticipants();
  showToast(State.micEnabled ? '🎙️ Microphone on' : '🔇 Microphone muted');
}

function toggleCamera() {
  State.cameraEnabled = !State.cameraEnabled;
  if (State.localStream) {
    State.localStream.getVideoTracks().forEach(t => t.enabled = State.cameraEnabled);
  }
  const btn = document.getElementById('btn-camera');
  btn.classList.toggle('muted', !State.cameraEnabled);
  btn.querySelector('.ctrl-icon').textContent = State.cameraEnabled ? '📹' : '📷';
  btn.querySelector('.ctrl-label').textContent = State.cameraEnabled ? 'Stop Video' : 'Start Video';
  const avatar = document.getElementById('local-avatar');
  avatar.style.display = State.cameraEnabled ? 'none' : 'flex';
  renderParticipants();
  showToast(State.cameraEnabled ? '📹 Camera on' : '📷 Camera off');
}

async function toggleScreenShare() {
  if (State.screenSharing) {
    stopScreenShare();
  } else {
    await startScreenShare();
  }
}

async function startScreenShare() {
  try {
    State.screenStream = await navigator.mediaDevices.getDisplayMedia({
      video: { cursor: 'always' },
      audio: true
    });

    const video = document.getElementById('screen-share-video');
    video.srcObject = State.screenStream;
    document.getElementById('screen-share-view').style.display = 'flex';

    // Replace video track in all peer connections
    const videoTrack = State.screenStream.getVideoTracks()[0];
    State.peers.forEach(({ pc }) => {
      const sender = pc.getSenders().find(s => s.track?.kind === 'video');
      if (sender) sender.replaceTrack(videoTrack);
    });

    // Handle stream end (user stops via browser UI)
    videoTrack.onended = () => stopScreenShare();

    State.screenSharing = true;
    const btn = document.getElementById('btn-screen');
    btn.classList.add('active');
    btn.querySelector('.ctrl-label').textContent = 'Stop';
    showToast('🖥️ Screen sharing started');
  } catch (e) {
    if (e.name !== 'NotAllowedError') showToast('⚠️ Screen share failed: ' + e.message);
  }
}

function stopScreenShare() {
  if (State.screenStream) {
    State.screenStream.getTracks().forEach(t => t.stop());
    State.screenStream = null;
  }
  document.getElementById('screen-share-view').style.display = 'none';

  // Restore camera track
  if (State.localStream) {
    const videoTrack = State.localStream.getVideoTracks()[0];
    if (videoTrack) {
      State.peers.forEach(({ pc }) => {
        const sender = pc.getSenders().find(s => s.track?.kind === 'video');
        if (sender) sender.replaceTrack(videoTrack);
      });
    }
  }

  State.screenSharing = false;
  const btn = document.getElementById('btn-screen');
  btn.classList.remove('active');
  btn.querySelector('.ctrl-label').textContent = 'Share';
  showToast('🖥️ Screen sharing stopped');
}

function endCall() {
  broadcastSignal({ type: 'leave' });

  // Close all peer connections
  State.peers.forEach(({ pc }) => pc.close());
  State.peers.clear();

  // Stop all streams
  if (State.localStream) { State.localStream.getTracks().forEach(t => t.stop()); State.localStream = null; }
  if (State.screenStream) { State.screenStream.getTracks().forEach(t => t.stop()); State.screenStream = null; }

  // Cleanup signaling
  if (State.channel) { State.channel.close(); State.channel = null; }

  // Stop timer
  clearInterval(State.timerInterval);

  // Reset state
  State.roomId = null;
  State.participants = [];
  State.chatMessages = [];
  State.files = [];
  State.micEnabled = true;
  State.cameraEnabled = true;
  State.screenSharing = false;
  State.whiteboardOpen = false;

  loadLobby();
}

// ============================================================
//  PANEL SWITCHING
// ============================================================
function switchPanel(panelId) {
  document.querySelectorAll('.stab').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
  document.querySelector(`[data-panel="${panelId}"]`).classList.add('active');
  document.getElementById('panel-' + panelId).classList.add('active');
  State.activePanelId = panelId;

  if (panelId === 'chat') {
    State.unreadMessages = 0;
    document.getElementById('unread-badge').style.display = 'none';
  }
}

// ============================================================
//  CHAT
// ============================================================
function chatKeydown(e) {
  if (e.key === 'Enter') sendChat();
}

function sendChat() {
  const input = document.getElementById('chat-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';

  const msg = {
    type: 'chat',
    from: State.currentUser,
    text,
    timestamp: Date.now()
  };

  // Send via broadcast (signaling) + data channels
  broadcastSignal(msg);
  State.peers.forEach(({ dataChannel }) => {
    if (dataChannel?.readyState === 'open') dataChannel.send(JSON.stringify(msg));
  });

  // Show locally
  renderChatMessage(State.currentUser, text, msg.timestamp, true);
}

function receiveChatMessage(from, text, timestamp) {
  renderChatMessage(from, text, timestamp, false);
  if (State.activePanelId !== 'chat') {
    State.unreadMessages++;
    const badge = document.getElementById('unread-badge');
    badge.textContent = State.unreadMessages;
    badge.style.display = 'flex';
  }
}

function renderChatMessage(from, text, timestamp, isOwn) {
  const msgs = document.getElementById('chat-messages');
  const div = document.createElement('div');
  div.className = 'chat-msg' + (isOwn ? ' own' : '');
  div.innerHTML = `
    <div class="chat-msg-header">
      <span class="chat-msg-author">${from.displayName}</span>
      <span class="chat-msg-time">${formatTime(new Date(timestamp))}</span>
    </div>
    <div class="chat-msg-body">${escapeHtml(text)}</div>
  `;
  msgs.appendChild(div);
  msgs.scrollTop = msgs.scrollHeight;
}

function escapeHtml(text) {
  const d = document.createElement('div');
  d.appendChild(document.createTextNode(text));
  return d.innerHTML;
}

// ============================================================
//  FILE SHARING
// ============================================================
function setupFileDrop() {
  const zone = document.getElementById('file-drop-zone');
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    handleFiles(Array.from(e.dataTransfer.files));
  });
}

function handleFileSelect(e) {
  handleFiles(Array.from(e.target.files));
}

function handleFiles(files) {
  files.forEach(file => shareFile(file));
}

function shareFile(file) {
  const fileInfo = {
    id: generateId('FILE'),
    name: file.name,
    size: file.size,
    type: file.type,
    sharedBy: State.currentUser.displayName,
    timestamp: Date.now(),
    url: URL.createObjectURL(file)
  };

  // Add locally
  addFileToList(fileInfo);

  // Broadcast file metadata to peers
  broadcastSignal({ type: 'file', fileInfo: { ...fileInfo, url: null }, from: State.currentUser });

  showToast(`📁 "${file.name}" shared`);
}

function receiveFileShare(fileInfo, from) {
  addFileToList({ ...fileInfo, sharedBy: from.displayName });
  showToast(`📁 ${from.displayName} shared "${fileInfo.name}"`);
}

function addFileToList(fileInfo) {
  State.files.push(fileInfo);
  const list = document.getElementById('file-list');
  const item = document.createElement('div');
  item.className = 'file-item';
  item.innerHTML = `
    <span class="file-icon">${fileIcon(fileInfo.name)}</span>
    <div class="file-info">
      <div class="file-name" title="${fileInfo.name}">${fileInfo.name}</div>
      <div class="file-meta">${formatBytes(fileInfo.size)} · ${fileInfo.sharedBy}</div>
    </div>
    ${fileInfo.url ? `<button class="file-dl" onclick="downloadFile('${fileInfo.url}','${fileInfo.name}')" title="Download">⬇️</button>` : ''}
  `;
  list.appendChild(item);
}

function downloadFile(url, name) {
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a);
}

// ============================================================
//  WHITEBOARD
// ============================================================
function initWhiteboard() {
  WB.canvas = document.getElementById('whiteboard-canvas');
  WB.ctx = WB.canvas.getContext('2d');

  const resize = () => {
    const parent = WB.canvas.parentElement;
    WB.canvas.width = parent.clientWidth;
    WB.canvas.height = parent.clientHeight;
  };

  WB.canvas.addEventListener('mousedown', startDraw);
  WB.canvas.addEventListener('mousemove', draw);
  WB.canvas.addEventListener('mouseup', endDraw);
  WB.canvas.addEventListener('mouseleave', endDraw);
  WB.canvas.addEventListener('touchstart', (e) => { e.preventDefault(); startDraw(e.touches[0]); });
  WB.canvas.addEventListener('touchmove', (e) => { e.preventDefault(); draw(e.touches[0]); });
  WB.canvas.addEventListener('touchend', endDraw);

  new ResizeObserver(resize).observe(WB.canvas.parentElement);
}

function toggleWhiteboard() {
  State.whiteboardOpen = !State.whiteboardOpen;
  const view = document.getElementById('whiteboard-view');
  view.style.display = State.whiteboardOpen ? 'flex' : 'none';
  const btn = document.getElementById('btn-whiteboard');
  btn.classList.toggle('active', State.whiteboardOpen);
  if (State.whiteboardOpen) {
    setTimeout(() => {
      const parent = WB.canvas.parentElement;
      WB.canvas.width = parent.clientWidth;
      WB.canvas.height = parent.clientHeight;
    }, 50);
  }
}

function getPos(e) {
  const rect = WB.canvas.getBoundingClientRect();
  return { x: (e.clientX || e.pageX) - rect.left, y: (e.clientY || e.pageY) - rect.top };
}

function startDraw(e) {
  WB.drawing = true;
  const { x, y } = getPos(e);
  WB.startX = x; WB.startY = y;
  if (WB.tool === 'pen' || WB.tool === 'eraser') {
    WB.ctx.beginPath();
    WB.ctx.moveTo(x, y);
  }
  WB.snapshot = WB.ctx.getImageData(0, 0, WB.canvas.width, WB.canvas.height);
}

function draw(e) {
  if (!WB.drawing) return;
  const { x, y } = getPos(e);
  const ctx = WB.ctx;

  if (WB.tool === 'pen') {
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = WB.color;
    ctx.lineWidth = WB.size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineTo(x, y);
    ctx.stroke();
    broadcastWhiteboard({ type: 'draw', x, y, color: WB.color, size: WB.size });
  } else if (WB.tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineWidth = WB.size * 4;
    ctx.lineCap = 'round';
    ctx.lineTo(x, y);
    ctx.stroke();
  } else {
    // Shape tools: restore snapshot and draw shape
    ctx.putImageData(WB.snapshot, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = WB.color;
    ctx.lineWidth = WB.size;
    ctx.beginPath();
    if (WB.tool === 'rect') {
      ctx.strokeRect(WB.startX, WB.startY, x - WB.startX, y - WB.startY);
    } else if (WB.tool === 'circle') {
      const rx = Math.abs(x - WB.startX) / 2;
      const ry = Math.abs(y - WB.startY) / 2;
      const cx = WB.startX + (x - WB.startX) / 2;
      const cy = WB.startY + (y - WB.startY) / 2;
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (WB.tool === 'line') {
      ctx.moveTo(WB.startX, WB.startY);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
  }
}

function endDraw() {
  WB.drawing = false;
}

function setTool(tool) {
  WB.tool = tool;
  document.querySelectorAll('.wb-tool').forEach(b => b.classList.remove('active'));
  const btn = document.getElementById('tool-' + tool);
  if (btn) btn.classList.add('active');
  WB.ctx.globalCompositeOperation = 'source-over';
}

function setColor(color) { WB.color = color; }
function setBrushSize(size) { WB.size = parseInt(size); }

function clearWhiteboard() {
  WB.ctx.clearRect(0, 0, WB.canvas.width, WB.canvas.height);
  broadcastWhiteboard({ type: 'clear' });
}

function downloadWhiteboard() {
  const a = document.createElement('a');
  a.href = WB.canvas.toDataURL('image/png');
  a.download = 'nexmeet-whiteboard.png';
  a.click();
}

function broadcastWhiteboard(data) {
  broadcastSignal({ type: 'whiteboard', data });
}

function receiveWhiteboardData(data) {
  if (!WB.ctx) return;
  if (data.type === 'clear') {
    WB.ctx.clearRect(0, 0, WB.canvas.width, WB.canvas.height);
  }
}

// ============================================================
//  TIMER
// ============================================================
function updateTimer() {
  const elapsed = Date.now() - State.meetingStart;
  const h = Math.floor(elapsed / 3600000);
  const m = Math.floor((elapsed % 3600000) / 60000);
  const s = Math.floor((elapsed % 60000) / 1000);
  const display = h > 0
    ? `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`
    : `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  document.getElementById('meeting-timer').textContent = display;
}

// ============================================================
//  COPY ROOM ID
// ============================================================
function copyRoomId() {
  navigator.clipboard.writeText(State.roomId).then(() => showToast('✅ Room ID copied!'));
}

// ============================================================
//  INIT
// ============================================================
window.addEventListener('DOMContentLoaded', () => {
  checkAuth();
});
