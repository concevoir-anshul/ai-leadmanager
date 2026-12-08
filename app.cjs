// Startup file for cPanel "Setup Node.js App" (Phusion Passenger) and other hosts
// that load a CommonJS entry point. It checks the Node version, then starts the app.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
  console.error(`LeadPilot needs Node.js 22.5 or newer (this server has ${process.versions.node}). ` +
    'In cPanel → Setup Node.js App, pick Node.js 22 or later.');
  process.exit(1);
}
process.removeAllListeners('warning'); // silence the node:sqlite "experimental" notice in logs
import('./src/server.js').catch((err) => {
  console.error('LeadPilot failed to start:', err);
  process.exit(1);
});
