import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CLIPS = 100;
const MAX_TEXT_LENGTH = 1_000_000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const AI_CONFIG_PATH = path.join(__dirname, '.clipbridge-config.json');

const rooms = new Map();
const app = express();

app.use(express.json({ limit: '32mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function makeCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function getLanIp() {
  const candidates = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        candidates.push({ name, address: entry.address });
      }
    }
  }
  const isVirtual = (name) =>
    /virtual|vmware|virtualbox|hyper-v|vethernet|vbox|tailscale|zerotier|docker|wsl|loopback|hamachi|tunnel|本地连接\*\s*\d/i.test(name);
  const real = candidates.filter((c) => !isVirtual(c.name));
  const pool = real.length ? real : candidates;
  return (
    pool.find((c) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(c.address)) ||
    pool[0] ||
    {}
  ).address || '127.0.0.1';
}

function networkInterfacesInfo() {
  const interfaces = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      const lower = name.toLowerCase();
      let type = 'other';
      if (/本地连接\*\s*\d|mobile hotspot|hosted network|wi-?fi direct|手机热点|microsoft hosted/i.test(lower)) type = 'hotspot';
      else if (/virtual|vmware|virtualbox|hyper-v|vethernet|vbox|tailscale|zerotier|docker|wsl|loopback|hamachi|tunnel/i.test(lower)) type = 'virtual';
      else if (/wlan|wi-?fi|wireless|无线|wifi/i.test(lower)) type = 'wifi';
      else if (/bluetooth|蓝牙/i.test(lower)) type = 'bluetooth';
      else if (/remote ndis|usb|rndis|tether|手机/i.test(lower)) type = 'usb';
      else if (/ethernet|以太网|本地连接|有线/i.test(lower)) type = 'ethernet';
      interfaces.push({ name, address: entry.address, netmask: entry.netmask, type });
    }
  }
  return interfaces;
}

function roomUrlFor(roomId, code, host) {
  const resolvedHost = host || process.env.LAN_HOST || getLanIp();
  return `http://${resolvedHost}:${PORT}/r/${roomId}?code=${code}`;
}

function defaultHost() {
  return process.env.LAN_HOST || getLanIp();
}

function hostFromRequest(req) {
  let host = (req.headers.host || '').split(':')[0];
  if (host.startsWith('[')) host = host.slice(1);
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1') return null;
  return host;
}

function readAiConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(AI_CONFIG_PATH, 'utf8'));
    return data.ai && typeof data.ai === 'object' ? data.ai : {};
  } catch {
    return {};
  }
}

function writeAiConfig(patch) {
  const current = readAiConfig();
  const next = { ...current, ...patch };
  if (!next.apiKey) delete next.apiKey;
  fs.mkdirSync(path.dirname(AI_CONFIG_PATH), { recursive: true });
  fs.writeFileSync(AI_CONFIG_PATH, JSON.stringify({ ai: next }, null, 2));
  return next;
}

function resolveAiSettings() {
  const config = readAiConfig();
  return {
    apiKey: config.apiKey || process.env.AI_API_KEY || '',
    baseUrl: (config.baseUrl || process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
    model: config.model || process.env.AI_MODEL || 'gpt-4o-mini',
    maxTokens: Number(config.maxTokens || process.env.AI_MAX_TOKENS || 1600)
  };
}

function isLoopback(req) {
  const address = req.socket.remoteAddress || '';
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function findRoomByCode(code) {
  for (const room of rooms.values()) {
    if (room.code === code) return room;
  }
  return null;
}

function createRoom(preferredHost) {
  const id = randomUUID().slice(0, 8);
  let code = makeCode();
  while (findRoomByCode(code)) code = makeCode();
  const room = {
    id,
    code,
    url: roomUrlFor(id, code, preferredHost),
    clips: [],
    clients: [],
    devices: new Set(),
    createdAt: Date.now(),
    lastSeen: Date.now()
  };
  rooms.set(id, room);
  return room;
}

function pruneRooms() {
  const now = Date.now();
  for (const [id, room] of rooms) {
    if (now - room.lastSeen > ROOM_TTL_MS) rooms.delete(id);
  }
}

setInterval(pruneRooms, 10 * 60 * 1000).unref();

app.post('/api/rooms', async (req, res) => {
  const room = createRoom(hostFromRequest(req));
  room.qr = await QRCode.toDataURL(room.url, { margin: 1, width: 360 });
  res.json({ id: room.id, code: room.code, url: room.url, qr: room.qr });
});

app.get('/api/rooms/:id', async (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.status(404).json({ error: '房间不存在' });
  if (room.code !== req.query.code) return res.status(403).json({ error: '配对码错误' });

  const host = req.query.host || hostFromRequest(req) || defaultHost();
  const currentUrl = roomUrlFor(room.id, room.code, host);
  if (currentUrl !== room.url || !room.qr) {
    room.url = currentUrl;
    room.qr = await QRCode.toDataURL(room.url, { margin: 1, width: 360 });
  }

  res.json({
    id: room.id,
    code: room.code,
    url: room.url,
    qr: room.qr || null,
    clipCount: room.clips.length
  });
});

app.get('/api/config', (req, res) => {
  const settings = resolveAiSettings();
  res.json({
    aiEnabled: Boolean(settings.apiKey),
    model: settings.model
  });
});

app.get('/api/ai-config', (req, res) => {
  if (!isLoopback(req)) return res.status(403).json({ error: '仅本机可配置' });
  const settings = resolveAiSettings();
  const config = readAiConfig();
  res.json({
    configured: Boolean(settings.apiKey),
    model: config.model || process.env.AI_MODEL || '',
    baseUrl: config.baseUrl || process.env.AI_BASE_URL || '',
    maxTokens: settings.maxTokens
  });
});

app.post('/api/ai-config', (req, res) => {
  if (!isLoopback(req)) return res.status(403).json({ error: '仅本机可配置' });
  const patch = {};
  if (Object.prototype.hasOwnProperty.call(req.body, 'apiKey')) {
    patch.apiKey = typeof req.body.apiKey === 'string' ? req.body.apiKey.trim() : '';
  }
  if (typeof req.body.baseUrl === 'string' && req.body.baseUrl.trim()) {
    patch.baseUrl = req.body.baseUrl.trim();
  }
  if (typeof req.body.model === 'string' && req.body.model.trim()) {
    patch.model = req.body.model.trim();
  }
  if (typeof req.body.maxTokens === 'number' && req.body.maxTokens > 0) {
    patch.maxTokens = Math.floor(req.body.maxTokens);
  }
  const next = writeAiConfig(patch);
  res.json({
    configured: Boolean(next.apiKey),
    model: next.model || '',
    baseUrl: next.baseUrl || '',
    maxTokens: next.maxTokens || 0
  });
});

app.get('/api/agent-config', (req, res) => {
  const host = hostFromRequest(req) || '127.0.0.1';
  const baseUrl = `http://${host}:${PORT}`;
  const serverPath = '<你的项目路径>/mcp/server.js';
  const configToml = [
    '[mcp_servers.clipbridge]',
    'command = "node"',
    `args = ["${serverPath}"]`,
    `env = { CLIPBRIDGE_BASE_URL = "${baseUrl}" }`,
    'enabled = true'
  ].join('\n');
  res.json({ configToml, serverPath, baseUrl, perUser: true });
});

app.get('/api/network', (req, res) => {
  res.json({
    interfaces: networkInterfacesInfo(),
    defaultAddress: hostFromRequest(req) || defaultHost()
  });
});

app.get('/api/rooms', (req, res) => {
  const roomsOut = [...rooms.values()].map((room) => ({
    id: room.id,
    clipCount: room.clips.length,
    lastSeen: room.lastSeen
  }));
  res.json({ rooms: roomsOut });
});

app.get('/api/rooms/by-code/:code', (req, res) => {
  const room = findRoomByCode(req.params.code);
  if (!room) return res.status(404).json({ error: '?????' });
  res.json({ id: room.id, code: room.code, url: room.url });
});

app.get('/api/rooms/:id/clips', (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.status(404).json({ error: '房间不存在' });
  if (room.code !== req.query.code) return res.status(403).json({ error: '配对码错误' });
  res.json({ clips: room.clips.slice(-50).reverse() });
});

app.post('/api/rooms/:id/clips', (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.status(404).json({ error: '房间不存在' });
  if (room.code !== req.body.code) return res.status(403).json({ error: '配对码错误' });

  const clip = makeClip(req.body, String(req.body.source || 'API').slice(0, 40));
  if (!clip) return res.status(400).json({ error: '内容无效或过大' });

  room.clips.push(clip);
  if (room.clips.length > MAX_CLIPS) room.clips.splice(0, room.clips.length - MAX_CLIPS);
  broadcast(room, { type: 'clip', clip });
  res.json({ clip });
});

app.post('/api/rooms/:id/clear', (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.status(404).json({ error: '房间不存在' });
  if (room.code !== req.body.code) return res.status(403).json({ error: '配对码错误' });
  room.clips = [];
  broadcast(room, { type: 'clear', ts: Date.now() });
  res.json({ ok: true });
});

app.get('/j/:code', (req, res) => {
  const room = findRoomByCode(req.params.code);
  if (!room) return res.redirect('/');
  res.redirect(`/r/${room.id}?code=${room.code}`);
});

app.get('/r/:id', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

function broadcast(room, message) {
  const data = JSON.stringify(message);
  for (const client of room.clients || []) {
    if (client.socket.readyState === client.socket.OPEN) client.socket.send(data);
  }
}

function makeClip(msg, source) {
  if (msg.kind === 'text') {
    if (typeof msg.text !== 'string') return null;
    const text = msg.text.slice(0, MAX_TEXT_LENGTH);
    if (!text.trim()) return null;
    return { id: randomUUID().slice(0, 12), kind: 'text', text, source, ts: Date.now() };
  }

  if (msg.kind === 'image' || msg.kind === 'file') {
    if (typeof msg.dataUrl !== 'string' || !msg.dataUrl.startsWith('data:')) return null;
    const size = Math.floor((msg.dataUrl.length * 3) / 4);
    if (size > MAX_FILE_BYTES) return null;
    return {
      id: randomUUID().slice(0, 12),
      kind: msg.kind,
      dataUrl: msg.dataUrl,
      fileName: String(msg.fileName || (msg.kind === 'image' ? 'image.png' : 'file')).slice(0, 200),
      mime: String(msg.mime || 'application/octet-stream').slice(0, 100),
      source,
      ts: Date.now()
    };
  }

  return null;
}

const AI_ACTIONS = {
  ocr: 'Extract every piece of text from this image exactly as it appears. Preserve line breaks and layout order.',
  translate_zh: 'Translate the following text into Simplified Chinese. Preserve code blocks and formatting. Output only the translation.',
  translate_en: 'Translate the following text into English. Preserve code blocks and formatting. Output only the translation.',
  format: 'Clean up the formatting of the following content. Preserve meaning and code. Output only the cleaned result.',
  summary: 'Summarize the following content into concise key points in the same language as the input.',
  markdown: 'Convert the following content into clean, well-structured Markdown.',
  explain: 'Explain the following content as if to a developer. Be concise and practical.'
};

async function runAiAction(msg, room) {
  const baseSettings = resolveAiSettings();
  const overrides = msg.ai || {};
  const settings = {
    ...baseSettings,
    ...(overrides.apiKey ? { apiKey: overrides.apiKey } : {}),
    ...(overrides.baseUrl ? { baseUrl: overrides.baseUrl.replace(/\/$/, '') } : {}),
    ...(overrides.model ? { model: overrides.model } : {})
  };
  if (!settings.apiKey) throw new Error('未配置 API Key，AI 动作不可用');

  const action = AI_ACTIONS[msg.action] ? msg.action : 'format';
  const clip = room.clips.find((c) => c.id === msg.clipId) || room.clips[room.clips.length - 1];
  if (!clip) throw new Error('没有可处理的内容');
  if (clip.kind === 'file') throw new Error('暂不支持处理文件，请发送文本或图片');

  const base = settings.baseUrl;
  const model = settings.model;
  const prompt = AI_ACTIONS[action];
  const content = clip.kind === 'image'
    ? [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: clip.dataUrl } }]
    : [{ type: 'text', text: `${prompt}\n\n${clip.text || ''}` }];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);

  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${settings.apiKey}`
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content }],
        max_tokens: settings.maxTokens
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`AI 请求失败 (${response.status}): ${body.slice(0, 200)}`);
    }

    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text) throw new Error('AI 返回为空');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (socket, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const roomId = url.searchParams.get('room') || '';
  const code = url.searchParams.get('code') || '';
  const name = (url.searchParams.get('name') || '设备').slice(0, 40);
  const room = rooms.get(roomId);

  if (!room || room.code !== code) {
    socket.close(4001, 'invalid room or code');
    return;
  }

  room.lastSeen = Date.now();
  const client = { socket, name };
  room.clients.push(client);
  room.devices.add(name);
  broadcast(room, { type: 'system', text: `${name} 已连接`, ts: Date.now() });

  socket.send(JSON.stringify({ type: 'ready', roomId: room.id, clips: room.clips }));

  socket.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'clip') {
      const clip = makeClip(msg, name);
      if (!clip) {
        socket.send(JSON.stringify({ type: 'error', text: '内容无效或过大' }));
        return;
      }
      room.clips.push(clip);
      if (room.clips.length > MAX_CLIPS) room.clips.splice(0, room.clips.length - MAX_CLIPS);
      broadcast(room, { type: 'clip', clip });
    } else if (msg.type === 'clear') {
      room.clips = [];
      broadcast(room, { type: 'clear', ts: Date.now() });
    } else if (msg.type === 'ai') {
      try {
        const text = await runAiAction(msg, room);
        broadcast(room, {
          type: 'ai_result',
          clipId: msg.clipId || null,
          action: msg.action,
          text,
          source: name,
          ts: Date.now()
        });
      } catch (err) {
        socket.send(JSON.stringify({ type: 'ai_error', text: err.message }));
      }
    }
  });

  socket.on('close', () => {
    room.clients = room.clients.filter((c) => c.socket !== socket);
    broadcast(room, { type: 'system', text: `${name} 已断开`, ts: Date.now() });
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const addresses = [...new Set([getLanIp(), '127.0.0.1'])];
  console.log('ClipBridge is running');
  for (const address of addresses) console.log(`  http://${address}:${PORT}`);
  if (process.env.LAN_HOST) console.log(`  http://${process.env.LAN_HOST}:${PORT}`);
});
