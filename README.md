# AI SIP Voice Agent

Connects a standard SIP extension (Asterisk, FreePBX, 3CX, FusionPBX, or cloud SIP trunks) to the **Google Gemini Live API** (`gemini-4-live`) for real-time bilingual **Bengali (বাংলা) and English** voice conversations.

## Key Capabilities

- **Zero-Native-Dependency VoIP Engine**: Pure Node.js 22+ RFC 3261 SIP User Agent (UDP & TCP) and RTP media server—runs identically on Windows, macOS, Linux, and Docker without `node-gyp` build issues.
- **NAT Traversal**: STUN discovery (`stun.l.google.com:19302`), RFC 3581 `rport` signaling mapping, Symmetric RTP source latching, and periodic SIP `OPTIONS` / `REGISTER` keep-alives so audio works reliably behind home/office routers without a public IP.
- **Low-Latency Audio Transcoding**:
  - Inbound: `8kHz G.711 (PCMU / PCMA)` → `16kHz 16-bit PCM` (4-tap Catmull-Rom upsampling) → Gemini Live API.
  - Outbound: `24kHz PCM` from Gemini Live → `8kHz G.711` (7-tap FIR anti-aliased downsampler) → 20ms paced RTP stream.
- **Instant Barge-In**: Flushes queued outbound RTP audio immediately on Gemini server interruption or local caller VAD energy detection.
- **Call Transfer (`REFER`)**: Supports transferring calls to a human extension (e.g. `101`) either manually from the dashboard or automatically when Gemini invokes the `transfer_to_human` tool.
- **Built-In Browser Mic Test**: Test your system prompt, voice, and Bengali/English conversation directly from the dashboard microphone without needing an active SIP call.

---

## 1. Running Locally on a PC (Windows / macOS / Linux Behind NAT)

1. Install **Node.js 22+** (`node -v`).
2. Copy the environment template and set your Gemini API key:
   ```bash
   cp .env.example .env
   ```
   Edit `.env` and set `GEMINI_API_KEY="your-key-here"`.
3. Install dependencies and start the development server:
   ```bash
   npm install
   npm run dev
   ```
4. Open **`http://localhost:3000`** in your browser.
5. Go to **Configuration**, enter your SIP Server IP/Domain, Port (`5060`), Extension Username, Password, Voice, Language (`Bengali & English`), Transfer Extension (`101`), and System Prompt, then click **Save & Apply**.

> **Local NAT Note:** Keep `Public IP Override` blank on a local PC. The SIP engine will automatically discover your router mapping via STUN + `rport` and latch return RTP audio with Symmetric RTP.

---

## 2. Migrating to an Ubuntu VPS (Docker or Git)

### Option A: Docker Compose (Recommended for Ubuntu VPS)

1. SSH into your Ubuntu VPS (`22.04` / `24.04`) and install Docker:
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
2. Clone the repository and copy your `.env` (and optional `data/config.json`):
   ```bash
   git clone <your-repo-url> ai-sip-voice-agent
   cd ai-sip-voice-agent
   cp .env.example .env
   nano .env
   ```
   Set `GEMINI_API_KEY` and optionally `PUBLIC_IP=<your-vps-public-ip>`.
3. Open firewall ports (`ufw`):
   ```bash
   sudo ufw allow 3000/tcp
   sudo ufw allow 5060/udp
   sudo ufw allow 5060/tcp
   sudo ufw allow 10000:10100/udp
   ```
4. Build and start the container:
   ```bash
   docker compose up -d --build
   docker compose logs -f
   ```
5. Access the control panel at `http://<your-vps-ip>:3000` (recommended: put Nginx/Caddy with HTTPS in front of port `3000`).

### Option B: Direct Node.js 22+ on Ubuntu VPS

```bash
git clone <your-repo-url> ai-sip-voice-agent
cd ai-sip-voice-agent
cp .env.example .env
# Add GEMINI_API_KEY to .env
npm ci
npm run build
NODE_ENV=production npm start
```
