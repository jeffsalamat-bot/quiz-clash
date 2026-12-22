'use strict';

const crypto = require('crypto');

const TIME_LIMITS = [10, 15, 20, 30, 45, 60];
const MAX_OPTIONS = 4;
const MIN_OPTIONS = 2;
const MAX_PLAYERS = 200;
const MAX_QUESTIONS = 100;
const NICKNAME_MAX = 16;

const PRESET_BACKGROUNDS = [
  'confetti-fiesta',
  'neon-arcade',
  'sunset-glow',
  'starry-celebration',
  'tropical-party',
  'midnight-disco',
];

const AVATARS = ['🦊', '🐼', '🐸', '🐵', '🦄', '🐙', '🐯', '🦁', '🐨', '🐰', '🐶', '🐱', '🦖', '🐧', '🦉', '🐝', '🐳', '🦋', '🐲', '🤖', '👻', '🎃', '🍕', '🚀'];

class GameError extends Error {
  constructor(message, code = 'GAME_ERROR') {
    super(message);
    this.code = code;
  }
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const MAX_IMAGE_DATA_LENGTH = 1500000;

function cleanString(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

function validateBackground(bg) {
  const fallback = { type: 'preset', id: PRESET_BACKGROUNDS[0] };
  if (!bg || typeof bg !== 'object') return fallback;
  if (bg.type === 'preset' && PRESET_BACKGROUNDS.includes(bg.id)) {
    return { type: 'preset', id: bg.id };
  }
  if (bg.type === 'gradient' && HEX_RE.test(bg.color1) && HEX_RE.test(bg.color2)) {
    const angle = Number.isFinite(bg.angle) ? Math.max(0, Math.min(360, Math.round(bg.angle))) : 135;
    return { type: 'gradient', color1: bg.color1.toLowerCase(), color2: bg.color2.toLowerCase(), angle };
  }
  if (bg.type === 'image' && typeof bg.src === 'string') {
    const src = bg.src.trim();
    if (/^https?:\/\//i.test(src) && src.length <= 2048) return { type: 'image', src };
    if (DATA_IMAGE_RE.test(src) && src.length <= MAX_IMAGE_DATA_LENGTH) return { type: 'image', src };
  }
  return fallback;
}

const MAX_QUESTION_IMAGE_LENGTH = 600 * 1024; // 600 KB of data URL text
const HTTP_URL_RE = /^https?:\/\/[^\s"'<>]+$/i;

/** Optional question photo: '' when absent/invalid; otherwise an http(s) URL or a data:image/... URL. */
function validateQuestionImage(value) {
  if (typeof value !== 'string') return '';
  const src = value.trim();
  if (!src) return '';
  if (HTTP_URL_RE.test(src) && src.length <= 2048) return src;
  if (DATA_IMAGE_RE.test(src) && src.length <= MAX_QUESTION_IMAGE_LENGTH) return src;
  return '';
}

function validateQuiz(input) {
  if (!input || typeof input !== 'object') throw new GameError('Quiz is missing.', 'INVALID_QUIZ');
  const title = cleanString(input.title, 60) || 'Untitled Quiz';
  if (!Array.isArray(input.questions) || input.questions.length === 0) {
    throw new GameError('Add at least one question before hosting.', 'INVALID_QUIZ');
  }
  if (input.questions.length > MAX_QUESTIONS) {
    throw new GameError('A quiz can have at most ' + MAX_QUESTIONS + ' questions.', 'INVALID_QUIZ');
  }
  const questions = input.questions.map((q, i) => {
    const n = i + 1;
    if (!q || typeof q !== 'object') throw new GameError('Question ' + n + ' is invalid.', 'INVALID_QUIZ');
    const type = q.type === 'tf' ? 'tf' : 'mc';
    const text = cleanString(q.text, 200);
    if (!text) throw new GameError('Question ' + n + ' has no text.', 'INVALID_QUIZ');
    let options;
    if (type === 'tf') {
      options = ['True', 'False'];
    } else {
      if (!Array.isArray(q.options)) throw new GameError('Question ' + n + ' needs answer options.', 'INVALID_QUIZ');
      options = q.options.map((o) => cleanString(o, 80));
      if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) {
        throw new GameError('Question ' + n + ' must have 2 to 4 answers.', 'INVALID_QUIZ');
      }
      if (options.some((o) => !o)) throw new GameError('Question ' + n + ' has an empty answer.', 'INVALID_QUIZ');
    }
    const correctIndex = Number(q.correctIndex);
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
      throw new GameError('Question ' + n + ' needs a correct answer selected.', 'INVALID_QUIZ');
    }
    const timeLimit = TIME_LIMITS.includes(Number(q.timeLimit)) ? Number(q.timeLimit) : 20;
    const pointsMode = q.pointsMode === 'double' ? 'double' : 'standard';
    const image = validateQuestionImage(q.image != null ? q.image : q.imageUrl);
    return { type, text, options, correctIndex, timeLimit, pointsMode, image };
  });
  return { title, questions, background: validateBackground(input.background) };
}

/**
 * Speed based scoring.
 * Correct answers earn between 50% and 100% of the max (1000 standard / 2000 double)
 * depending on how quickly the answer arrived. Streaks of 2+ correct in a row add
 * +100 per streak step beyond the first, capped at +500.
 */
function computeScore({ correct, elapsedMs, timeLimitMs, pointsMode, streak }) {
  if (!correct) return { base: 0, streakBonus: 0, points: 0 };
  const max = pointsMode === 'double' ? 2000 : 1000;
  const ratio = Math.max(0, Math.min(1, elapsedMs / Math.max(1, timeLimitMs)));
  const base = Math.round(max * (1 - ratio / 2));
  const streakBonus = streak >= 2 ? Math.min(streak - 1, 5) * 100 : 0;
  return { base, streakBonus, points: base + streakBonus };
}

/** Rank players: score desc, then join order asc. Ties share a rank. */
function rankPlayers(players) {
  const sorted = [...players].sort((a, b) => b.score - a.score || a.joinOrder - b.joinOrder);
  let lastScore = null;
  let lastRank = 0;
  return sorted.map((p, i) => {
    const rank = p.score === lastScore ? lastRank : i + 1;
    lastScore = p.score;
    lastRank = rank;
    return { player: p, rank };
  });
}

class GameManager {
  constructor(opts = {}) {
    this.rooms = new Map();
    this.getReadyMs = opts.getReadyMs ?? 3000;
    this.revealDelayMs = opts.revealDelayMs ?? 400;
    this.hostGraceMs = opts.hostGraceMs ?? 2 * 60 * 1000;
    this.onEvent = opts.onEvent || (() => {});
    this.now = opts.now || (() => Date.now());
    this.autoTimers = opts.autoTimers !== false;
  }

  _emit(room, event, payload) {
    try {
      this.onEvent(room, event, payload);
    } catch (err) {
      console.error('onEvent error', err);
    }
  }

  _clearTimer(room) {
    if (room.timer) {
      clearTimeout(room.timer);
      room.timer = null;
    }
  }

  _schedule(room, ms, fn) {
    this._clearTimer(room);
    if (!this.autoTimers) return;
    room.timer = setTimeout(() => {
      room.timer = null;
      try {
        fn();
      } catch (err) {
        console.error('timer error', err);
      }
    }, Math.max(0, ms));
    if (room.timer.unref) room.timer.unref();
  }

  _generatePin() {
    for (let attempt = 0; attempt < 50; attempt++) {
      const pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      if (!this.rooms.has(pin)) return pin;
    }
    throw new GameError('Could not allocate a game PIN, please try again.', 'PIN_EXHAUSTED');
  }

  getRoom(pin) {
    if (typeof pin !== 'string' && typeof pin !== 'number') return null;
    return this.rooms.get(String(pin).replace(/\D/g, '')) || null;
  }

  _requireRoom(pin) {
    const room = this.getRoom(pin);
    if (!room) throw new GameError('Game not found. Check the PIN.', 'NOT_FOUND');
    return room;
  }

  _requireHost(pin, hostToken) {
    const room = this._requireRoom(pin);
    if (!hostToken || room.hostToken !== hostToken) throw new GameError('Only the host can do that.', 'NOT_HOST');
    return room;
  }

  _activePlayers(room) {
    return [...room.players.values()].filter((p) => !p.kicked);
  }

  createRoom({ quiz, socketId = null, settings = {} } = {}) {
    const validQuiz = validateQuiz(quiz);
    const pin = this._generatePin();
    const room = {
      pin,
      hostToken: crypto.randomBytes(16).toString('hex'),
      hostSocketId: socketId,
      hostConnected: true,
      hostDisconnectedAt: null,
      quiz: validQuiz,
      background: validQuiz.background,
      settings: {
        showQuestionOnPlayers: settings.showQuestionOnPlayers !== false,
      },
      state: 'lobby',
      players: new Map(),
      joinCounter: 0,
      currentIndex: -1,
      questionStartedAt: null,
      questionEndsAt: null,
      phaseEndsAt: null,
      answers: new Map(),
      answeredCount: 0,
      lastResults: null,
      leaderboard: null,
      timer: null,
      createdAt: this.now(),
    };
    this.rooms.set(pin, room);
    return room;
  }

  closeRoom(pin, hostToken) {
    const room = this._requireHost(pin, hostToken);
    this._destroyRoom(room, 'closed');
  }

  _destroyRoom(room, reason) {
    this._clearTimer(room);
    this.rooms.delete(room.pin);
    room.state = 'closed';
    this._emit(room, 'room_closed', { reason });
  }

  reconnectHost(pin, hostToken, socketId) {
    const room = this._requireHost(pin, hostToken);
    room.hostSocketId = socketId;
    room.hostConnected = true;
    room.hostDisconnectedAt = null;
    this._emit(room, 'host_reconnected', {});
    return room;
  }

  hostDisconnected(socketId) {
    const affected = [];
    for (const room of this.rooms.values()) {
      if (room.hostSocketId === socketId && room.hostConnected) {
        room.hostConnected = false;
        room.hostDisconnectedAt = this.now();
        affected.push(room);
        this._emit(room, 'host_disconnected', {});
      }
    }
    return affected;
  }

  joinPlayer(pin, { nickname, avatar, playerId } = {}, socketId = null) {
    const room = this._requireRoom(pin);
    const name = cleanString(nickname, NICKNAME_MAX);
    const chosenAvatar = AVATARS.includes(avatar) ? avatar : AVATARS[0];

    if (playerId && room.players.has(playerId)) {
      const existing = room.players.get(playerId);
      if (existing.kicked) throw new GameError('You were removed from this game by the host.', 'KICKED');
      existing.connected = true;
      existing.socketId = socketId;
      existing.disconnectedAt = null;
      this._emit(room, 'player_reconnected', { playerId: existing.id });
      return { room, player: existing, reconnected: true };
    }

    if (room.state !== 'lobby') {
      throw new GameError('This game has already started.', 'IN_PROGRESS');
    }
    if (!name) throw new GameError('Please enter a nickname.', 'INVALID_NICKNAME');
    const active = this._activePlayers(room);
    if (active.length >= MAX_PLAYERS) throw new GameError('This game is full.', 'FULL');
    if (active.some((p) => p.nickname.toLowerCase() === name.toLowerCase())) {
      throw new GameError('That nickname is already taken. Try another!', 'NICKNAME_TAKEN');
    }
    const player = {
      id: crypto.randomBytes(12).toString('hex'),
      nickname: name,
      avatar: chosenAvatar,
      score: 0,
      streak: 0,
      bestStreak: 0,
      correctCount: 0,
      answeredCount: 0,
      connected: true,
      socketId,
      disconnectedAt: null,
      kicked: false,
      joinOrder: room.joinCounter++,
      rank: null,
      previousRank: null,
      gained: 0,
      lastResult: null,
    };
    room.players.set(player.id, player);
    this._emit(room, 'player_joined', { playerId: player.id });
    return { room, player, reconnected: false };
  }

  playerDisconnected(socketId) {
    const affected = [];
    for (const room of this.rooms.values()) {
      for (const p of room.players.values()) {
        if (p.socketId === socketId && p.connected) {
          p.connected = false;
          p.socketId = null;
          p.disconnectedAt = this.now();
          affected.push({ room, player: p });
          this._emit(room, 'player_disconnected', { playerId: p.id });
        }
      }
    }
    for (const { room } of affected) this._maybeEndQuestionEarly(room);
    return affected;
  }

  kickPlayer(pin, hostToken, playerId) {
    const room = this._requireHost(pin, hostToken);
    const player = room.players.get(playerId);
    if (!player || player.kicked) throw new GameError('Player not found.', 'NOT_FOUND');
    player.kicked = true;
    player.connected = false;
    const socketId = player.socketId;
    player.socketId = null;
    room.answers.delete(playerId);
    this._emit(room, 'player_kicked', { playerId, socketId });
    this._maybeEndQuestionEarly(room);
    return { room, player };
  }

  updateSettings(pin, hostToken, patch = {}) {
    const room = this._requireHost(pin, hostToken);
    if (typeof patch.showQuestionOnPlayers === 'boolean') {
      room.settings.showQuestionOnPlayers = patch.showQuestionOnPlayers;
    }
    if (patch.background !== undefined) {
      room.background = validateBackground(patch.background);
    }
    this._emit(room, 'settings_updated', {});
    return room;
  }

  startGame(pin, hostToken) {
    const room = this._requireHost(pin, hostToken);
    if (room.state !== 'lobby') throw new GameError('The game has already started.', 'BAD_STATE');
    if (this._activePlayers(room).length === 0) throw new GameError('Wait for at least one player to join.', 'NO_PLAYERS');
    room.currentIndex = -1;
    this._beginGetReady(room, 0);
    return room;
  }

  _beginGetReady(room, index) {
    room.currentIndex = index;
    room.state = 'getready';
    room.answers = new Map();
    room.answeredCount = 0;
    room.lastResults = null;
    room.leaderboard = null;
    room.phaseEndsAt = this.now() + this.getReadyMs;
    for (const { player, rank } of rankPlayers(this._activePlayers(room))) {
      player.previousRank = index === 0 ? null : rank;
    }
    this._emit(room, 'getready', { index });
    this._schedule(room, this.getReadyMs, () => this._beginQuestion(room));
  }

  _beginQuestion(room) {
    if (room.state !== 'getready') return;
    const q = room.quiz.questions[room.currentIndex];
    room.state = 'question';
    room.answers = new Map();
    room.answeredCount = 0;
    room.questionStartedAt = this.now();
    room.questionEndsAt = room.questionStartedAt + q.timeLimit * 1000;
    room.phaseEndsAt = room.questionEndsAt;
    this._emit(room, 'question', { index: room.currentIndex });
    this._schedule(room, q.timeLimit * 1000 + 250, () => this._endQuestion(room));
    this._maybeEndQuestionEarly(room);
  }

  submitAnswer(pin, playerId, choiceIndex) {
    const room = this._requireRoom(pin);
    const player = room.players.get(playerId);
    if (!player || player.kicked) throw new GameError('You are not in this game.', 'NOT_FOUND');
    if (room.state !== 'question') throw new GameError('Answers are not open right now.', 'BAD_STATE');
    const q = room.quiz.questions[room.currentIndex];
    const choice = Number(choiceIndex);
    if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) {
      throw new GameError('Invalid answer.', 'INVALID_ANSWER');
    }
    if (room.answers.has(playerId)) throw new GameError('You already answered.', 'ALREADY_ANSWERED');
    const now = this.now();
    if (now > room.questionEndsAt + 500) throw new GameError("Time's up!", 'TIME_UP');
    const elapsed = Math.max(0, Math.min(q.timeLimit * 1000, now - room.questionStartedAt));
    room.answers.set(playerId, { choice, elapsed, at: now });
    room.answeredCount = this._countAnswered(room);
    this._emit(room, 'answer_received', { playerId, answeredCount: room.answeredCount });
    this._maybeEndQuestionEarly(room);
    return { choice, locked: true };
  }

  _countAnswered(room) {
    let n = 0;
    for (const id of room.answers.keys()) {
      const p = room.players.get(id);
      if (p && !p.kicked) n++;
    }
    return n;
  }

  _maybeEndQuestionEarly(room) {
    if (room.state !== 'question') return;
    const connected = this._activePlayers(room).filter((p) => p.connected);
    if (connected.length === 0) return;
    const allAnswered = connected.every((p) => room.answers.has(p.id));
    if (allAnswered) {
      this._schedule(room, this.revealDelayMs, () => this._endQuestion(room));
    }
  }

  skipTimer(pin, hostToken) {
    const room = this._requireHost(pin, hostToken);
    if (room.state !== 'question') throw new GameError('No question is running.', 'BAD_STATE');
    this._endQuestion(room);
    return room;
  }

  _endQuestion(room) {
    if (room.state !== 'question') return;
    this._clearTimer(room);
    const q = room.quiz.questions[room.currentIndex];
    const players = this._activePlayers(room);
    const distribution = q.options.map(() => 0);
    let noAnswer = 0;

    for (const p of players) {
      const ans = room.answers.get(p.id);
      p.gained = 0;
      if (!ans) {
        p.streak = 0;
        p.lastResult = { answered: false, choice: null, correct: false, points: 0, base: 0, streakBonus: 0, streak: 0, elapsedMs: null };
        noAnswer++;
        continue;
      }
      distribution[ans.choice]++;
      p.answeredCount++;
      const correct = ans.choice === q.correctIndex;
      if (correct) {
        p.streak++;
        p.correctCount++;
        p.bestStreak = Math.max(p.bestStreak, p.streak);
      } else {
        p.streak = 0;
      }
      const s = computeScore({
        correct,
        elapsedMs: ans.elapsed,
        timeLimitMs: q.timeLimit * 1000,
        pointsMode: q.pointsMode,
        streak: p.streak,
      });
      p.score += s.points;
      p.gained = s.points;
      p.lastResult = {
        answered: true,
        choice: ans.choice,
        correct,
        points: s.points,
        base: s.base,
        streakBonus: s.streakBonus,
        streak: p.streak,
        elapsedMs: ans.elapsed,
      };
    }

    for (const { player, rank } of rankPlayers(players)) player.rank = rank;

    room.lastResults = {
      index: room.currentIndex,
      correctIndex: q.correctIndex,
      distribution,
      noAnswer,
      totalAnswers: distribution.reduce((a, b) => a + b, 0),
    };
    room.state = 'reveal';
    room.phaseEndsAt = null;
    this._emit(room, 'reveal', { index: room.currentIndex });
  }

  /** Host advances: getready -> question; question -> reveal; reveal -> leaderboard; leaderboard -> next getready | podium */
  next(pin, hostToken) {
    const room = this._requireHost(pin, hostToken);
    if (room.state === 'question') {
      this._endQuestion(room);
      return room;
    }
    if (room.state === 'reveal') {
      this._buildLeaderboard(room);
      room.state = 'leaderboard';
      this._emit(room, 'leaderboard', { index: room.currentIndex });
      return room;
    }
    if (room.state === 'leaderboard') {
      if (room.currentIndex + 1 < room.quiz.questions.length) {
        this._beginGetReady(room, room.currentIndex + 1);
      } else {
        room.state = 'podium';
        this._emit(room, 'podium', {});
      }
      return room;
    }
    if (room.state === 'getready') {
      this._clearTimer(room);
      this._beginQuestion(room);
      return room;
    }
    throw new GameError('Nothing to advance right now.', 'BAD_STATE');
  }

  _buildLeaderboard(room) {
    const players = this._activePlayers(room);
    const ranked = rankPlayers(players);
    const isFirst = room.currentIndex === 0;
    room.leaderboard = ranked.map(({ player, rank }) => {
      let change;
      let delta = 0;
      if (isFirst || player.previousRank == null) {
        change = 'new';
      } else {
        delta = player.previousRank - rank;
        change = delta > 0 ? 'up' : delta < 0 ? 'down' : 'same';
      }
      return {
        playerId: player.id,
        nickname: player.nickname,
        avatar: player.avatar,
        score: player.score,
        gained: player.gained,
        rank,
        previousRank: player.previousRank,
        change,
        delta,
        streak: player.streak,
        connected: player.connected,
      };
    });
  }

  endGame(pin, hostToken) {
    const room = this._requireHost(pin, hostToken);
    if (room.state === 'lobby' || room.state === 'podium') throw new GameError('The game is not running.', 'BAD_STATE');
    this._clearTimer(room);
    if (room.state === 'question') this._endQuestion(room);
    room.state = 'podium';
    this._emit(room, 'podium', {});
    return room;
  }

  playAgain(pin, hostToken) {
    const room = this._requireHost(pin, hostToken);
    if (room.state !== 'podium') throw new GameError('Finish the game first.', 'BAD_STATE');
    this._clearTimer(room);
    for (const p of [...room.players.values()]) {
      if (p.kicked) {
        room.players.delete(p.id);
        continue;
      }
      Object.assign(p, {
        score: 0, streak: 0, bestStreak: 0, correctCount: 0, answeredCount: 0,
        rank: null, previousRank: null, gained: 0, lastResult: null,
      });
    }
    room.state = 'lobby';
    room.currentIndex = -1;
    room.answers = new Map();
    room.answeredCount = 0;
    room.lastResults = null;
    room.leaderboard = null;
    room.phaseEndsAt = null;
    this._emit(room, 'lobby', { playAgain: true });
    return room;
  }

  getFinalResults(room) {
    const ranked = rankPlayers(this._activePlayers(room));
    const total = room.quiz.questions.length;
    const rows = ranked.map(({ player, rank }) => ({
      playerId: player.id,
      nickname: player.nickname,
      avatar: player.avatar,
      score: player.score,
      rank,
      correctCount: player.correctCount,
      answeredCount: player.answeredCount,
      accuracy: total ? Math.round((player.correctCount / total) * 100) : 0,
      bestStreak: player.bestStreak,
      connected: player.connected,
    }));
    return { podium: rows.slice(0, 3), scoreboard: rows, totalQuestions: total };
  }

  _publicPlayers(room) {
    return this._activePlayers(room)
      .sort((a, b) => a.joinOrder - b.joinOrder)
      .map((p) => ({ id: p.id, nickname: p.nickname, avatar: p.avatar, connected: p.connected, score: p.score }));
  }

  _baseView(room) {
    return {
      pin: room.pin,
      state: room.state,
      quizTitle: room.quiz.title,
      totalQuestions: room.quiz.questions.length,
      questionNumber: room.currentIndex + 1,
      background: room.background,
      settings: { ...room.settings },
      hostConnected: room.hostConnected,
      playerCount: this._activePlayers(room).length,
      serverNow: this.now(),
    };
  }

  _questionPublic(room) {
    const q = room.quiz.questions[room.currentIndex];
    if (!q) return null;
    return {
      index: room.currentIndex,
      type: q.type,
      text: q.text,
      options: q.options,
      timeLimit: q.timeLimit,
      pointsMode: q.pointsMode,
      image: q.image || '',
      startedAt: room.questionStartedAt,
      endsAt: room.questionEndsAt,
    };
  }

  getHostView(room) {
    const view = { ...this._baseView(room), role: 'host', players: this._publicPlayers(room) };
    view.phaseEndsAt = room.phaseEndsAt;
    if (['getready', 'question', 'reveal', 'leaderboard'].includes(room.state)) {
      view.question = this._questionPublic(room);
    }
    if (room.state === 'question') {
      view.answeredCount = this._countAnswered(room);
      view.connectedCount = this._activePlayers(room).filter((p) => p.connected).length;
    }
    if (room.state === 'reveal' || room.state === 'leaderboard') {
      view.results = room.lastResults;
    }
    if (room.state === 'leaderboard') {
      if (!room.leaderboard) this._buildLeaderboard(room);
      view.leaderboard = room.leaderboard;
      view.isLastQuestion = room.currentIndex + 1 >= room.quiz.questions.length;
    }
    if (room.state === 'podium') view.final = this.getFinalResults(room);
    return view;
  }

  getPlayerView(room, playerId) {
    const p = room.players.get(playerId);
    const view = { ...this._baseView(room), role: 'player' };
    view.phaseEndsAt = room.phaseEndsAt;
    if (!p) return view;
    view.you = {
      id: p.id,
      nickname: p.nickname,
      avatar: p.avatar,
      score: p.score,
      streak: p.streak,
      rank: p.rank,
      kicked: p.kicked,
    };
    if (room.state === 'lobby') {
      view.players = this._publicPlayers(room);
    }
    if (['getready', 'question'].includes(room.state)) {
      const q = this._questionPublic(room);
      view.question = {
        index: q.index,
        type: q.type,
        optionCount: q.options.length,
        options: q.type === 'tf' ? q.options : undefined,
        timeLimit: q.timeLimit,
        pointsMode: q.pointsMode,
        startedAt: q.startedAt,
        endsAt: q.endsAt,
        text: room.settings.showQuestionOnPlayers ? q.text : undefined,
        optionTexts: room.settings.showQuestionOnPlayers && q.type === 'mc' ? q.options : undefined,
        image: room.settings.showQuestionOnPlayers ? (q.image || '') : undefined,
      };
    }
    if (room.state === 'question') {
      const ans = room.answers.get(p.id);
      view.lockedChoice = ans ? ans.choice : null;
      view.answeredCount = this._countAnswered(room);
    }
    if (room.state === 'reveal' || room.state === 'leaderboard') {
      const q = room.quiz.questions[room.currentIndex];
      const lr = p.lastResult || { answered: false, correct: false, points: 0, choice: null, streak: 0, streakBonus: 0 };
      view.result = {
        ...lr,
        correctIndex: q.correctIndex,
        correctText: q.options[q.correctIndex],
        yourText: lr.choice != null ? q.options[lr.choice] : null,
        questionText: q.text,
        type: q.type,
        rank: p.rank,
        totalPlayers: this._activePlayers(room).length,
      };
    }
    if (room.state === 'leaderboard') {
      if (!room.leaderboard) this._buildLeaderboard(room);
      view.leaderboard = room.leaderboard;
      view.youLeaderboard = room.leaderboard.find((r) => r.playerId === p.id) || null;
      view.isLastQuestion = room.currentIndex + 1 >= room.quiz.questions.length;
    }
    if (room.state === 'podium') {
      const final = this.getFinalResults(room);
      view.final = {
        podium: final.podium,
        totalQuestions: final.totalQuestions,
        you: final.scoreboard.find((r) => r.playerId === p.id) || null,
        top: final.scoreboard.slice(0, 5),
      };
    }
    return view;
  }

  cleanup(now = this.now()) {
    const removed = [];
    for (const room of [...this.rooms.values()]) {
      const hostGone = !room.hostConnected && room.hostDisconnectedAt && now - room.hostDisconnectedAt > this.hostGraceMs;
      const anyConnected = this._activePlayers(room).some((p) => p.connected);
      const abandoned = !room.hostConnected && !anyConnected && room.hostDisconnectedAt && now - room.hostDisconnectedAt > 30 * 1000;
      if (hostGone || abandoned) {
        this._destroyRoom(room, hostGone ? 'host_left' : 'abandoned');
        removed.push(room.pin);
      }
    }
    return removed;
  }
}

module.exports = {
  GameManager,
  GameError,
  computeScore,
  rankPlayers,
  validateQuiz,
  validateBackground,
  validateQuestionImage,
  TIME_LIMITS,
  PRESET_BACKGROUNDS,
  AVATARS,
};
