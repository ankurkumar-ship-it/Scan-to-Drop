const socket = io();

// DOM Elements
const statusPill = document.getElementById('statusPill');
const themeToggle = document.getElementById('themeToggle');
const toastContainer = document.getElementById('toastContainer');
const connectScreen = document.getElementById('connectScreen');
const transferScreen = document.getElementById('transferScreen');
const roomPinDisplay = document.getElementById('roomPinDisplay');
const joinPinInput = document.getElementById('joinPinInput');
const joinBtn = document.getElementById('joinBtn');
const disconnectBtn = document.getElementById('disconnectBtn');
const dropZone = document.getElementById('dropZone');
const fileInput = document.getElementById('fileInput');
const selectFilesBtn = document.getElementById('selectFilesBtn');
const autoDownloadToggle = document.getElementById('autoDownloadToggle');
const fileList = document.getElementById('fileList');
const downloadAllBtn = document.getElementById('downloadAllBtn');
const clearListBtn = document.getElementById('clearListBtn');
const textInput = document.getElementById('textInput');
const sendTextBtn = document.getElementById('sendTextBtn');
const receivedTexts = document.getElementById('receivedTexts');

// WebRTC State
let roomId = null;
let pc = null;
let dc = null;

// Transfer Queue & Storage
const CHUNK_SIZE = 64 * 1024;
const sendQueue = [];
let isSending = false;
let currentIncoming = null;
const receivedFilesStore = [];

const rtcConfig = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
};

// Theme Toggle
const savedTheme = localStorage.getItem('qd-theme') || 'dark';
document.documentElement.setAttribute('data-theme', savedTheme);
themeToggle.textContent = savedTheme === 'dark' ? '☀️' : '🌙';

themeToggle.addEventListener('click', () => {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('qd-theme', next);
  themeToggle.textContent = next === 'dark' ? '☀️' : '🌙';
});

// Toast & Sound Helpers
function showToast(msg, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  toastContainer.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

function playChime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(620, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.2);
  } catch (_) {}
}

// 1. Initialize Room
function init() {
  const params = new URLSearchParams(window.location.search);
  const urlRoom = params.get('room');

  if (urlRoom && urlRoom.length === 4) {
    roomId = urlRoom;
    socket.emit('join-room', roomId);
  } else {
    roomId = Math.floor(1000 + Math.random() * 9000).toString();
    roomPinDisplay.textContent = roomId;
    renderQR(roomId);
    socket.emit('join-room', roomId);
  }
}

function renderQR(pin) {
  const qrContainer = document.getElementById('qrcode');
  qrContainer.innerHTML = '';
  const joinUrl = `${window.location.origin}/?room=${pin}`;
  new QRCode(qrContainer, {
    text: joinUrl,
    width: 190,
    height: 190,
    colorDark: '#070b14',
    colorLight: '#ffffff'
  });
}

joinBtn.addEventListener('click', () => {
  const pin = joinPinInput.value.trim();
  if (pin.length !== 4) return showToast('Enter a valid 4-digit PIN', 'error');
  roomId = pin;
  socket.emit('join-room', roomId);
});

disconnectBtn.addEventListener('click', () => (window.location.href = '/'));

clearListBtn.addEventListener('click', () => {
  receivedFilesStore.length = 0;
  fileList.innerHTML = '<p class="empty-msg">No files transferred yet.</p>';
  downloadAllBtn.classList.add('hidden');
  clearListBtn.classList.add('hidden');
});

// 2. Socket Signaling
socket.on('room-joined', () => {
  statusPill.textContent = 'Connecting P2P...';
});

socket.on('room-full', () => {
  showToast('Room is already full (2 devices max).', 'error');
});

socket.on('peer-joined', async () => {
  statusPill.textContent = 'Connecting P2P...';
  setupPeerConnection();
  dc = pc.createDataChannel('fileTransfer');
  setupDataChannel(dc);

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  socket.emit('signal', { roomId, payload: { type: 'offer', sdp: offer } });
});

socket.on('signal', async (payload) => {
  if (!pc) setupPeerConnection();

  if (payload.type === 'offer') {
    await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('signal', { roomId, payload: { type: 'answer', sdp: answer } });
  } else if (payload.type === 'answer') {
    await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
  } else if (payload.type === 'candidate' && payload.candidate) {
    try {
      await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
    } catch (e) {
      console.error('ICE error:', e);
    }
  }
});

socket.on('peer-disconnected', () => {
  statusPill.textContent = 'Peer Disconnected';
  statusPill.classList.remove('connected');
  showToast('Other device disconnected', 'error');
  if (pc) pc.close();
  pc = null;
  dc = null;
});

// 3. WebRTC Connection
function setupPeerConnection() {
  pc = new RTCPeerConnection(rtcConfig);
  pc.onicecandidate = (e) => {
    if (e.candidate) {
      socket.emit('signal', { roomId, payload: { type: 'candidate', candidate: e.candidate } });
    }
  };
  pc.ondatachannel = (e) => {
    dc = e.channel;
    setupDataChannel(dc);
  };
}

function setupDataChannel(channel) {
  channel.binaryType = 'arraybuffer';
  channel.bufferedAmountLowThreshold = 256 * 1024;

  channel.onopen = () => {
    statusPill.textContent = 'Connected • P2P Direct';
    statusPill.classList.add('connected');
    connectScreen.classList.add('hidden');
    transferScreen.classList.remove('hidden');
    showToast('Device connected! Ready to transfer.', 'success');
    playChime();
  };

  channel.onclose = () => {
    statusPill.textContent = 'Disconnected';
    statusPill.classList.remove('connected');
  };

  channel.onmessage = (e) => {
    if (typeof e.data === 'string') {
      handleControlMessage(JSON.parse(e.data));
    } else {
      handleBinaryChunk(e.data);
    }
  };
}

// 4. Sending Files
selectFilesBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  fileInput.click();
});
dropZone.addEventListener('click', () => fileInput.click());

dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('dragover');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  enqueueFiles(e.dataTransfer.files);
});

fileInput.addEventListener('change', (e) => {
  enqueueFiles(e.target.files);
  fileInput.value = '';
});

function enqueueFiles(files) {
  if (!dc || dc.readyState !== 'open') return showToast('Not connected yet.', 'error');
  Array.from(files).forEach((file) => {
    const id = 'f_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : null;
    const ui = createFileItemUI(id, file.name, file.size, 'Sending', previewUrl);
    sendQueue.push({ id, file, ui });
  });
  clearListBtn.classList.remove('hidden');
  processSendQueue();
}

async function processSendQueue() {
  if (isSending || sendQueue.length === 0) return;
  isSending = true;

  const { id, file, ui } = sendQueue.shift();

  dc.send(JSON.stringify({
    type: 'file-meta',
    id,
    name: file.name,
    size: file.size,
    mime: file.type || 'application/octet-stream'
  }));

  let offset = 0;
  const startTime = Date.now();

  while (offset < file.size) {
    if (dc.bufferedAmount > 1024 * 1024) {
      await new Promise((resolve) => {
        dc.onbufferedamountlow = () => {
          dc.onbufferedamountlow = null;
          resolve();
        };
      });
    }

    const slice = file.slice(offset, offset + CHUNK_SIZE);
    const buffer = await slice.arrayBuffer();
    dc.send(buffer);
    offset += buffer.byteLength;

    updateFileProgress(ui, offset, file.size, startTime);
  }

  dc.send(JSON.stringify({ type: 'file-end', id }));
  markFileDone(ui, 'Sent');

  isSending = false;
  processSendQueue();
}

// 5. Receiving Files & Text
function handleControlMessage(msg) {
  if (msg.type === 'text') {
    addTextToUI(msg.content, false);
    showToast('New text received!', 'success');
    playChime();
  } else if (msg.type === 'file-meta') {
    const ui = createFileItemUI(msg.id, msg.name, msg.size, 'Receiving');
    clearListBtn.classList.remove('hidden');
    currentIncoming = {
      id: msg.id,
      name: msg.name,
      size: msg.size,
      mime: msg.mime,
      chunks: [],
      receivedBytes: 0,
      startTime: Date.now(),
      ui
    };
  } else if (msg.type === 'file-end' && currentIncoming) {
    const blob = new Blob(currentIncoming.chunks, { type: currentIncoming.mime });
    const url = URL.createObjectURL(blob);
    receivedFilesStore.push({ name: currentIncoming.name, blob, url });

    markFileDone(currentIncoming.ui, 'Received', url, currentIncoming.name, currentIncoming.mime);
    playChime();

    if (autoDownloadToggle.checked) {
      triggerDownload(url, currentIncoming.name);
    }
    if (receivedFilesStore.length > 1) {
      downloadAllBtn.classList.remove('hidden');
    }

    currentIncoming = null;
  }
}

function handleBinaryChunk(buffer) {
  if (!currentIncoming) return;
  currentIncoming.chunks.push(buffer);
  currentIncoming.receivedBytes += buffer.byteLength;
  updateFileProgress(
    currentIncoming.ui,
    currentIncoming.receivedBytes,
    currentIncoming.size,
    currentIncoming.startTime
  );
}

// 6. Clipboard Text Share
sendTextBtn.addEventListener('click', sendText);
textInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendText(); });

function sendText() {
  const content = textInput.value.trim();
  if (!content || !dc || dc.readyState !== 'open') return;
  dc.send(JSON.stringify({ type: 'text', content }));
  addTextToUI(content, true);
  textInput.value = '';
}

function addTextToUI(text, isMine) {
  const div = document.createElement('div');
  div.className = 'text-item';
  div.innerHTML = `
    <span>${isMine ? '<strong>You:</strong> ' : ''}${escapeHtml(text)}</span>
    <button class="btn secondary small">Copy</button>
  `;
  div.querySelector('button').addEventListener('click', (e) => {
    navigator.clipboard.writeText(text);
    e.target.textContent = 'Copied!';
    setTimeout(() => (e.target.textContent = 'Copy'), 1500);
  });
  receivedTexts.prepend(div);
}

// 7. Download All as ZIP
downloadAllBtn.addEventListener('click', async () => {
  downloadAllBtn.textContent = 'Zipping...';
  const zip = new JSZip();
  receivedFilesStore.forEach((f) => zip.file(f.name, f.blob));
  const content = await zip.generateAsync({ type: 'blob' });
  triggerDownload(URL.createObjectURL(content), `ScanToDrop_${Date.now()}.zip`);
  downloadAllBtn.textContent = 'Download All ZIP';
});

// UI Helpers
function getExtBadge(name) {
  const parts = name.split('.');
  return parts.length > 1 ? parts.pop().slice(0, 4).toUpperCase() : 'FILE';
}

function createFileItemUI(id, name, size, statusText, previewUrl = null) {
  const emptyMsg = fileList.querySelector('.empty-msg');
  if (emptyMsg) emptyMsg.remove();

  const thumbHtml = previewUrl
    ? `<img src="${previewUrl}" alt="preview" />`
    : getExtBadge(name);

  const item = document.createElement('div');
  item.className = 'file-item';
  item.innerHTML = `
    <div class="file-row">
      <div class="file-thumb">${thumbHtml}</div>
      <div class="file-body">
        <div class="file-top">
          <span class="file-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
          <span class="file-meta">${formatBytes(size)}</span>
        </div>
        <div class="progress-bar"><div class="progress-fill"></div></div>
        <div class="file-actions">
          <span class="status-text">${statusText}... 0%</span>
          <span class="action-slot"></span>
        </div>
      </div>
    </div>
  `;
  fileList.prepend(item);
  return item;
}

function updateFileProgress(ui, done, total, startTime) {
  const pct = total === 0 ? 100 : Math.min(100, Math.round((done / total) * 100));
  const elapsed = (Date.now() - startTime) / 1000 || 0.1;
  const bytesPerSec = done / elapsed;
  const remainingSec = bytesPerSec > 0 ? Math.ceil((total - done) / bytesPerSec) : 0;
  const etaText = remainingSec > 0 ? ` • ${remainingSec}s left` : '';

  ui.querySelector('.progress-fill').style.width = pct + '%';
  ui.querySelector('.status-text').textContent = `${pct}% • ${formatBytes(bytesPerSec)}/s${etaText}`;
}

function markFileDone(ui, label, downloadUrl = null, fileName = '', mime = '') {
  const fill = ui.querySelector('.progress-fill');
  fill.style.width = '100%';
  fill.classList.add('done');
  ui.querySelector('.status-text').textContent = label;

  if (downloadUrl && mime.startsWith('image/')) {
    ui.querySelector('.file-thumb').innerHTML = `<img src="${downloadUrl}" alt="preview" />`;
  }

  if (downloadUrl) {
    const btn = document.createElement('button');
    btn.className = 'btn secondary small';
    btn.textContent = 'Save';
    btn.onclick = () => triggerDownload(downloadUrl, fileName);
    ui.querySelector('.action-slot').appendChild(btn);
  }
}

function triggerDownload(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

init();
