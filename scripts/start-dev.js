const net = require('net');
const { spawn } = require('child_process');
const path = require('path');

function isViteRunning() {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: 5173 });
    socket.setTimeout(750);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(false));
  });
}

async function start() {
  if (await isViteRunning()) {
    console.log('Development mode is already running at http://localhost:5173.');
    console.log('The existing app was left open; use its current terminal or start a new app only after closing it.');
    return;
  }

  const child = spawn(
    process.execPath,
    [
      path.join(__dirname, '..', 'node_modules', 'concurrently', 'dist', 'bin', 'concurrently.js'),
      '--kill-others-on-fail',
      'npm run dev --prefix react-ui',
      'npm run electron-dev'
    ],
    { stdio: 'inherit', env: process.env }
  );

  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code || 0);
  });
}

start().catch((error) => {
  console.error('Could not start development mode:', error);
  process.exit(1);
});
