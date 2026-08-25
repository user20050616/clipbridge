const { app, BrowserWindow, Tray, Menu, ipcMain, clipboard, nativeImage, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const WebSocket = require('ws');

const BASE_URL = (process.env.CLIPBRIDGE_BASE_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const smokeTest = process.env.CLIPBRIDGE_SMOKE === '1';

let tray = null;
let win = null;
let configPath = null;
let ws = null;
let pollTimer = null;
let reconnectTimer = null;
let lastText = '';
let lastImageSignature = '';
let suppressText = '';
let suppressImage = '';
let lastReceived = null;
let serverStarted = false;

const state = {
  roomUrl: '',
  roomId: '',
  code: '',
  deviceName: `Desktop-${os.hostname().slice(0, 16)}`,
  autoApply: true,
  connected: false
};

function loadConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    Object.assign(state, data);
  } catch {
    // first run
  }
  if (!state.deviceName) state.deviceName = `Desktop-${os.hostname().slice(0, 16)}`;
}

function saveConfig() {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(state, null, 2));
}

function hashText(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  }
  return `${hash}:${text.length}`;
}

function imageSignature(image) {
  if (!image || image.isEmpty()) return '';
  const size = image.getSize();
  const dataUrl = image.toDataURL();
  return `${size.width}x${size.height}:${dataUrl.length}:${dataUrl.slice(0, 500)}`;
}

function parseRoomUrl(rawUrl) {
  const url = new URL(rawUrl);
  const match = url.pathname.match(/\/r\/([a-zA-Z0-9-]+)/);
  const code = url.searchParams.get('code') || '';
  if (!match || !/^\d{6}$/.test(code)) {
    throw new Error('无效的房间链接或配对码');
  }
  return { roomId: match[1], code };
}

function setConnected(connected) {
  state.connected = connected;
  updateTray();
  sendStatus();
}

function connect() {
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }

  if (!state.roomId || !state.code) {
    setConnected(false);
    return;
  }

  const params = new URLSearchParams({
    room: state.roomId,
    code: state.code,
    name: state.deviceName
  });
  ws = new WebSocket(`${BASE_URL.replace(/^http/, 'ws')}/ws?${params}`);

  ws.on('open', () => setConnected(true));

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type === 'clip') applyIncoming(msg.clip);
  });

  ws.on('close', () => {
    setConnected(false);
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      if (state.roomId && state.code) connect();
    }, 3000);
  });

  ws.on('error', () => {});
}

function applyIncoming(clip) {
  if (!state.autoApply) return;
  if (clip.source === state.deviceName) return;

  if (clip.kind === 'text') {
    suppressText = hashText(clip.text);
    clipboard.writeText(clip.text);
    lastReceived = { kind: 'text', preview: clip.text.slice(0, 120), ts: Date.now() };
  } else if (clip.kind === 'image') {
    const image = nativeImage.createFromDataURL(clip.dataUrl);
    if (!image.isEmpty()) {
      suppressImage = imageSignature(image);
      clipboard.writeImage(image);
      lastReceived = { kind: 'image', preview: clip.fileName || '图片', ts: Date.now() };
    }
  }

  updateTray();
  sendStatus();
}

async function sendClip(clip) {
  if (!state.roomId || !state.code) return;
  try {
    const response = await fetch(`${BASE_URL}/api/rooms/${encodeURIComponent(state.roomId)}/clips`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: state.code, ...clip })
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${response.status}`);
    }
  } catch (err) {
    console.error('ClipBridge send failed:', err.message);
  }
}

function pollClipboard() {
  if (!state.roomId || !state.code) return;

  const text = clipboard.readText();
  const image = clipboard.readImage();
  const textHash = hashText(text);
  const imageSig = imageSignature(image);

  if (text && textHash !== lastText && textHash !== suppressText) {
    lastText = textHash;
    suppressText = '';
    sendClip({ kind: 'text', text, source: state.deviceName });
  } else if (imageSig && imageSig !== lastImageSignature && imageSig !== suppressImage) {
    lastImageSignature = imageSig;
    suppressImage = '';
    sendClip({
      kind: 'image',
      dataUrl: image.toDataURL(),
      fileName: 'clipboard.png',
      mime: 'image/png',
      source: state.deviceName
    });
  } else {
    if (suppressText && textHash === suppressText) {
      lastText = textHash;
      suppressText = '';
    }
    if (suppressImage && imageSig === suppressImage) {
      lastImageSignature = imageSig;
      suppressImage = '';
    }
  }
}

function startClipboardMonitor() {
  lastText = hashText(clipboard.readText());
  lastImageSignature = imageSignature(clipboard.readImage());
  pollTimer = setInterval(pollClipboard, 1000);
}

function showWindow() {
  if (!win) {
    win = new BrowserWindow({
      width: 440,
      height: 580,
      resizable: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    win.loadFile(path.join(__dirname, 'index.html'));
    win.on('closed', () => {
      win = null;
    });
  }
  win.show();
  win.focus();
}

function updateTray() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: state.connected ? '已连接' : '未连接', enabled: false },
    { type: 'separator' },
    { label: '打开设置', click: showWindow },
    { label: '打开网页版', click: () => shell.openExternal(state.roomUrl || BASE_URL) },
    { type: 'separator' },
    {
      label: '自动写入剪贴板',
      type: 'checkbox',
      checked: state.autoApply,
      click: (item) => setAutoApply(item.checked)
    },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() }
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(state.connected ? 'ClipBridge 已连接' : 'ClipBridge 未连接');
}

function buildTray() {
  const icon = nativeImage
    .createFromPath(path.join(__dirname, '..', 'public', 'icon-192.png'))
    .resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.on('click', showWindow);
  updateTray();
}

async function serverIsUp() {
  try {
    const response = await fetch(BASE_URL + '/api/config', { signal: AbortSignal.timeout(800) });
    return response.ok;
  } catch {
    return false;
  }
}

async function startEmbeddedServer() {
  try {
    const { pathToFileURL } = require('node:url');
    await import(pathToFileURL(path.join(__dirname, '..', 'server.js')).href);
    serverStarted = true;
    return true;
  } catch (err) {
    console.error('Failed to start embedded server:', err);
    return false;
  }
}

async function ensureServer() {
  if (await serverIsUp()) return true;
  if (!(await startEmbeddedServer())) return false;
  for (let i = 0; i < 25; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (await serverIsUp()) return true;
  }
  return false;
}

function sendStatus() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('clipbridge:status', {
      state,
      lastReceived
    });
  }
}

function setAutoApply(enabled) {
  state.autoApply = Boolean(enabled);
  saveConfig();
  updateTray();
  sendStatus();
}

ipcMain.handle('clipbridge:get-state', () => ({ state, lastReceived }));

ipcMain.handle('clipbridge:pair', (_event, rawUrl) => {
  const { roomId, code } = parseRoomUrl(rawUrl);
  state.roomId = roomId;
  state.code = code;
  state.roomUrl = rawUrl;
  saveConfig();
  connect();
  return { state, lastReceived };
});

ipcMain.handle('clipbridge:unpair', () => {
  state.roomId = '';
  state.code = '';
  state.roomUrl = '';
  saveConfig();
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
  setConnected(false);
  return { state, lastReceived };
});

ipcMain.handle('clipbridge:set-auto-apply', (_event, enabled) => {
  setAutoApply(enabled);
  return { state, lastReceived };
});

ipcMain.handle('clipbridge:open-web', () => {
  shell.openExternal(state.roomUrl || BASE_URL);
  return { ok: true };
});

app.whenReady().then(async () => {
  app.setAppUserModelId('com.clipbridge.desktop');
  configPath = path.join(app.getPath('userData'), 'clipbridge-desktop.json');
  loadConfig();
  await ensureServer();
  buildTray();
  startClipboardMonitor();
  connect();
  if (smokeTest) {
    setTimeout(() => app.quit(), 1500);
  } else {
    showWindow();
  }
});

app.on('window-all-closed', () => {
  // Keep the tray process alive.
});

app.on('before-quit', () => {
  clearInterval(pollTimer);
  clearTimeout(reconnectTimer);
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
});
