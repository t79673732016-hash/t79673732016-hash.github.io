const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
app.use(express.static(__dirname));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

const BANS_FILE = './bans.json';
let globalBans = {};
try { if (fs.existsSync(BANS_FILE)) globalBans = JSON.parse(fs.readFileSync(BANS_FILE, 'utf-8')); } catch (e) {}
function saveBans() { try { fs.writeFileSync(BANS_FILE, JSON.stringify(globalBans, null, 2)); } catch (e) {} }
function getBansArray() { return Object.entries(globalBans).map(([name, b]) => ({ name, ...b })); }
function isBannedName(n) { const b = globalBans[n]; if (!b) return false; if (b.until && b.until < Date.now()) { delete globalBans[n]; saveBans(); return false; } return true; }
function broadcastBansToCreators() { const bans = getBansArray(); io.sockets.sockets.forEach(s => { if (s.data.creator) s.emit('creator:bansUpdate', bans); }); }

const MODS_FILE = './mods.json';
let moderators = new Set();
try { if (fs.existsSync(MODS_FILE)) moderators = new Set(JSON.parse(fs.readFileSync(MODS_FILE, 'utf-8'))); } catch (e) {}
function saveMods() { try { fs.writeFileSync(MODS_FILE, JSON.stringify([...moderators])); } catch (e) {} }

const rooms = new Map();
const onlineUsers = new Map();
const appeals = new Map();
const reports = new Map();
const REGIONS = ['RU', 'EU', 'US', 'ASIA'];
const W = 96;

function isCreatorSocket(s) { return s && s.data && s.data.creator === true; }
function isModeratorSocket(s) { return s && s.data && (s.data.creator === true || moderators.has(s.data.user)); }
function isAdmin(room, id) { if (!room) return false; if (room.host === id || room.admins.has(id)) return true; const s = io.sockets.sockets.get(id); if (s && (s.data.creator || moderators.has(s.data.user))) return true; return false; }
function isRoomAdminOnly(room, id) { return room && (room.host === id || room.admins.has(id)); }
function updateOnlineUser(socket) { const user = socket.data.user; if (!user) return; const room = socket.data.roomCode ? rooms.get(socket.data.roomCode) : null; onlineUsers.set(user, { socketId: socket.id, displayName: socket.data.name, color: socket.data.color, roomCode: room ? room.code : null, roomName: room ? room.name : null, isGuest: !!socket.data.isGuest }); }

function roomSummary(room) {
  return {
    code: room.code, name: room.name, host: room.host, admins: [...room.admins], banned: [...room.banned],
    players: [...room.players.entries()].map(([id, p]) => ({
      id, name: p.name, color: p.color, isAdmin: room.host === id || room.admins.has(id),
      flying: !!p.flying, noclip: !!p.noclip, invisible: !!p.invisible,
      canBuild: p.canBuild !== false, title: p.title || null, fake: !!p.fake,
      health: p.health != null ? p.health : 100, godMode: !!p.godMode, muted: !!p.muted,
      gameMode: p.gameMode || 'creative',
      creator: (io.sockets.sockets.get(id)?.data?.creator) || false,
      isModerator: moderators.has(io.sockets.sockets.get(id)?.data?.user),
    })),
    timeOfDay: room.timeOfDay, timeLocked: room.timeLocked,
    public: room.public, region: room.region, locked: !!room.locked, tags: room.tags || [],
  };
}
function broadcastRoomUpdate(room) { io.to(room.code).emit('room:update', roomSummary(room)); }
function broadcastPublicList() {
  const list = [];
  rooms.forEach(r => { if (r.public && !r.locked) list.push({ code: r.code, name: r.name, region: r.region, locked: !!r.password, players: r.players.size, timeOfDay: r.timeOfDay, tags: r.tags || [] }); });
  io.emit('public:list', list);
}

function joinRoom(socket, room, cb) {
  const state = socket.data; room.emptySince = null;
  const players = [];
  for (const [id, p] of room.players) { if (id === socket.id) continue; players.push({ id, pos: p.pos, yaw: p.yaw, name: p.name, color: p.color, flying: !!p.flying, noclip: !!p.noclip, invisible: !!p.invisible, canBuild: p.canBuild !== false, title: p.title || null, fake: !!p.fake, health: p.health, godMode: !!p.godMode, muted: !!p.muted, gameMode: p.gameMode || 'creative' }); }
  const changes = [...room.blocks.entries()];
  room.players.set(socket.id, { pos: state.pos, yaw: 0, pitch: 0, name: state.name, color: state.color, flying: false, noclip: false, invisible: false, canBuild: true, title: null, fake: false, health: 100, godMode: false, muted: false, gameMode: 'creative' });
  state.roomCode = room.code; socket.join(room.code);
  const blockTexts = []; for (const [key, text] of room.blockCommands) blockTexts.push([key, text]);
  cb({ ok: true, code: room.code, host: room.host, admins: [...room.admins], you: socket.id, players, changes, blockTexts, timeOfDay: room.timeOfDay, timeLocked: room.timeLocked, name: room.name, public: room.public, region: room.region, locked: !!room.locked, tags: room.tags || [], summary: roomSummary(room) });
  socket.to(room.code).emit('player:joined', { id: socket.id, name: state.name, color: state.color, pos: state.pos, yaw: 0, flying: false, noclip: false, invisible: false, canBuild: true, title: null, fake: false, health: 100, godMode: false, muted: false, gameMode: 'creative' });
  broadcastRoomUpdate(room); broadcastPublicList(); updateOnlineUser(socket);
}

io.on('connection', (socket) => {
  const auth = socket.handshake.auth || {};
  const name = String(auth.name || 'Игрок').slice(0, 20);
  const user = String(auth.user || '').slice(0, 20);
  const creator = auth.creator === true;
  const isGuest = auth.isGuest === true;
  socket.data = { name, user, creator, isGuest, color: typeof auth.color === 'number' ? auth.color : 0x3b7dd8, pos: [48.5, 3, 48.5], yaw: 0, pitch: 0, roomCode: null, activeBan: null, appealId: null };
  console.log('[+]', socket.id, '|', name);
  updateOnlineUser(socket);

  const banKey = isBannedName(name) ? name : (isBannedName(user) ? user : null);
  if (banKey) { const ban = globalBans[banKey]; socket.data.activeBan = { ...ban, key: banKey }; socket.emit('ban:received', { reason: ban.reason, by: ban.by, appealable: !!ban.appealable, roomCode: ban.roomCode }); }
  if (creator) socket.emit('creator:bansUpdate', getBansArray());

  const publicListFn = () => [...rooms.values()].filter(r => r.public && !r.locked).map(r => ({ code: r.code, name: r.name, region: r.region, locked: !!r.password, players: r.players.size, timeOfDay: r.timeOfDay, tags: r.tags || [] }));
  socket.emit('public:list', publicListFn());
  socket.on('public:listRequest', () => socket.emit('public:list', publicListFn()));

  socket.on('users:search', ({ query }, cb) => { const q = String(query || '').toLowerCase().trim(); if (!q) return cb({ ok: true, results: [] }); const results = []; onlineUsers.forEach((info, uname) => { if (uname.toLowerCase().includes(q) || (info.displayName || '').toLowerCase().includes(q)) results.push({ username: uname, displayName: info.displayName, color: info.color, roomCode: info.roomCode, roomName: info.roomName, online: true, isGuest: info.isGuest }); }); cb({ ok: true, results: results.slice(0, 20) }); });
  socket.on('friends:status', ({ usernames }, cb) => { const statuses = []; for (const uname of (usernames || [])) { const info = onlineUsers.get(uname); if (info) statuses.push({ username: uname, online: true, displayName: info.displayName, color: info.color, roomCode: info.roomCode, roomName: info.roomName }); else statuses.push({ username: uname, online: false }); } cb({ ok: true, statuses }); });
  socket.on('dm:send', ({ to, text }) => { const target = onlineUsers.get(to); if (!target) return; const ts = io.sockets.sockets.get(target.socketId); if (ts) ts.emit('dm:received', { from: user, fromName: socket.data.name, fromColor: socket.data.color, text: String(text || '').slice(0, 300) }); });

  socket.on('room:create', (data, cb) => {
    if (socket.data.activeBan) return cb({ ok: false, error: 'Вы забанены' });
    if (isGuest) return cb({ ok: false, error: 'Гостям нельзя создавать' });
    if (socket.data.roomCode) return cb({ ok: false, error: 'Уже в комнате' });
    const password = String((data && data.password) || '').trim() || null;
    const publicRoom = data && data.public !== false;
    const region = (data && REGIONS.includes(data.region)) ? data.region : 'RU';
    const roomName = String((data && data.name) || '').trim().slice(0, 30) || 'Комната';
    const tags = (data && Array.isArray(data.tags)) ? data.tags.slice(0, 5).map(t => String(t).slice(0, 20).trim()).filter(Boolean) : [];
    let code; const requested = String((data && data.code) || '').trim();
    if (requested) { if (!/^\d{5}$/.test(requested)) return cb({ ok: false, error: 'Код 5 цифр' }); if (rooms.has(requested)) return cb({ ok: false, error: 'Код занят' }); code = requested; }
    else { let a = 0; do { code = String(Math.floor(10000 + Math.random() * 90000)); if (++a > 1000) return cb({ ok: false }); } while (rooms.has(code)); }
    const room = { code, password, name: roomName, public: publicRoom, region, tags, blocks: new Map(), blockCommands: new Map(), blockCooldowns: new Map(), players: new Map(), admins: new Set(), banned: new Set(), host: socket.id, emptySince: null, createdAt: Date.now(), timeOfDay: 0.35, timeLocked: false, locked: false };
    rooms.set(code, room); joinRoom(socket, room, cb);
  });

  socket.on('room:join', (data, cb) => {
    if (socket.data.activeBan) return cb({ ok: false, error: 'Вы забанены' });
    if (socket.data.roomCode) return cb({ ok: false, error: 'Уже в комнате' });
    const code = String((data && data.code) || '').trim(); const password = String((data && data.password) || '').trim() || null;
    if (!/^\d{5}$/.test(code)) return cb({ ok: false, error: 'Код 5 цифр' });
    const room = rooms.get(code); if (!room) return cb({ ok: false, error: 'Не найдено' });
    if (room.banned.has(socket.id)) return cb({ ok: false, error: 'Забанены в комнате' });
    if (room.locked && !isAdmin(room, socket.id)) return cb({ ok: false, error: 'Закрыт' });
    if (room.password && room.password !== password) return cb({ ok: false, error: 'Неверный пароль' });
    joinRoom(socket, room, cb);
  });

  socket.on('player:move', (data) => {
    if (socket.data.activeBan) return;
    const room = rooms.get(socket.data.roomCode); if (!room) return;
    const p = room.players.get(socket.id); if (!p) return;
    p.pos = data.pos; p.yaw = data.yaw; p.pitch = data.pitch;
    if (typeof data.flying === 'boolean') p.flying = data.flying;
    if (typeof data.noclip === 'boolean') p.noclip = data.noclip;
    if (typeof data.invisible === 'boolean') p.invisible = data.invisible;
    if (typeof data.health === 'number') p.health = Math.max(0, Math.min(100, data.health));
    socket.to(room.code).emit('player:moved', { id: socket.id, pos: data.pos, yaw: data.yaw, pitch: data.pitch, flying: p.flying, noclip: p.noclip, invisible: p.invisible, health: p.health });
  });

  socket.on('block:change', (data) => {
    if (socket.data.activeBan) return;
    const room = rooms.get(socket.data.roomCode); if (!room) return;
    const p = room.players.get(socket.id); if (p && p.canBuild === false) return;
    const { x, y, z, type, meta, commands } = data;
    if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' || typeof type !== 'number') return;
    const key = `${x},${y},${z}`;
    const value = type === 0 ? 0 : (type + (meta || 0) * 256);
    if (type === 0) { room.blocks.delete(key); room.blockCommands.delete(key); }
    else { room.blocks.set(key, value); if (type === 18 && typeof commands === 'string') room.blockCommands.set(key, commands.slice(0, 500)); }
    socket.to(room.code).emit('block:changed', { x, y, z, type, meta, commands });
  });

  socket.on('adminBlock:setCommands', ({ x, y, z, commands }, cb) => {
    const room = rooms.get(socket.data.roomCode); if (!room) return cb && cb({ ok: false });
    if (!isAdmin(room, socket.id)) return cb && cb({ ok: false, error: 'Только админы' });
    const key = `${x},${y},${z}`;
    room.blockCommands.set(key, String(commands || '').slice(0, 500));
    socket.to(room.code).emit('adminBlock:commandsUpdate', { x, y, z, commands: room.blockCommands.get(key) });
    cb && cb({ ok: true });
  });

  socket.on('block:activate', ({ x, y, z, state }) => {
    const room = rooms.get(socket.data.roomCode); if (!room) return;
    const key = `${x},${y},${z}`; const val = room.blocks.get(key); if (!val) return;
    const type = val % 256; const oldMeta = Math.floor(val / 256);
    if (type === 14) { const newMeta = state ? (oldMeta | 1) : (oldMeta & ~1); room.blocks.set(key, type + newMeta * 256); io.to(room.code).emit('block:changed', { x, y, z, type, meta: newMeta }); activateNetwork(room, x, y, z, state, socket); }
    else if (type === 15) { room.blocks.set(key, type + 256); io.to(room.code).emit('block:changed', { x, y, z, type, meta: 1 }); activateNetwork(room, x, y, z, true, socket); setTimeout(() => { room.blocks.set(key, type); io.to(room.code).emit('block:changed', { x, y, z, type, meta: 0 }); activateNetwork(room, x, y, z, false, socket); }, 500); }
  });

  socket.on('player:attack', ({ targetId }) => {
    if (socket.data.activeBan) return;
    const room = rooms.get(socket.data.roomCode); if (!room) return;
    if (!room.players.has(targetId)) return;
    const t = io.sockets.sockets.get(targetId); if (t) t.emit('player:damaged', { amount: 25, by: socket.data.name });
  });

  socket.on('chat:message', (data) => {
    if (socket.data.activeBan) return;
    if (socket.data.isGuest) return;
    const room = rooms.get(socket.data.roomCode); if (!room) return;
    const p = room.players.get(socket.id);
    if (p && p.muted) { socket.emit('chat:muted'); return; }
    const text = String((data && data.text) || '').slice(0, 100).trim(); if (!text) return;
    socket.to(room.code).emit('chat:message', { id: socket.id, name: socket.data.name, color: socket.data.color, text });
  });

  function findRoomAdmin(cb) { const code = socket.data.roomCode; if (!code) { cb && cb({ ok: false }); return null; } const room = rooms.get(code); if (!room) { cb && cb({ ok: false }); return null; } if (!isAdmin(room, socket.id)) { cb && cb({ ok: false, error: 'Нет прав' }); return null; } return room; }
  function targetIsCreator(id) { const t = io.sockets.sockets.get(id); return !!(t && t.data && t.data.creator); }
  function targetIsModerator(id) { const t = io.sockets.sockets.get(id); return !!(t && t.data && moderators.has(t.data.user)); }

  socket.on('admin:kick', ({ id }, cb) => { const room = findRoomAdmin(cb); if (!room) return; if (!room.players.has(id)) return cb && cb({ ok: false }); if (id === room.host) return cb && cb({ ok: false, error: 'Нельзя хоста' }); if (targetIsCreator(id)) return cb && cb({ ok: false, error: 'Создатель' }); if (targetIsModerator(id) && !isCreatorSocket(socket)) return cb && cb({ ok: false, error: 'Модератор' }); const t = io.sockets.sockets.get(id); if (t) { t.emit('admin:kicked', { by: socket.data.name }); t.data.roomCode = null; t.leave(room.code); } const p = room.players.get(id); room.players.delete(id); room.admins.delete(id); socket.to(room.code).emit('player:left', { id, name: p ? p.name : 'Игрок' }); broadcastRoomUpdate(room); broadcastPublicList(); cb && cb({ ok: true }); });
  socket.on('admin:ban', ({ id, name }, cb) => { const room = findRoomAdmin(cb); if (!room) return; if (id === room.host) return cb && cb({ ok: false }); if (targetIsCreator(id)) return cb && cb({ ok: false }); if (targetIsModerator(id) && !isCreatorSocket(socket)) return cb && cb({ ok: false }); const t = io.sockets.sockets.get(id); const tn = t ? t.data.name : name; room.banned.add(id); room.admins.delete(id); room.players.delete(id); if (t) { t.emit('admin:banned', { by: socket.data.name }); t.data.roomCode = null; t.leave(room.code); } socket.to(room.code).emit('player:left', { id, name: tn || 'Игрок' }); broadcastRoomUpdate(room); broadcastPublicList(); cb && cb({ ok: true }); });
  socket.on('moderator:ban', ({ id, name, reason }, cb) => {
    if (!isModeratorSocket(socket)) return cb && cb({ ok: false });
    const reasonStr = String(reason || '').trim(); if (!reasonStr) return cb && cb({ ok: false, error: 'Нужна причина' });
    const target = io.sockets.sockets.get(id); if (!target) return cb && cb({ ok: false });
    if (target.data.creator) return cb && cb({ ok: false, error: 'Создатель' });
    const tName = target.data.name, tUser = target.data.user;
    globalBans[tName] = { reason: reasonStr, until: null, by: socket.data.name, byId: socket.id, at: Date.now(), appealable: true, roomCode: socket.data.roomCode };
    if (tUser && tUser !== tName) globalBans[tUser] = globalBans[tName];
    saveBans(); target.data.activeBan = { ...globalBans[tName], key: tName };
    target.emit('ban:received', { reason: reasonStr, by: socket.data.name, appealable: true, roomCode: socket.data.roomCode });
    if (target.data.roomCode) { const room = rooms.get(target.data.roomCode); if (room) { room.players.delete(id); room.admins.delete(id); socket.to(room.code).emit('player:left', { id, name: tName }); target.data.roomCode = null; target.leave(room.code); broadcastRoomUpdate(room); } }
    broadcastBansToCreators(); cb && cb({ ok: true });
  });
  socket.on('admin:kill', ({ id }, cb) => { const room = findRoomAdmin(cb); if (!room) return; const p = room.players.get(id); if (!p) return cb && cb({ ok: false }); if (targetIsCreator(id)) return cb && cb({ ok: false }); if (p.godMode || p.gameMode === 'creative') return cb && cb({ ok: false, error: 'Бессмертие' }); p.health = 0; const t = io.sockets.sockets.get(id); if (t) t.emit('player:killed', { by: socket.data.name }); broadcastRoomUpdate(room); cb && cb({ ok: true }); });
  socket.on('admin:grant', ({ id }, cb) => { const room = findRoomAdmin(cb); if (!room) return; if (!room.players.has(id)) return cb && cb({ ok: false }); room.admins.add(id); const t = io.sockets.sockets.get(id); if (t) t.emit('admin:granted', { by: socket.data.name }); broadcastRoomUpdate(room); cb && cb({ ok: true }); });
  socket.on('admin:revoke', ({ id }, cb) => { const room = findRoomAdmin(cb); if (!room) return; if (id === room.host) return cb && cb({ ok: false }); if (targetIsCreator(id)) return cb && cb({ ok: false }); room.admins.delete(id); const t = io.sockets.sockets.get(id); if (t) t.emit('admin:revoked', { by: socket.data.name }); broadcastRoomUpdate(room); cb && cb({ ok: true }); });
  socket.on('admin:warn', ({ id, text }, cb) => { const room = findRoomAdmin(cb); if (!room) return; const msg = String(text || '').slice(0, 300).trim(); if (!msg) return cb && cb({ ok: false }); if (!room.players.has(id)) return cb && cb({ ok: false }); const t = io.sockets.sockets.get(id); if (t) t.emit('admin:warn', { by: socket.data.name, text: msg }); cb && cb({ ok: true }); });
  socket.on('admin:broadcast', ({ text }, cb) => { const room = findRoomAdmin(cb); if (!room) return; const msg = String(text || '').slice(0, 300).trim(); if (!msg) return cb && cb({ ok: false }); io.to(room.code).emit('admin:broadcast', { by: socket.data.name, text: msg }); cb && cb({ ok: true }); });
  socket.on('admin:setTime', ({ timeOfDay, locked }, cb) => { const room = findRoomAdmin(cb); if (!room) return; if (typeof timeOfDay === 'number') room.timeOfDay = Math.max(0, Math.min(1, timeOfDay)); if (typeof locked === 'boolean') room.timeLocked = locked; io.to(room.code).emit('world:timeUpdate', { timeOfDay: room.timeOfDay, locked: room.timeLocked }); broadcastRoomUpdate(room); cb && cb({ ok: true }); });
  socket.on('admin:fly', ({ id, flying }, cb) => { const room = findRoomAdmin(cb); if (!room) return; const p = room.players.get(id); if (!p) return cb && cb({ ok: false }); p.flying = !!flying; const t = io.sockets.sockets.get(id); if (t) t.emit('admin:fly', { flying: p.flying, by: socket.data.name }); broadcastRoomUpdate(room); cb && cb({ ok: true }); });
  socket.on('admin:noclip', ({ id, noclip }, cb) => { const room = findRoomAdmin(cb); if (!room) return; const p = room.players.get(id); if (!p) return cb && cb({ ok: false }); p.noclip = !!noclip; const t = io.sockets.sockets.get(id); if (t) t.emit('admin:noclip', { noclip: p.noclip, by: socket.data.name }); broadcastRoomUpdate(room); cb && cb({ ok: true }); });
  socket.on('admin:invisible', ({ id, invisible }, cb) => { const room = findRoomAdmin(cb); if (!room) return; const p = room.players.get(id); if (!p) return cb && cb({ ok: false }); p.invisible = !!invisible; const t = io.sockets.sockets.get(id); if (t) t.emit('admin:invisible', { invisible: p.invisible, by: socket.data.name }); broadcastRoomUpdate(room); cb && cb({ ok: true }); });
  socket.on('admin:setCanBuild', ({ id, canBuild }, cb) => { const room = findRoomAdmin(cb); if (!room) return; const p = room.players.get(id); if (!p) return cb && cb({ ok: false }); p.canBuild = !!canBuild; const t = io.sockets.sockets.get(id); if (t) t.emit('admin:canBuild', { canBuild: p.canBuild, by: socket.data.name }); broadcastRoomUpdate(room); cb && cb({ ok: true }); });
  socket.on('admin:godmode', ({ id, godMode }, cb) => { const room = findRoomAdmin(cb); if (!room) return; const p = room.players.get(id); if (!p) return cb && cb({ ok: false }); p.godMode = !!godMode; const t = io.sockets.sockets.get(id); if (t) t.emit('admin:godmode', { godMode: p.godMode, by: socket.data.name }); broadcastRoomUpdate(room); cb && cb({ ok: true }); });
  socket.on('admin:mute', ({ id, muted }, cb) => { const room = findRoomAdmin(cb); if (!room) return; const p = room.players.get(id); if (!p) return cb && cb({ ok: false }); p.muted = !!muted; const t = io.sockets.sockets.get(id); if (t) t.emit('admin:muted', { muted: p.muted, by: socket.data.name }); broadcastRoomUpdate(room); cb && cb({ ok: true }); });
  socket.on('admin:teleport', ({ id, targetPos }, cb) => { const room = findRoomAdmin(cb); if (!room) return; const p = room.players.get(id); if (!p) return cb && cb({ ok: false }); p.pos = targetPos; const t = io.sockets.sockets.get(id); if (t) t.emit('admin:teleport', { pos: targetPos, by: socket.data.name }); broadcastRoomUpdate(room); cb && cb({ ok: true }); });
  socket.on('admin:lock', ({ locked }, cb) => { const room = findRoomAdmin(cb); if (!room) return; room.locked = !!locked; io.to(room.code).emit('admin:lockUpdate', { locked: room.locked, by: socket.data.name }); broadcastRoomUpdate(room); broadcastPublicList(); cb && cb({ ok: true }); });

  socket.on('admin:setGameMode', ({ id, gameMode }, cb) => {
    const room = findRoomAdmin(cb); if (!room) return;
    const p = room.players.get(id); if (!p) return cb && cb({ ok: false });
    p.gameMode = gameMode === 'survival' ? 'survival' : 'creative';
    if (p.gameMode === 'creative') { p.godMode = true; p.flying = true; }
    else { p.godMode = false; p.flying = false; }
    const t = io.sockets.sockets.get(id);
    if (t) t.emit('admin:gameMode', { gameMode: p.gameMode, by: socket.data.name });
    broadcastRoomUpdate(room);
    cb && cb({ ok: true });
  });

  socket.on('moderator:selfFly', ({ flying }) => { if (!isModeratorSocket(socket)) return; const room = rooms.get(socket.data.roomCode); if (room) { const p = room.players.get(socket.id); if (p) { p.flying = !!flying; broadcastRoomUpdate(room); } } socket.emit('admin:fly', { flying: !!flying, by: 'Модератор' }); });
  socket.on('moderator:selfInvis', ({ invisible }) => { if (!isModeratorSocket(socket)) return; const room = rooms.get(socket.data.roomCode); if (room) { const p = room.players.get(socket.id); if (p) { p.invisible = !!invisible; broadcastRoomUpdate(room); } } socket.emit('admin:invisible', { invisible: !!invisible, by: 'Модератор' }); });

  socket.on('admin:createFakePlayer', (data, cb) => {
    const room = findRoomAdmin(cb); if (!room) return;
    const id = 'fake_' + Math.random().toString(36).slice(2, 10);
    const num = Math.floor(1000 + Math.random() * 9000);
    const name = 'guest_' + num;
    const colors = [0xe74c3c, 0x2ecc71, 0xf39c12, 0x9b59b6, 0xe91e63, 0x1abc9c, 0xf1c40f];
    const color = colors[Math.floor(Math.random() * colors.length)];
    const pos = [48.5 + (Math.random() - 0.5) * 20, 3, 48.5 + (Math.random() - 0.5) * 20];
    room.players.set(id, { pos, yaw: Math.random() * Math.PI * 2, pitch: 0, name, color, flying: false, noclip: false, invisible: false, canBuild: true, title: null, fake: true, health: 100, godMode: false, muted: false, gameMode: 'creative' });
    io.to(room.code).emit('player:joined', { id, name, color, pos, yaw: 0, flying: false, noclip: false, invisible: false, canBuild: true, title: null, fake: true, health: 100, godMode: false, muted: false, gameMode: 'creative' });
    broadcastRoomUpdate(room); cb && cb({ ok: true, id, name });
  });

  socket.on('creator:ban', ({ name: banName, reason, until }, cb) => { if (!socket.data.creator) return cb && cb({ ok: false }); const target = String(banName || '').trim(); if (!target) return cb && cb({ ok: false }); if (target === 'the_owner') return cb && cb({ ok: false, error: 'Нельзя создателя' }); globalBans[target] = { reason: String(reason || '').slice(0, 200), until: (typeof until === 'number' && until > 0) ? until : null, by: socket.data.name, at: Date.now(), appealable: false }; saveBans(); io.sockets.sockets.forEach(s => { if ((s.data.name === target || s.data.user === target) && !s.data.creator) { s.data.activeBan = globalBans[target]; s.emit('ban:received', { reason: globalBans[target].reason, by: socket.data.name, appealable: false }); } }); broadcastBansToCreators(); cb && cb({ ok: true }); });
  socket.on('creator:unban', ({ name: banName }, cb) => { if (!socket.data.creator) return cb && cb({ ok: false }); const target = String(banName || '').trim(); delete globalBans[target]; saveBans(); io.sockets.sockets.forEach(s => { if (s.data.activeBan && (s.data.activeBan.key === target || s.data.activeBan.name === target)) { s.data.activeBan = null; s.emit('appeal:unbanned'); } }); broadcastBansToCreators(); cb && cb({ ok: true }); });
  socket.on('creator:listBans', (cb) => { if (!socket.data.creator) return cb && cb({ ok: false }); cb && cb({ ok: true, bans: getBansArray() }); });
  socket.on('creator:listPublicRooms', (cb) => { if (!socket.data.creator) return cb && cb({ ok: false }); const list = []; rooms.forEach(r => { if (r.public) list.push({ code: r.code, name: r.name, region: r.region, locked: !!r.password, players: r.players.size, closed: !!r.locked }); }); cb && cb({ ok: true, rooms: list }); });
  socket.on('creator:deleteRoom', ({ code }, cb) => { if (!socket.data.creator) return cb && cb({ ok: false }); const room = rooms.get(String(code || '')); if (!room) return cb && cb({ ok: false }); io.to(room.code).emit('admin:deleted', { by: socket.data.name }); io.sockets.sockets.forEach(s => { if (s.data.roomCode === room.code && !s.data.creator) { s.data.roomCode = null; s.leave(room.code); } }); rooms.delete(room.code); broadcastPublicList(); cb && cb({ ok: true }); });
  socket.on('creator:setTitle', ({ id, title }, cb) => { if (!socket.data.creator) return cb && cb({ ok: false }); const room = rooms.get(socket.data.roomCode); if (!room) return cb && cb({ ok: false }); const p = room.players.get(id); if (!p) return cb && cb({ ok: false }); p.title = title ? String(title).slice(0, 40) : null; const t = io.sockets.sockets.get(id); if (t) t.emit('creator:title', { title: p.title, by: socket.data.name }); broadcastRoomUpdate(room); cb && cb({ ok: true }); });
  socket.on('creator:setModerator', ({ username, moderator }, cb) => { if (!socket.data.creator) return cb && cb({ ok: false }); const u = String(username || '').trim(); if (!u) return cb && cb({ ok: false }); if (u === 'the_owner') return cb && cb({ ok: false }); if (moderator) moderators.add(u); else moderators.delete(u); saveMods(); const info = onlineUsers.get(u); if (info) { const ts = io.sockets.sockets.get(info.socketId); if (ts) ts.emit('moderator:statusUpdate', { moderator }); } cb && cb({ ok: true }); });
  socket.on('creator:listModerators', (cb) => { if (!socket.data.creator) return cb && cb({ ok: false }); cb && cb({ ok: true, moderators: [...moderators] }); });

  socket.on('appeal:submit', ({ explanation }, cb) => {
    const ban = socket.data.activeBan; if (!ban) return cb && cb({ ok: false, error: 'Нет бана' });
    if (!ban.appealable) return cb && cb({ ok: false, error: 'Нельзя' });
    if (socket.data.appealId) return cb && cb({ ok: false, error: 'Уже' });
    const expl = String(explanation || '').slice(0, 500).trim(); if (!expl) return cb && cb({ ok: false, error: 'Нужно' });
    const id = 'appeal_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const appeal = { id, playerId: socket.id, playerName: socket.data.name, playerUser: socket.data.user, moderatorId: ban.byId, moderatorName: ban.by, banReason: ban.reason, playerMessage: expl, dialogue: [{ from: 'player', name: socket.data.name, text: expl, ts: Date.now() }], status: 'open', createdAt: Date.now(), lastActivity: Date.now() };
    appeals.set(id, appeal); socket.data.appealId = id;
    const modSock = io.sockets.sockets.get(ban.byId); if (modSock) modSock.emit('appeal:new', { appealId: id, playerName: socket.data.name, banReason: ban.reason, playerMessage: expl });
    setTimeout(() => { const a = appeals.get(id); if (a && a.status === 'open') { a.status = 'timeout'; io.sockets.sockets.forEach(s => { if (s.data.creator) s.emit('appeal:timeout', { appeal: a }); }); } }, 4 * 60 * 60 * 1000);
    socket.emit('appeal:created', { appeal }); cb && cb({ ok: true, id });
  });

  socket.on('appeal:message', ({ text }) => { const id = socket.data.appealId; if (!id) return; const appeal = appeals.get(id); if (!appeal || appeal.status !== 'open') return; const msg = String(text || '').slice(0, 300).trim(); if (!msg) return; const from = socket.id === appeal.playerId ? 'player' : (socket.id === appeal.moderatorId ? 'moderator' : 'creator'); appeal.dialogue.push({ from, name: socket.data.name, text: msg, ts: Date.now() }); appeal.lastActivity = Date.now(); [appeal.playerId, appeal.moderatorId].forEach(id2 => { const s = io.sockets.sockets.get(id2); if (s) s.emit('appeal:dialogue', { appealId: id, dialogue: appeal.dialogue, status: appeal.status }); }); });

  socket.on('appeal:resolve', ({ decision }, cb) => {
    const id = socket.data.appealId; if (!id) return cb && cb({ ok: false });
    const appeal = appeals.get(id); if (!appeal) return cb && cb({ ok: false });
    const isMod = socket.id === appeal.moderatorId; const isCreator = socket.data.creator;
    if (!isMod && !isCreator) return cb && cb({ ok: false });
    if (isMod && appeal.status !== 'open') return cb && cb({ ok: false });
    if (decision === 'unban') { appeal.dialogue.push({ from: 'system', name: isCreator ? 'Создатель' : 'Модератор', text: isCreator ? 'Разбан' : 'Разбан', ts: Date.now() }); appeal.status = isCreator ? 'resolved_creator_unban' : 'resolved_mod_unban'; delete globalBans[appeal.playerName]; if (appeal.playerUser && appeal.playerUser !== appeal.playerName) delete globalBans[appeal.playerUser]; saveBans(); const ps = io.sockets.sockets.get(appeal.playerId); if (ps) { ps.data.activeBan = null; ps.data.appealId = null; ps.emit('appeal:unbanned'); } }
    else { appeal.dialogue.push({ from: 'system', name: isCreator ? 'Создатель' : 'Модератор', text: isCreator ? 'Бан' : 'Бан', ts: Date.now() }); appeal.status = isCreator ? 'resolved_creator_ban' : 'resolved_mod_ban'; const ps = io.sockets.sockets.get(appeal.playerId); if (ps) ps.emit('appeal:denied'); }
    if (!isCreator) io.sockets.sockets.forEach(s => { if (s.data.creator) s.emit('appeal:for_creator', { appeal }); });
    [appeal.playerId, appeal.moderatorId].forEach(id2 => { const s = io.sockets.sockets.get(id2); if (s) s.emit('appeal:dialogue', { appealId: id, dialogue: appeal.dialogue, status: appeal.status }); });
    broadcastBansToCreators(); cb && cb({ ok: true });
  });

  socket.on('appeal:creatorResolve', ({ appealId, decision }, cb) => {
    if (!socket.data.creator) return cb && cb({ ok: false });
    const appeal = appeals.get(appealId); if (!appeal) return cb && cb({ ok: false });
    if (decision === 'unban') { appeal.dialogue.push({ from: 'system', name: 'Создатель', text: 'Разбан', ts: Date.now() }); appeal.status = 'resolved_creator_unban'; delete globalBans[appeal.playerName]; if (appeal.playerUser && appeal.playerUser !== appeal.playerName) delete globalBans[appeal.playerUser]; saveBans(); const ps = io.sockets.sockets.get(appeal.playerId); if (ps) { ps.data.activeBan = null; ps.data.appealId = null; ps.emit('appeal:unbanned'); } }
    else { appeal.dialogue.push({ from: 'system', name: 'Создатель', text: 'Бан', ts: Date.now() }); appeal.status = 'resolved_creator_ban'; const ps = io.sockets.sockets.get(appeal.playerId); if (ps) ps.emit('appeal:denied'); }
    broadcastBansToCreators(); cb && cb({ ok: true });
  });

  socket.on('appeal:listMine', (cb) => { if (!socket.data.creator && !isModeratorSocket(socket)) return cb && cb({ ok: false }); const list = [...appeals.values()].filter(a => socket.data.creator ? true : a.moderatorId === socket.id); cb && cb({ ok: true, appeals: list }); });
  socket.on('report:submit', ({ id, name, reason }) => { if (socket.data.activeBan || socket.data.isGuest) return; const rep = { id: 'rep_' + Date.now(), by: socket.data.name, byId: socket.id, target: name, targetId: id, reason: String(reason || '').slice(0, 200), ts: Date.now() }; reports.set(rep.id, rep); io.sockets.sockets.forEach(s => { if (s.data.creator || moderators.has(s.data.user)) s.emit('report:new', rep); }); });
  socket.on('report:list', (cb) => { if (!socket.data.creator && !isModeratorSocket(socket)) return cb && cb({ ok: false }); cb && cb({ ok: true, reports: [...reports.values()].sort((a, b) => b.ts - a.ts) }); });

  socket.on('disconnect', () => {
    if (socket.data.user) onlineUsers.delete(socket.data.user);
    const code = socket.data.roomCode; if (!code) return;
    const room = rooms.get(code); if (!room) return;
    room.players.delete(socket.id); room.admins.delete(socket.id);
    socket.to(code).emit('player:left', { id: socket.id, name: socket.data.name });
    if (room.host === socket.id) { let nextId = null; for (const [id, pl] of room.players) { if (!pl.fake) { nextId = id; break; } } if (nextId) { room.host = nextId; const t = io.sockets.sockets.get(nextId); if (t) t.emit('admin:promoted', {}); } }
    broadcastRoomUpdate(room); broadcastPublicList();
    if (room.players.size === 0) { room.emptySince = Date.now(); setTimeout(() => { const r = rooms.get(code); if (r && r.players.size === 0 && r.emptySince) { rooms.delete(code); broadcastPublicList(); } }, 120000); }
  });
});

function findConnectedDevices(room, sx, sy, sz) {
  const visited = new Set(); const adminBlocks = [], lamps = [];
  const queue = [[sx, sy, sz]]; visited.add(`${sx},${sy},${sz}`);
  const dirs = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
  for (const [dx, dy, dz] of dirs) { const nx = sx+dx, ny = sy+dy, nz = sz+dz; const nk = `${nx},${ny},${nz}`; if (visited.has(nk)) continue; const nv = room.blocks.get(nk); if (!nv) continue; const nt = nv % 256; visited.add(nk); if (nt === 17) queue.push([nx, ny, nz]); else if (nt === 18) adminBlocks.push([nx, ny, nz]); else if (nt === 16) lamps.push([nx, ny, nz]); }
  while (queue.length) { const [x, y, z] = queue.shift(); for (const [dx, dy, dz] of dirs) { const nx = x+dx, ny = y+dy, nz = z+dz; const nk = `${nx},${ny},${nz}`; if (visited.has(nk)) continue; const nv = room.blocks.get(nk); if (!nv) continue; const nt = nv % 256; visited.add(nk); if (nt === 17) queue.push([nx, ny, nz]); else if (nt === 18) adminBlocks.push([nx, ny, nz]); else if (nt === 16) lamps.push([nx, ny, nz]); } }
  return { adminBlocks, lamps };
}
function activateNetwork(room, x, y, z, state, asock) {
  const { adminBlocks, lamps } = findConnectedDevices(room, x, y, z);
  if (state) for (const [ax, ay, az] of adminBlocks) triggerAdminBlock(room, ax, ay, az, asock);
  for (const [lx, ly, lz] of lamps) { const k = `${lx},${ly},${lz}`; const v = room.blocks.get(k); if (!v) continue; const t = v % 256; const om = Math.floor(v / 256); const nm = state ? (om | 1) : (om & ~1); room.blocks.set(k, t + nm * 256); io.to(room.code).emit('block:changed', { x: lx, y: ly, z: lz, type: t, meta: nm }); }
}
function triggerAdminBlock(room, x, y, z, asock) {
  const k = `${x},${y},${z}`; const cmd = room.blockCommands.get(k); if (!cmd) return;
  const now = Date.now(); if ((room.blockCooldowns.get(k) || 0) > now) return;
  room.blockCooldowns.set(k, now + 500);
  executeCommands(room, cmd, asock);
}
async function executeCommands(room, str, asock) {
  const parts = str.split('&').map(s => s.trim()).filter(Boolean);
  for (const p of parts) {
    try {
      const tk = p.split(/\s+/); const cmd = tk[0].toLowerCase();
      if (cmd === 'wait') { await new Promise(r => setTimeout(r, (parseFloat(tk[1]) || 1) * 100)); continue; }
      if (cmd === 'repeat') { const n = parseInt(tk[1]) || 1; const sc = tk.slice(2).join(' '); for (let i = 0; i < n && i < 100; i++) { await executeSingle(room, sc, asock); await new Promise(r => setTimeout(r, 50)); } continue; }
      await executeSingle(room, p, asock);
    } catch (e) { console.error('[cmd]', e); }
  }
}
async function executeSingle(room, str, asock) {
  const tk = str.split(/\s+/); const cmd = tk[0].toLowerCase(); const args = tk.slice(1);
  let targets = []; const tArg = args[0];
  if (tArg === '@a') targets = [...room.players.keys()];
  else if (tArg === '@u') { if (asock && room.players.has(asock.id)) targets = [asock.id]; }
  else if (tArg) room.players.forEach((p, id) => { if (p.name === tArg || p.name.toLowerCase() === tArg.toLowerCase()) targets.push(id); });
  const by = asock ? asock.data.name : 'Админ-блок';
  switch (cmd) {
    case 'kill': for (const tid of targets) { const p = room.players.get(tid); if (p && !p.godMode && p.gameMode !== 'creative') { p.health = 0; const t = io.sockets.sockets.get(tid); if (t) t.emit('player:killed', { by }); } } break;
    case 'damage': { const d = parseFloat(args[1]) || 10; for (const tid of targets) { const t = io.sockets.sockets.get(tid); if (t) t.emit('player:damaged', { amount: d, by }); } break; }
    case 'admin': for (const tid of targets) { room.admins.add(tid); const t = io.sockets.sockets.get(tid); if (t) t.emit('admin:granted', { by }); } broadcastRoomUpdate(room); break;
    case 'unadmin': for (const tid of targets) { if (tid === room.host) continue; room.admins.delete(tid); const t = io.sockets.sockets.get(tid); if (t) t.emit('admin:revoked', { by }); } broadcastRoomUpdate(room); break;
    case 'fly': for (const tid of targets) { const p = room.players.get(tid); if (!p) continue; p.flying = !p.flying; const t = io.sockets.sockets.get(tid); if (t) t.emit('admin:fly', { flying: p.flying, by }); } broadcastRoomUpdate(room); break;
    case 'non-acess': for (const tid of targets) { const p = room.players.get(tid); if (!p) continue; p.canBuild = !(p.canBuild !== false); const t = io.sockets.sockets.get(tid); if (t) t.emit('admin:canBuild', { canBuild: p.canBuild, by }); } broadcastRoomUpdate(room); break;
    case 'text': { const m = args.slice(1).join(' '); if (!m) break; for (const tid of targets) { const t = io.sockets.sockets.get(tid); if (t) t.emit('admin:warn', { by, text: m }); } break; }
    case 'ban': for (const tid of targets) { if (tid === room.host) continue; room.banned.add(tid); room.players.delete(tid); room.admins.delete(tid); const t = io.sockets.sockets.get(tid); if (t) { t.emit('admin:banned', { by }); t.data.roomCode = null; t.leave(room.code); } } broadcastRoomUpdate(room); break;
    case 'kick': for (const tid of targets) { if (tid === room.host) continue; room.players.delete(tid); room.admins.delete(tid); const t = io.sockets.sockets.get(tid); if (t) { t.emit('admin:kicked', { by }); t.data.roomCode = null; t.leave(room.code); } } broadcastRoomUpdate(room); break;
    case 'tp': {
      const sub = args.slice(1);
      if (sub.length === 1) {
        const tn = sub[0].toLowerCase(); let dest = null;
        room.players.forEach((p) => { if (p.name.toLowerCase() === tn) dest = p; });
        if (!dest) break;
        for (const tid of targets) { const p = room.players.get(tid); if (!p) continue; p.pos = [...dest.pos]; io.to(room.code).emit('player:moved', { id: tid, pos: p.pos, yaw: p.yaw, pitch: p.pitch, flying: p.flying, noclip: p.noclip, invisible: p.invisible, health: p.health }); }
      } else if (sub.length >= 3) {
        const x = parseFloat(sub[0]), y = parseFloat(sub[1]), z = parseFloat(sub[2]);
        if (isNaN(x) || isNaN(y) || isNaN(z)) break;
        for (const tid of targets) { const p = room.players.get(tid); if (!p) continue; p.pos = [x, y, z]; io.to(room.code).emit('player:moved', { id: tid, pos: p.pos, yaw: p.yaw, pitch: p.pitch, flying: p.flying, noclip: p.noclip, invisible: p.invisible, health: p.health }); }
      }
      break;
    }
  }
}

setInterval(() => {
  rooms.forEach(room => {
    let hasFakes = false; room.players.forEach(p => { if (p.fake) hasFakes = true; });
    if (!hasFakes) return;
    room.players.forEach((p, id) => { if (!p.fake) return; p.pos[0] = Math.max(2, Math.min(W - 2, p.pos[0] + (Math.random() - 0.5) * 0.5)); p.pos[2] = Math.max(2, Math.min(W - 2, p.pos[2] + (Math.random() - 0.5) * 0.5)); p.yaw = Math.random() * Math.PI * 2; io.to(room.code).emit('player:moved', { id, pos: p.pos, yaw: p.yaw, pitch: 0, flying: false, noclip: false, invisible: false, health: p.health }); });
  });
}, 250);

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => console.log('Сервер: http://localhost:' + PORT));
