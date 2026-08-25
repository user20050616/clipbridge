# ClipBridge
[English](README.md) | [中文说明](README.zh-CN.md)


LAN-first clipboard bridge with AI actions. Copy text, an image, or a file on one device and use it on another device without a cloud, an account, or a phone app.

![ClipBridge demo](yanshi.gif)

## Features

- Create a room, get a 6-digit pairing code and a QR code
- Open the room URL on a phone browser or another computer
- Send text, images, and files in real time over WebSocket
- Clipboard history with copy and download actions
- Local text actions: extract URLs, clean blank lines, upper/lower case
- Optional AI actions: OCR, translation, formatting, summary, Markdown, explain
- Electron tray desktop client with native clipboard monitoring
- MCP server so AI coding agents can read/write room content
- Multi-interface address picker for Wi-Fi, Ethernet, USB tethering, Bluetooth PAN, and phone hotspot
- Web UI panel for configuring the AI API key locally with a masked password field
- Self-hosted, LAN-only by default
- The web UI auto-detects the browser language and includes an EN/中文 switch

## Quick Start

```bash
npm install
npm start
```

Open `http://<your-lan-ip>:8787` from the host computer, create a room, and scan the QR code with your phone.

The server prints its LAN URLs on startup. Set `LAN_HOST` if auto-detection picks the wrong interface.

## Newbie Quick Start (Windows)

1. Double-click `start-server.bat`; the browser opens the home page automatically.
2. Click 创建房间 to create a room.
3. Phone: scan the QR code. Computer: open `http://<server-ip>:8787` and type the 6-digit room code, or open a short link like `http://<server-ip>:8787/j/123456`.

## Connection Modes

ClipBridge works over any IP link, so it also works with no internet:

- The web UI prefers the address you used to open the page, and you can override it in the address selector.
- Phone hotspot: no internet required. Connect the computer to the phone's hotspot, then select the hotspot interface address in the web UI.
- Bluetooth network sharing: enable Bluetooth tethering on the phone, connect the PC over Bluetooth PAN, then select the Bluetooth interface address.
- USB tethering: connect the phone with a normal USB data cable (not an Ethernet cable), enable USB tethering on the phone, then select the Remote NDIS / USB address. Android usually works out of the box; iPhone needs iTunes drivers and Personal Hotspot over USB.
- Ethernet switch: if lab computers share a switch but internet or DHCP is disabled, assign static IPs on the same subnet, for example `192.168.50.2` and `192.168.50.3` with a `/24` mask. LAN traffic still works without internet.
- Direct Ethernet: two modern NICs can talk over a single Ethernet cable without a switch.

When DHCP is unavailable, Windows assigns link-local `169.254.x.x` addresses automatically. You can pick that address in the web UI if no static IP is configured. If the network adapter or switch port is administratively disabled, there is no physical channel left to transfer data.

In the address selector, the options are grouped by connection type: Wi-Fi, wired, Bluetooth sharing, USB sharing, and computer hotspot. Virtual adapters are listed separately under "虚拟网卡（通常不可用）"; they usually cannot be reached from a phone or another computer. Pick the address of the network that the other device is actually connected to.

The selector only lists network adapters that currently have an IPv4 address. A Bluetooth or wired option will appear only after that adapter is connected. Common types that are not present are shown as disabled hints, for example "USB 网络共享（未连接数据线）".


Short links such as `/j/123456` work as an easy entry for computers; they redirect to the full room URL automatically.
## Desktop Client

The Electron tray app monitors the system clipboard and syncs text and images to the paired room:

```bash
npm run desktop
```

Pair it with the room URL from the web app. Toggle "自动写入剪贴板" to decide whether incoming content is written to the system clipboard automatically.

## MCP Server

The MCP server exposes ClipBridge rooms to AI coding agents such as Claude Code, Codex, and Cursor:

```bash
node mcp/server.js
```

Register it in your MCP config:

```json
{
  "mcpServers": {
    "clipbridge": {
      "command": "node",
      "args": ["mcp/server.js"],
      "env": {
        "CLIPBRIDGE_BASE_URL": "http://127.0.0.1:8787"
      }
    }
  }
}
```

Available tools: `create_room`, `list_rooms`, `get_room`, `list_clips`, `send_text`, `send_image`, `clear_room`.

### Codex

Add the following table to `~/.codex/config.toml`, using an absolute path to `mcp/server.js`:

```toml
[mcp_servers.clipbridge]
command = "node"
args = ["<your-project-path>/mcp/server.js"]
env = { CLIPBRIDGE_BASE_URL = "http://<server-ip>:8787" }
enabled = true
```


Each user replaces `<your-project-path>` with the path on their own computer, and `CLIPBRIDGE_BASE_URL` with the address they use to open ClipBridge. The web UI generates this template per user.
Run `codex mcp list` to confirm it is registered, then start a new Codex session. Codex can call tools such as `create_room`, `send_text`, and `list_clips` to read and write the clipboard bridge.

## AI Actions

AI actions are optional and use any OpenAI-compatible chat completions endpoint:

Open `http://127.0.0.1:8787` on the host computer, enter the room, and use the "AI Settings" panel to configure the API key, base URL, and model. The panel includes presets for OpenAI, DeepSeek, Kimi, Qwen, GLM, SiliconFlow, OpenRouter, Groq, Mistral, xAI, Ollama, and LM Studio, with matching model lists. The "AI Agent Setup" panel shows the Codex MCP configuration with a copy button.

Each browser saves its own AI settings locally in `localStorage`; the API key is masked while typing and is sent to the server only when an AI action runs. The server host can still configure a global key through environment variables or `.clipbridge-config.json`.

Environment variables still work as a fallback:

```bash
cp .env.example .env
AI_API_KEY=sk-...
AI_BASE_URL=https://api.openai.com/v1
AI_MODEL=gpt-4o-mini
npm start
```

The API key stays on the server and is never sent to the browser.

## Architecture

- Node.js + Express static server
- `ws` for real-time room broadcasts
- In-memory rooms and history (100 clips max, 20 MB per file)
- Plain HTML/CSS/JS mobile-first web app
- PWA manifest and service worker included
- Electron tray client in `desktop/`
- MCP server in `mcp/`

## Roadmap

- End-to-end encryption between paired devices
- Persistent history with SQLite
- Pairing confirmation before automatic clipboard writes
- BLE pairing/discovery through a native companion app

## License

MIT
