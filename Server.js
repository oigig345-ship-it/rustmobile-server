const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 50;

// Строгий список единственных двух админов (без учёта регистра)
const ADMINS = new Set(['yt_biba', 'yt_boba']);
const isAdminNick = (nick) => ADMINS.has(String(nick || '').trim().toLowerCase());

const players = new Map(); // id -> { id, nick, nickKey, lvl, adm, x, y, z, yaw, held, armor, ws }
const activeNicks = new Set(); // lowercase nicknames currently online (no duplicates allowed)
const builds = []; // list of placed building pieces
const deathBags = new Map(); // bagId -> { id, x, y, z, items, owner }
let nextBagId = 1;
let nextId = 1;

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(`Rust Mobile Server OK | Online: ${players.size}/${MAX_PLAYERS} | Admins: Yt_Biba, Yt_Boba`);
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

function serializePlayer(p) {
  return {
    id: p.id,
    nick: p.nick,
    lvl: p.lvl,
    adm: p.adm,
    x: p.x,
    y: p.y,
    z: p.z,
    yaw: p.yaw,
    held: p.held,
    armor: p.armor,
  };
}

wss.on('connection', (ws) => {
  if (players.size >= MAX_PLAYERS) {
    ws.send(JSON.stringify({ type: 'error', code: 'SERVER_FULL', msg: 'Сервер заполнен (50/50)' }));
    ws.close();
    return;
  }

  const id = nextId++;
  let joined = false;
  const player = {
    id,
    nick: '',
    nickKey: '',
    lvl: 1,
    adm: false,
    x: 0,
    y: 2,
    z: 0,
    yaw: 0,
    held: 'rock',
    armor: 'none',
    ws,
  };

  ws.on('message', (buf) => {
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }

    if (msg.type === 'join') {
      const rawNick = String(msg.nick || '').trim().slice(0, 18);
      const nickKey = rawNick.toLowerCase();

      if (rawNick.length < 2) {
        ws.send(JSON.stringify({ type: 'error', code: 'BAD_NICK', msg: 'Ник слишком короткий (минимум 2 символа)' }));
        ws.close();
        return;
      }

      // Жёсткий запрет одинаковых ников (один ник нельзя использовать дважды одновременно)
      if (activeNicks.has(nickKey) && nickKey !== player.nickKey) {
        ws.send(JSON.stringify({ type: 'error', code: 'NICK_TAKEN', msg: `Ник «${rawNick}» уже занят на сервере!` }));
        ws.close();
        return;
      }

      if (joined && player.nickKey) activeNicks.delete(player.nickKey);

      player.nick = rawNick;
      player.nickKey = nickKey;
      player.lvl = Number(msg.lvl) || 1;
      player.adm = isAdminNick(rawNick); // только сервер решает, кто админ
      player.x = +msg.x || 0;
      player.y = +msg.y || 2;
      player.z = +msg.z || 0;
      player.yaw = +msg.yaw || 0;
      player.held = String(msg.held || 'rock');
      player.armor = String(msg.armor || 'none');

      activeNicks.add(nickKey);
      players.set(id, player);
      joined = true;

      const existing = [];
      for (const [pid, p] of players.entries()) {
        if (pid !== id) existing.push(serializePlayer(p));
      }

      ws.send(JSON.stringify({
        type: 'welcome',
        id,
        adm: player.adm,
        online: players.size,
        max: MAX_PLAYERS,
        players: existing,
        builds,
        bags: Array.from(deathBags.values()),
      }));

      broadcast({ type: 'join', ...serializePlayer(player), online: players.size }, id);
      broadcast({
        type: 'chat',
        sys: true,
        text: `${player.adm ? '👑 ' : ''}${player.nick} зашёл на сервер (${players.size}/${MAX_PLAYERS})`,
      });
      return;
    }

    if (!joined) return;

    if (msg.type === 'move') {
      player.x = +msg.x || 0;
      player.y = +msg.y || 0;
      player.z = +msg.z || 0;
      player.yaw = +msg.yaw || 0;
      if (msg.held) player.held = String(msg.held);
      if (msg.armor) player.armor = String(msg.armor);
      broadcast({
        type: 'move',
        id,
        nick: player.nick,
        x: player.x,
        y: player.y,
        z: player.z,
        yaw: player.yaw,
        held: player.held,
        armor: player.armor,
      }, id);
    } else if (msg.type === 'chat') {
      const text = String(msg.text || '').trim().slice(0, 160);
      if (!text) return;
      broadcast({ type: 'chat', id, nick: player.nick, lvl: player.lvl, adm: player.adm, text });
    } else if (msg.type === 'build' && msg.data) {
      builds.push(msg.data);
      if (builds.length > 2000) builds.shift();
      broadcast({ type: 'build', id, data: msg.data }, id);
    } else if (msg.type === 'damage' && msg.to) {
      const target = players.get(Number(msg.to));
      if (target && target.ws.readyState === 1) {
        const dmg = Math.max(1, Math.min(200, Number(msg.dmg) || 0));
        target.ws.send(JSON.stringify({
          type: 'damage',
          fromId: id,
          from: player.nick,
          dmg,
          weapon: String(msg.weapon || 'Оружие').slice(0, 32),
          dist: String(msg.dist || '—').slice(0, 16),
        }));
      }
    } else if (msg.type === 'kill') {
      const killer = String(msg.killer || 'Игрок').slice(0, 20);
      const victim = String(msg.victim || player.nick).slice(0, 20);
      const weapon = String(msg.weapon || 'Оружие').slice(0, 32);
      const dist = String(msg.dist || '—').slice(0, 16);
      broadcast({
        type: 'chat',
        sys: true,
        text: `☠ ${killer} убил ${victim} (${weapon}, ${dist})`,
      });
    } else if (msg.type === 'loot_drop' && Array.isArray(msg.items) && msg.items.length) {
      const bag = {
        id: nextBagId++,
        owner: player.nick,
        x: +msg.x || 0,
        y: +msg.y || 1,
        z: +msg.z || 0,
        items: msg.items.slice(0, 48),
      };
      deathBags.set(bag.id, bag);
      if (deathBags.size > 200) {
        const firstKey = deathBags.keys().next().value;
        deathBags.delete(firstKey);
      }
      broadcast({ type: 'loot_drop', bag });
    } else if (msg.type === 'loot_take' && msg.bagId != null) {
      const bid = Number(msg.bagId);
      if (deathBags.has(bid)) {
        deathBags.delete(bid);
        broadcast({ type: 'loot_remove', bagId: bid });
      }
    } else if (msg.type === 'bag_give' && msg.to) {
      const targetKey = String(msg.to).trim().toLowerCase();
      for (const [, p] of players.entries()) {
        if (p.nickKey === targetKey && p.ws.readyState === 1) {
          p.ws.send(JSON.stringify({
            type: 'bag_give',
            from: player.nick,
            name: String(msg.name || 'Спальник').slice(0, 20),
            x: +msg.x || 0,
            z: +msg.z || 0,
          }));
          break;
        }
      }
    } else if (msg.type === 'voice_sig' && msg.to) {
      const target = players.get(Number(msg.to));
      if (target && target.ws.readyState === 1) {
        target.ws.send(JSON.stringify({ type: 'voice_sig', from: id, data: msg.data }));
      }
    }
  });

  ws.on('close', () => {
    if (joined) {
      activeNicks.delete(player.nickKey);
      players.delete(id);
      broadcast({ type: 'leave', id, nick: player.nick, online: players.size });
      broadcast({ type: 'chat', sys: true, text: `${player.nick} вышел (${players.size}/${MAX_PLAYERS})` });
    }
  });
});

server.listen(PORT, () => {
  console.log(`Rust Mobile WS server listening on port ${PORT} (max ${MAX_PLAYERS} players, admins: Yt_Biba, Yt_Boba)`);
});
