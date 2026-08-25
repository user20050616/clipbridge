import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const BASE_URL = (process.env.CLIPBRIDGE_BASE_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const server = new McpServer({ name: 'clipbridge', version: '0.1.0' });

async function request(path, options = {}) {
  const response = await fetch(`${BASE_URL}${path}`, {
    headers: { 'content-type': 'application/json' },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function textResult(data) {
  return {
    content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }]
  };
}

function summarizeClip(clip) {
  if (clip.kind === 'text') {
    return {
      id: clip.id,
      kind: 'text',
      text: clip.text,
      source: clip.source,
      ts: clip.ts
    };
  }
  return {
    id: clip.id,
    kind: clip.kind,
    fileName: clip.fileName,
    mime: clip.mime,
    sizeBytes: Math.floor((clip.dataUrl.length * 3) / 4),
    source: clip.source,
    ts: clip.ts
  };
}

server.tool('create_room', 'Create a new ClipBridge room and return its pairing URL.', {}, async () => {
  const data = await request('/api/rooms', { method: 'POST' });
  return textResult({ id: data.id, code: data.code, url: data.url });
});

server.tool('list_rooms', 'List active ClipBridge rooms on the server.', {}, async () => {
  const data = await request('/api/rooms');
  return textResult(data.rooms);
});

server.tool(
  'get_room',
  'Get room details and its latest clipboard entries.',
  { room_id: z.string(), code: z.string() },
  async ({ room_id, code }) => {
    const room = await request(`/api/rooms/${encodeURIComponent(room_id)}?code=${encodeURIComponent(code)}`);
    const clips = await request(`/api/rooms/${encodeURIComponent(room_id)}/clips?code=${encodeURIComponent(code)}`);
    return textResult({
      id: room.id,
      code: room.code,
      url: room.url,
      clips: clips.clips.slice(0, 10).map(summarizeClip)
    });
  }
);

server.tool(
  'list_clips',
  'List the latest clipboard entries in a room.',
  { room_id: z.string(), code: z.string(), limit: z.number().int().min(1).max(50).optional() },
  async ({ room_id, code, limit = 10 }) => {
    const data = await request(`/api/rooms/${encodeURIComponent(room_id)}/clips?code=${encodeURIComponent(code)}`);
    return textResult(data.clips.slice(0, limit).map(summarizeClip));
  }
);

server.tool(
  'send_text',
  'Send text to a ClipBridge room so other devices can copy it.',
  { room_id: z.string(), code: z.string(), text: z.string() },
  async ({ room_id, code, text }) => {
    const data = await request(`/api/rooms/${encodeURIComponent(room_id)}/clips`, {
      method: 'POST',
      body: JSON.stringify({ code, kind: 'text', text, source: 'MCP' })
    });
    return textResult({ ok: true, clipId: data.clip.id });
  }
);

server.tool(
  'send_image',
  'Send an image data URL to a ClipBridge room.',
  { room_id: z.string(), code: z.string(), data_url: z.string(), file_name: z.string().optional() },
  async ({ room_id, code, data_url, file_name = 'image.png' }) => {
    const data = await request(`/api/rooms/${encodeURIComponent(room_id)}/clips`, {
      method: 'POST',
      body: JSON.stringify({ code, kind: 'image', dataUrl: data_url, fileName: file_name, mime: 'image/png', source: 'MCP' })
    });
    return textResult({ ok: true, clipId: data.clip.id });
  }
);

server.tool(
  'clear_room',
  'Clear all clipboard entries in a room.',
  { room_id: z.string(), code: z.string() },
  async ({ room_id, code }) => {
    await request(`/api/rooms/${encodeURIComponent(room_id)}/clear`, {
      method: 'POST',
      body: JSON.stringify({ code })
    });
    return textResult({ ok: true });
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
