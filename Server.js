const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 50;

const players = new Map(); // id -> { id, nick, lvl, adm, x, y, z, yaw, held, ws }
const builds = [];         // list of placed building pieces
let nextId = 1;

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(`Rust Mobile Server OK | Online: ${players.size}/${MAX_PLAYERS}`);
});

const wss = new WebSocketServer({ server });

function broadcast(data, exceptId = null) {
  const raw = JSON.stringify(data);
  for (const [id, p] of players.entries()) {
    if (id !== exceptId && p.ws.readyState === 1) {
      p.ws.send(raw);
    }
  }
}

wss.on('connection', (ws) => {
  if (players.size >= MAX_PLAYERS) {
    ws.send(JSON.stringify({ type: 'error', msg: 'Сервер заполнен (50/50)' }));
    ws.close();
    return;
  }

  const id = nextId++;
  const player = {
    id,
    nick: `Игрок_${id}`,
    lvl: 1,
    adm: false,
    x: 0, y: 2, z: 0, yaw: 0, held: 'rock',
    ws,
  };
  players.set(id, player);

  // Send welcome packet with player id, online list, and existing buildings
  const existing = [];
  for (const [pid, p] of players.entries()) {
    if (pid !== id) {
      existing.push({ id: pid, nick: p.nick, lvl: p.lvl, adm: p.adm, x: p.x, y: p.y, z: p.z, yaw: p.yaw, held: p.held });
    }
  }
  ws.send(JSON.stringify({ type: 'welcome', id, online: players.size, max: MAX_PLAYERS, players: existing, builds }));

  ws.on('message', (buf) => {
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }

    if (msg.type === 'join') {
      player.nick = String(msg.nick || player.nick).slice(0, 18);
      player.lvl = Number(msg.lvl) || 1;
      player.adm = !!msg.adm;
      broadcast({ type: 'player_join', id, nick: player.nick, lvl: player.lvl, adm: player.adm, online: players.size }, id);
      broadcast({ type: 'chat', sys: true, text: `${player.nick} зашёл на сервер (${players.size}/${MAX_PLAYERS})` });
    } else if (msg.type === 'move') {
      player.x = +msg.x || 0;
      player.y = +msg.y || 0;
      player.z = +msg.z || 0;
      player.yaw = +msg.yaw || 0;
      player.held = String(msg.held || 'rock');
      broadcast({ type: 'move', id, x: player.x, y: player.y, z: player.z, yaw: player.yaw, held: player.held }, id);
    } else if (msg.type === 'chat') {
      const text = String(msg.text || '').trim().slice(0, 160);
      if (!text) return;
      broadcast({ type: 'chat', id, nick: player.nick, lvl: player.lvl, adm: player.adm, text });
    } else if (msg.type === 'build' && msg.data) {
      builds.push(msg.data);
      if (builds.length > 2000) builds.shift();
      broadcast({ type: 'build', id, data: msg.data }, id);
    } else if (msg.type === 'voice_sig' && msg.to) {
      const target = players.get(Number(msg.to));
      if (target && target.ws.readyState === 1) {
        target.ws.send(JSON.stringify({ type: 'voice_sig', from: id, data: msg.data }));
      }
    }
  });

  ws.on('close', () => {
    players.delete(id);
    broadcast({ type: 'player_leave', id, online: players.size });
    broadcast({ type: 'chat', sys: true, text: `${player.nick} вышел (${players.size}/${MAX_PLAYERS})` });
  });
});

server.listen(PORT, () => {
  console.log(`Rust Mobile WS server listening on port ${PORT} (max ${MAX_PLAYERS} players)`);
});