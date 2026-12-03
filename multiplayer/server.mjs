import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {WebSocket, WebSocketServer} from 'ws';
import {ratingFor, rankFor, settleRatings, profileFor, visit, buy, ownedItem, registerName} from './ratings.mjs';
import {capacity, createMatch, stepsPerSecond} from './game.mjs';

const html = await readFile(new URL('./public/index.html', import.meta.url));
const port = Number(process.env.PORT || 3000);
const queueWindow = 15000;
const stepMs = 1000 / stepsPerSecond;
function allowedOrigin(request) {
  const origin = request.headers.origin;
  if (process.env.PUBLIC_ORIGIN && origin === process.env.PUBLIC_ORIGIN) return true;
  try { return new URL(origin).host === request.headers.host; } catch { return false; }
}

async function serveProfile(request, response) {
  const reply = (status, value) => {
    response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
    response.end(JSON.stringify(value));
  };
  if (!allowedOrigin(request)) return reply(403, {error: 'このページから接続できません。'});
  let message;
  try {
    let body = '';
    request.setEncoding('utf8');
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 1024) return reply(413, {error: '入力が長すぎます。'});
    }
    message = JSON.parse(body);
  } catch { return reply(400, {error: '入力を確かめてください。'}); }
  if (typeof message?.key !== 'string' || !/^[a-f0-9]{32}$/.test(message.key)) {
    return reply(400, {error: 'プロフィールを読み込めません。'});
  }
  const {key, type, item, nickname} = message;
  try {
    if (type === 'visit') return reply(200, {type: 'profile', ...visit(key)});
    if (type === 'nickname') return reply(200, {type, ...registerName(key, nickname)});
    if (type === 'buy') return reply(200, {type, ...buy(key, item), item});
    return reply(400, {error: '操作を認識できません。'});
  } catch (error) {
    console.error('Could not save profile:', error.message);
    return reply(500, {error: 'プロフィールを保存できませんでした。'});
  }
}

const server = createServer((request, response) => {
  if (request.url === '/profile' && request.method === 'POST') {
    void serveProfile(request, response);
    return;
  }
  if (request.url === '/health') {
    response.writeHead(200, {'Content-Type': 'text/plain'});
    response.end('OK');
    return;
  }
  if (request.url?.split('?')[0] !== '/' || !['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache'});
  response.end(request.method === 'HEAD' ? undefined : html);
});

const sockets = new WebSocketServer({noServer: true, maxPayload: 36_000});
server.on('upgrade', (request, socket, head) => {
  if (request.url !== '/play' || !allowedOrigin(request) || sockets.clients.size >= 300) {
    socket.destroy();
    return;
  }
  sockets.handleUpgrade(request, socket, head, ws => sockets.emit('connection', ws));
});

let queue = [];
let queueDeadline = 0;
const matches = new Set();
const rematches = new Set();
const allowedEmojis = new Set(['🐰', '🦊', '🐱', '🐼', '🐸', '🐙', '🐯', '🐶', '🐨', '🐹']);

function send(ws, message) {
  if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 250_000) {
    ws.send(typeof message === 'string' ? message : JSON.stringify(message));
  }
}

function publishQueue() {
  const message = {type: 'queue', count: queue.length, remaining: Math.max(0, queueDeadline - performance.now())};
  for (const ws of queue) send(ws, message);
}

function startMatch(now) {
  const members = queue;
  queue = [];
  queueDeadline = 0;
  if (!members.length) return;
  beginRoom(members, now);
}

function beginRoom(members, now) {
  const game = createMatch(members);
  const room = {members, game, nextStep: now + stepMs};
  matches.add(room);
  const avatars = members.map(ws => ws.avatar);
  const auras = members.map(ws => ws.aura);
  const id = randomUUID();
  members.forEach((ws, slot) => {
    ws.postgame = null;
    ws.room = room;
    ws.slot = slot;
    send(ws, {type: 'start', id, slot, avatars, auras, state: game.snapshot(), rating: ratingFor(ws.key), rank: rankFor(ratingFor(ws.key))});
  });
}

function updateRematch(group) {
  const remaining = group.members.filter(ws => ws.postgame === group && ws.readyState === WebSocket.OPEN);
  if (!remaining.length) {
    rematches.delete(group);
    return;
  }
  const votes = remaining.filter(ws => group.votes.has(ws)).length;
  if (votes === remaining.length && (remaining.length >= 2 || group.members.length === 1)) {
    rematches.delete(group);
    beginRoom(remaining, performance.now());
    return;
  }
  for (const ws of remaining) send(ws, {type: 'rematch', votes, count: remaining.length, available: remaining.length >= 2 || group.members.length === 1});
}

function leaveRematch(ws) {
  const group = ws.postgame;
  if (!group) return;
  ws.postgame = null;
  group.votes.delete(ws);
  updateRematch(group);
}

function disconnect(ws) {
  leaveRematch(ws);
  if (ws.room) {
    const actor = ws.room.game.actors[ws.slot];
    actor.alive = false;
    actor.target = null;
    ws.room = null;
    return;
  }
  queue = queue.filter(member => member !== ws);
  if (!queue.length) queueDeadline = 0;
  publishQueue();
}

sockets.on('connection', ws => {
  ws.on('error', () => ws.terminate());
  ws.on('close', () => disconnect(ws));
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (data, binary) => {
    if (binary) return;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (!message || typeof message !== 'object') return;
    const validKey = typeof message.key === 'string' && /^[a-f0-9]{32}$/.test(message.key);
    if (message.type === 'rematch' && ws.postgame) {
      ws.postgame.votes.add(ws);
      updateRematch(ws.postgame);
      return;
    }
    if (message.type === 'join' && !ws.room && !queue.includes(ws)) {
      const key = validKey ? message.key : randomUUID().replaceAll('-', '');
      if ([...sockets.clients].some(client => client !== ws && client.key === key && client.readyState === WebSocket.OPEN)) {
        send(ws, {type: 'problem', text: '同じプロフィールが別の画面で対戦中です。'});
        return;
      }
      leaveRematch(ws);
      ws.key = key;
      try {
        send(ws, {type: 'profile', ...visit(key)});
      } catch (error) {
        console.error('Could not save daily bonus:', error.message);
        send(ws, {type: 'profile', ...profileFor(key)});
      }
      const now = performance.now();
      if (queue.length && now >= queueDeadline) startMatch(now);
      const avatar = message.avatar;
      ws.avatar = ownedItem(key, message.item)?.icon || (allowedEmojis.has(avatar) ? avatar : '🐰');
      ws.aura = ownedItem(key, message.aura)?.aura ?? null;
      if (!queue.length) queueDeadline = now + queueWindow;
      queue.push(ws);
      if (queue.length === capacity) startMatch(now);
      else publishQueue();
      return;
    }
    if (!ws.room) return;
    const {game} = ws.room;
    const actor = game.actors[ws.slot];
    if (message.type === 'move' && actor.alive) {
      if (message.x === null && message.y === null) actor.target = null;
      else if (Number.isFinite(message.x) && Number.isFinite(message.y)) {
        actor.target = {x: Math.max(0, Math.min(540, message.x)), y: Math.max(0, Math.min(810, message.y))};
      }
    }
    if (message.type === 'choose' && Number.isInteger(message.round) && [0, 1].includes(message.option)) {
      game.choose(ws.slot, message.round, message.option);
    }
  });
});

setInterval(() => {
  const now = performance.now();
  if (queue.length && now >= queueDeadline) startMatch(now);
  for (const room of matches) {
    if (now - room.nextStep > 250) room.nextStep = now - 250;
    while (now >= room.nextStep && !room.game.finished) {
      room.game.advance();
      room.nextStep += stepMs;
    }
  }
}, 8);
setInterval(() => {
  for (const room of matches) {
    const finished = room.game.finished;
    if (!finished) {
      const message = JSON.stringify({type: 'state', state: room.game.snapshot()});
      for (const ws of room.members) send(ws, message);
      continue;
    }
    let results;
    try {
      results = settleRatings(room.members.map(ws => ws.key), room.game.actors);
    } catch (error) {
      console.error('Could not save ratings:', error.message);
      results = room.members.map(ws => ({rating: ratingFor(ws.key), rank: rankFor(ratingFor(ws.key)), delta: 0, dat: profileFor(ws.key).dat, reward: 0}));
    }
    const group = {members: room.members, votes: new Set(), until: performance.now() + 120000};
    rematches.add(group);
    for (const [index, ws] of room.members.entries()) {
      if (ws.room !== room) continue;
      ws.room = null;
      ws.postgame = group;
      send(ws, {type: 'state', state: room.game.snapshot(), result: results[index]});
    }
    updateRematch(group);
    matches.delete(room);
  }
}, 50);
setInterval(() => {
  publishQueue();
  for (const group of rematches) {
    if (performance.now() < group.until) continue;
    for (const ws of group.members) {
      if (ws.postgame !== group) continue;
      ws.postgame = null;
      send(ws, {type: 'rematch', available: false});
    }
    rematches.delete(group);
  }
}, 500);
setInterval(() => {
  for (const ws of sockets.clients) {
    if (!ws.alive) ws.terminate();
    else {
      ws.alive = false;
      ws.ping();
    }
  }
}, 25000);

server.listen(port, '0.0.0.0', () => console.log(`Datto Online listening on port ${port}`));
