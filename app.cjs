'use strict';

// cPanel "Setup Node.js App" (Phusion Passenger) Production Entrypoint
// Set "Application startup file" in cPanel to: app.js (or app.cjs)
process.env.NODE_ENV = 'production';

if (typeof PhusionPassenger !== 'undefined') {
  PhusionPassenger.configure({ autoInstall: false });
}

const fs = require('fs');
const path = require('path');

// Ensure working directory is always the app root even when launched by Phusion Passenger
try {
  process.chdir(__dirname);
} catch {
  // ignore if chdir is restricted
}

const serverBundle = path.join(__dirname, 'dist', 'server.cjs');
if (!fs.existsSync(serverBundle)) {
  throw new Error(
    'Production server bundle (dist/server.cjs) not found. Run "npm run build" before starting.'
  );
}

require(serverBundle);
