export function DeploymentGuide() {
  return (
    <div className="space-y-8 max-w-4xl">
      <div className="border-b border-slate-200 pb-5">
        <h2 className="text-xl font-semibold text-slate-900">
          Git Deploy, Local PC &amp; Ubuntu VPS Guide
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          Push directly via Git to publish, or deploy on a local PC or Ubuntu VPS with Docker.
        </p>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <h3 className="text-base font-semibold text-slate-900">
          01. Git Push &amp; cPanel / Custom Domain Deployment
        </h3>
        <p className="text-sm text-slate-600 leading-relaxed">
          Built-in Username/Email &amp; Password authentication works immediately on custom domains (such as <span className="font-mono text-xs text-slate-900">sipbot.clicknet.bd</span>) with zero external OAuth setup.
        </p>
        <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-800">{`npm install
npm run build
NODE_ENV=production node app.cjs`}</pre>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <h3 className="text-base font-semibold text-slate-900">
          02. Local PC Testing (Windows / macOS / Linux behind NAT)
        </h3>
        <p className="text-sm text-slate-600 leading-relaxed">
          STUN discovery, RFC 3581 <span className="font-mono text-xs text-slate-900">rport</span>, Symmetric RTP latching, and periodic SIP <span className="font-mono text-xs text-slate-900">OPTIONS</span> keep-alives run automatically with no public IP or router port forwarding needed.
        </p>
        <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-800">{`git clone <your-repo-url> ai-sip-voice-agent
cd ai-sip-voice-agent
cp .env.example .env
# Add GEMINI_API_KEY or GEMINI_API_KEYS inside .env
npm install
npm run dev
# Open http://localhost:3000`}</pre>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <h3 className="text-base font-semibold text-slate-900">
          03. Production Migration to Ubuntu VPS (Docker Host Networking)
        </h3>
        <p className="text-sm text-slate-600 leading-relaxed">
          On an Ubuntu VPS, Docker uses <span className="font-mono text-xs text-slate-900">network_mode: host</span> so SIP UDP/TCP signaling and dynamic RTP media ports (10000–10100/udp) pass through with zero NAT translation overhead.
        </p>
        <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-800">{`# 1. Install Docker & Docker Compose on Ubuntu 24.04
curl -fsSL https://get.docker.com | sh

# 2. Clone project & configure .env
git clone <your-repo-url> ai-sip-voice-agent
cd ai-sip-voice-agent
cp .env.example .env
# Set GEMINI_API_KEY (or GEMINI_API_KEYS) and PUBLIC_IP=<your-vps-ip> in .env

# 3. Allow dashboard + SIP/RTP firewall ports
sudo ufw allow 3000/tcp
sudo ufw allow 5060/udp
sudo ufw allow 5060/tcp
sudo ufw allow 10000:10100/udp

# 4. Build & start container
docker compose up -d --build
docker compose logs -f`}</pre>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <h3 className="text-base font-semibold text-slate-900">
          04. Direct Node.js 22+ systemd Service (Alternative to Docker)
        </h3>
        <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-800">{`npm ci
npm run build
NODE_ENV=production npm start`}</pre>
      </section>
    </div>
  );
}
