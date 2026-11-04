const { app, BrowserWindow, ipcMain, safeStorage, shell, dialog, clipboard } = require('electron');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const WebSocket = require('ws');

app.setName('Exaroshell');
let window;
let token = '';
let socket;
let reconnect;
const workers = new Set();
const tokenFile = () => path.join(app.getPath('userData'), 'api-token');
const legacyTokenFile = () => path.join(app.getPath('userData'), 'token.bin');
const validToken = value => typeof value === 'string' && /^[!-~]{1,4096}$/.test(value);

async function saveToken(value) {
  await fs.mkdir(app.getPath('userData'), { recursive: true, mode: 0o700 });
  const temporary = tokenFile() + '.' + randomUUID();
  try {
    await fs.writeFile(temporary, value, { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, tokenFile());
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function loadToken() {
  try {
    const value = await fs.readFile(tokenFile(), 'utf8');
    return validToken(value) ? value : '';
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  // Earlier versions used Electron encryption. Read it once if available.
  let legacy;
  try {
    legacy = await fs.readFile(legacyTokenFile());
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
  if (!safeStorage.isEncryptionAvailable()) return '';
  let value;
  try { value = safeStorage.decryptString(legacy); } catch { return ''; }
  if (!validToken(value)) return '';
  await saveToken(value);
  await fs.rm(legacyTokenFile(), { force: true });
  return value;
}

function run(payload) {
  return new Promise((resolve, reject) => {
    const binary = process.platform === 'win32' ? 'exaroshell-core.exe' : 'exaroshell-core';
    const binaryPath = app.isPackaged
      ? path.join(process.resourcesPath, binary)
      : path.join(__dirname, '..', 'target', 'debug', binary);
    const child = spawn(binaryPath, [], {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    });
    workers.add(child);
    const chunks = [];
    let size = 0;
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 80 * 1024 * 1024) {
        child.kill();
        reject(new Error('Ответ слишком большой'));
      } else {
        chunks.push(chunk);
      }
    });
    child.on('close', code => {
      workers.delete(child);
      if (code !== 0) return reject(new Error('Модуль Rust завершился с ошибкой'));
      try {
        const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!reply.ok) return reject(new Error(reply.error));
        resolve(reply.data);
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

function authenticated(payload) {
  if (!token) throw new Error('Подключи аккаунт exaroton');
  return run({ ...payload, token });
}

function stopStream() {
  clearTimeout(reconnect);
  const previous = socket;
  socket = null;
  previous?.terminate();
}

function stream(id, channel, online) {
  stopStream();
  if (!id || !token) return;
  if (!/^[A-Za-z0-9]+$/.test(id)) throw new Error('Неверный ID сервера');
  const connect = () => {
    const ws = new WebSocket('wss://api.exaroton.com/v1/servers/' + id + '/websocket', {
      headers: { Authorization: 'Bearer ' + token }, handshakeTimeout: 10000,
      maxPayload: 1024 * 1024,
    });
    socket = ws;
    const streams = channel === 'console' ? ['console'] : channel === 'overview' ? ['tick', 'stats', 'heap'] : [];
    const subscribed = new Set();
    let ready = false;
    function subscribe() {
      if (!ready || !online) return;
      for (const name of streams) {
        if (subscribed.has(name)) continue;
        subscribed.add(name);
        ws.send(JSON.stringify({ stream: name, type: 'start', ...(name === 'console' ? { data: { tail: 200 } } : {}) }));
      }
    }
    ws.on('message', raw => {
      if (socket !== ws || !window || window.isDestroyed()) return;
      let event;
      try { event = JSON.parse(raw.toString()); } catch { return; }
      if (event.type === 'ready') {
        ready = true;
        window.webContents.send('stream:event', { id, event: { type: 'ready' } });
      }
      if (event.stream === 'status') {
        online = event.data?.status === 1;
        if (!online) subscribed.clear();
      }
      if (event.type === 'disconnected') subscribed.clear();
      if (event.type === 'connected' || event.type === 'ready' || event.stream === 'status') subscribe();
      if (event.stream) window.webContents.send('stream:event', { id, event });
    });
    ws.on('error', () => {});
    ws.on('close', () => {
      if (socket !== ws || !window || window.isDestroyed()) return;
      window.webContents.send('stream:event', { id, event: { type: 'retry' } });
      reconnect = setTimeout(connect, 5000);
    });
  };
  connect();
}

ipcMain.handle('auth:state', () => ({ connected: Boolean(token) }));
ipcMain.handle('auth:connect', async (_event, value) => {
  if (!validToken(value)) throw new Error('Неверный формат токена');
  const account = await run({ kind: 'api', method: 'GET', path: '/account/', token: value });
  await saveToken(value);
  await fs.rm(legacyTokenFile(), { force: true });
  stopStream();
  token = value;
  return account;
});
ipcMain.handle('auth:disconnect', async () => {
  await fs.rm(legacyTokenFile(), { force: true });
  await fs.rm(tokenFile(), { force: true });
  stopStream();
  token = '';
});
ipcMain.handle('api', (_event, method, route, body, mode) => authenticated({
  kind: 'api', method, path: route, body, mode,
}));
ipcMain.handle('modrinth', (_event, route) => run({ kind: 'modrinth', path: route }));
ipcMain.handle('install', (_event, server, directory, file) =>
  authenticated({ kind: 'install', server, directory, file }));
ipcMain.handle('stream', (_event, id, channel, online) => stream(id, channel, online));
ipcMain.handle('clipboard', (_event, value) => clipboard.writeText(String(value)));
ipcMain.handle('external', (_event, value) => {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
    !['exaroton.com', 'mclo.gs', 'modrinth.com'].includes(url.hostname)) {
    throw new Error('Этот адрес не поддерживается');
  }
  return shell.openExternal(url.href);
});
ipcMain.handle('file:upload', async (_event, route) => {
  const selection = await dialog.showOpenDialog(window, { properties: ['openFile'] });
  if (selection.canceled) return false;
  const local = selection.filePaths[0];
  const name = path.basename(local);
  if (/[\\/\x00-\x1f]/.test(name)) throw new Error('Неподдерживаемое имя файла');
  const answer = await dialog.showMessageBox(window, {
    type: 'question', message: 'Загрузить ' + name + '?',
    detail: 'Файл с таким именем на сервере будет заменён.',
    buttons: ['Отмена', 'Загрузить'], cancelId: 0, defaultId: 0,
  });
  if (answer.response !== 1) return false;
  await authenticated({ kind: 'upload', path: route + encodeURIComponent(name) + '/', local });
  return true;
});
ipcMain.handle('file:download', async (_event, route, name) => {
  const choice = await dialog.showSaveDialog(window, { defaultPath: path.basename(name) });
  if (choice.canceled) return false;
  await authenticated({ kind: 'download', path: route, local: choice.filePath });
  return true;
});

function openWindow() {
  window = new BrowserWindow({
    width: 1160, height: 780, minWidth: 700, minHeight: 520,
    title: 'Exaroshell', icon: path.join(__dirname, 'icon.svg'), backgroundColor: '#121316',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true },
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('closed', stopStream);
  window.loadFile(path.join(__dirname, 'index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(async () => {
    try { token = await loadToken(); } catch (error) {
      console.error('Не удалось прочитать локальный токен:', error.code ?? error.name);
    }
    openWindow();
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) openWindow(); });
  });
}
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => {
  stopStream();
  for (const worker of workers) worker.kill();
});
