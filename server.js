'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { GameManager, GameError, validateQuiz } = require('./src/gameManager');

const PORT = Number(process.env.PORT) || 3000;

function createApp(options = {}) {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    maxHttpBufferSize: 10 * 1024 * 1024, // 10 MB: quizzes may include many compressed question photos
    pingTimeout: 30000,
    pingInterval: 10000,
  });

  const manager = new GameManager({
    getReadyMs: options.getReadyMs ?? 3000,
    onEvent: (room, event, payload) => broadcast(room, event, payload),
  });

  // Track which room/role each socket belongs to
  const socketMeta = new Map(); // socketId -> { role, pin, playerId, hostToken }

  function roomChannel(pin) {
    return 'room:' + pin;
  }

  function broadcast(room, event, payload) {
    if (event === 'player_kicked' && payload && payload.socketId) {
      const s = io.sockets.sockets.get(payload.socketId);
      if (s) {
        s.emit('kicked', { message: 'You were removed from the game by the host.' });
        s.leave(roomChannel(room.pin));
        socketMeta.delete(s.id);
      }
    }
    if (event === 'room_closed') {
      io.to(roomChannel(room.pin)).emit('room_closed', { reason: payload.reason, message: 'The host ended this game.' });
      return;
    }
    if (event === 'player_joined') {
      io.to(roomChannel(room.pin)).emit('player_joined', { playerId: payload.playerId });
    }
    sendState(room);
  }

  function sendState(room) {
    if (!manager.rooms.has(room.pin) && room.state !== 'closed') return;
    if (room.hostSocketId && room.hostConnected) {
      const hs = io.sockets.sockets.get(room.hostSocketId);
      if (hs) hs.emit('state', manager.getHostView(room));
    }
    for (const p of room.players.values()) {
      if (p.socketId && p.connected && !p.kicked) {
        const ps = io.sockets.sockets.get(p.socketId);
        if (ps) ps.emit('state', manager.getPlayerView(room, p.id));
      }
    }
  }

  function ackError(ack, err) {
    const message = err instanceof GameError ? err.message : 'Something went wrong. Please try again.';
    const code = err instanceof GameError ? err.code : 'SERVER_ERROR';
    if (!(err instanceof GameError)) console.error(err);
    if (typeof ack === 'function') ack({ ok: false, error: message, code });
  }

  function detachSocket(socket) {
    const meta = socketMeta.get(socket.id);
    if (!meta) return;
    socketMeta.delete(socket.id);
    socket.leave(roomChannel(meta.pin));
  }

  io.on('connection', (socket) => {
    socket.on('host:create', (payload, ack) => {
      try {
        const data = payload || {};
        validateQuiz(data.quiz); // validate before touching any existing session on this socket
        detachSocket(socket);
        const room = manager.createRoom({ quiz: data.quiz, socketId: socket.id, settings: data.settings || {} });
        socketMeta.set(socket.id, { role: 'host', pin: room.pin, hostToken: room.hostToken });
        socket.join(roomChannel(room.pin));
        if (typeof ack === 'function') ack({ ok: true, pin: room.pin, hostToken: room.hostToken, state: manager.getHostView(room) });
      } catch (err) {
        ackError(ack, err);
      }
    });

    socket.on('host:resume', (payload, ack) => {
      try {
        const { pin, hostToken } = payload || {};
        const existing = manager.getRoom(pin);
        const oldSocketId = existing ? existing.hostSocketId : null;
        const room = manager.reconnectHost(pin, hostToken, socket.id);
        if (oldSocketId && oldSocketId !== socket.id) {
          const old = io.sockets.sockets.get(oldSocketId);
          if (old) {
            socketMeta.delete(old.id);
            old.leave(roomChannel(room.pin));
            old.emit('host_replaced', { message: 'This game was opened in another tab or window.' });
          }
        }
        detachSocket(socket);
        socketMeta.set(socket.id, { role: 'host', pin: room.pin, hostToken });
        socket.join(roomChannel(room.pin));
        if (typeof ack === 'function') ack({ ok: true, pin: room.pin, hostToken, state: manager.getHostView(room) });
        sendState(room);
      } catch (err) {
        ackError(ack, err);
      }
    });

    const hostAction = (event, fn) => {
      socket.on(event, (payload, ack) => {
        try {
          const meta = socketMeta.get(socket.id);
          if (!meta || meta.role !== 'host') throw new GameError('Only the host can do that.', 'NOT_HOST');
          const room = fn(meta, payload || {});
          if (typeof ack === 'function') ack({ ok: true, state: room ? manager.getHostView(room) : null });
        } catch (err) {
          ackError(ack, err);
        }
      });
    };

    hostAction('host:start', (meta) => manager.startGame(meta.pin, meta.hostToken));
    hostAction('host:next', (meta) => manager.next(meta.pin, meta.hostToken));
    hostAction('host:skip', (meta) => manager.skipTimer(meta.pin, meta.hostToken));
    hostAction('host:end', (meta) => manager.endGame(meta.pin, meta.hostToken));
    hostAction('host:playAgain', (meta) => manager.playAgain(meta.pin, meta.hostToken));
    hostAction('host:kick', (meta, payload) => manager.kickPlayer(meta.pin, meta.hostToken, payload.playerId).room);
    hostAction('host:settings', (meta, payload) => manager.updateSettings(meta.pin, meta.hostToken, payload));
    hostAction('host:close', (meta) => {
      manager.closeRoom(meta.pin, meta.hostToken);
      socketMeta.delete(socket.id);
      return null;
    });

    socket.on('player:join', (payload, ack) => {
      try {
        const data = payload || {};
        const pin = String(data.pin || '').replace(/\D/g, '');
        // Only detach from a previous session if the join can succeed or is a reconnect.
        const target = manager.getRoom(pin);
        if (!target) throw new GameError('Game not found. Check the PIN.', 'NOT_FOUND');
        detachSocket(socket);
        const { room, player, reconnected } = manager.joinPlayer(
          pin,
          { nickname: data.nickname, avatar: data.avatar, playerId: data.playerId },
          socket.id
        );
        socketMeta.set(socket.id, { role: 'player', pin: room.pin, playerId: player.id });
        socket.join(roomChannel(room.pin));
        if (typeof ack === 'function') {
          ack({ ok: true, pin: room.pin, playerId: player.id, reconnected, state: manager.getPlayerView(room, player.id) });
        }
        sendState(room);
      } catch (err) {
        ackError(ack, err);
      }
    });

    socket.on('player:answer', (payload, ack) => {
      try {
        const meta = socketMeta.get(socket.id);
        if (!meta || meta.role !== 'player') throw new GameError('Join a game first.', 'NOT_PLAYER');
        const result = manager.submitAnswer(meta.pin, meta.playerId, (payload || {}).choice);
        if (typeof ack === 'function') ack({ ok: true, ...result });
      } catch (err) {
        ackError(ack, err);
      }
    });

    socket.on('player:leave', () => {
      detachSocket(socket);
      manager.playerDisconnected(socket.id);
    });

    socket.on('disconnect', () => {
      const meta = socketMeta.get(socket.id);
      socketMeta.delete(socket.id);
      if (!meta) return;
      if (meta.role === 'host') {
        manager.hostDisconnected(socket.id);
      } else {
        manager.playerDisconnected(socket.id);
      }
    });
  });

  // Periodic cleanup of abandoned rooms
  const cleanupInterval = setInterval(() => manager.cleanup(), 30 * 1000);
  if (cleanupInterval.unref) cleanupInterval.unref();

  app.disable('x-powered-by');
  app.get('/health', (req, res) => {
    res.json({ ok: true, status: 'healthy', rooms: manager.rooms.size, uptime: Math.round(process.uptime()) });
  });

  app.get('/api/qr', async (req, res) => {
    const text = typeof req.query.text === 'string' ? req.query.text : '';
    if (!text || text.length > 512 || !/^https?:\/\//i.test(text)) {
      return res.status(400).json({ ok: false, error: 'Provide a valid http(s) URL in ?text=' });
    }
    try {
      const svg = await QRCode.toString(text, {
        type: 'svg',
        margin: 1,
        errorCorrectionLevel: 'M',
        color: { dark: '#1b1035', light: '#ffffff' },
      });
      res.set('Content-Type', 'image/svg+xml');
      res.set('Cache-Control', 'public, max-age=300');
      res.send(svg);
    } catch (err) {
      res.status(500).json({ ok: false, error: 'Could not generate QR code.' });
    }
  });

  app.get('/api/avatars', (req, res) => {
    res.json({ avatars: require('./src/gameManager').AVATARS });
  });

  app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: 0 }));

  app.use((req, res) => {
    res.status(404).sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  return { app, server, io, manager, cleanupInterval };
}

if (require.main === module) {
  const { server } = createApp();
  server.listen(PORT, '0.0.0.0', () => {
    console.log('Quiz Clash running on http://localhost:' + PORT);
  });
}

module.exports = { createApp };
