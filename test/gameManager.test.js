'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { GameManager, computeScore, validateQuiz, validateBackground } = require('../src/gameManager');

function sampleQuiz(overrides = {}) {
  return {
    title: 'Test Quiz',
    background: { type: 'preset', id: 'neon-arcade' },
    questions: [
      { type: 'mc', text: 'Q1 MC', options: ['A', 'B', 'C', 'D'], correctIndex: 1, timeLimit: 20, pointsMode: 'standard' },
      { type: 'tf', text: 'Q2 TF', options: ['True', 'False'], correctIndex: 0, timeLimit: 10, pointsMode: 'double' },
      { type: 'mc', text: 'Q3 MC', options: ['X', 'Y'], correctIndex: 0, timeLimit: 30, pointsMode: 'standard' },
    ],
    ...overrides,
  };
}

function setup(opts = {}) {
  let clock = 1000000;
  const events = [];
  const gm = new GameManager({
    getReadyMs: 3000,
    revealDelayMs: 0,
    autoTimers: false,
    now: () => clock,
    onEvent: (room, event, payload) => events.push({ event, payload }),
    ...opts,
  });
  return {
    gm,
    events,
    advance: (ms) => { clock += ms; },
    now: () => clock,
  };
}

function addPlayers(gm, room, names) {
  return names.map((n, i) => gm.joinPlayer(room.pin, { nickname: n, avatar: '🦊' }, 'sock-' + n).player);
}

/** Start question immediately (skip get-ready countdown by calling next). */
function endIfRunning(gm, room) {
  if (room.state === 'question') gm._endQuestion(room);
}

function toQuestion(gm, room) {
  gm.next(room.pin, room.hostToken); // getready -> question
  assert.equal(room.state, 'question');
}

test('room creation assigns 6-digit PIN and host token', () => {
  const { gm } = setup();
  const room = gm.createRoom({ quiz: sampleQuiz() });
  assert.match(room.pin, /^\d{6}$/);
  assert.ok(room.hostToken.length >= 16);
  assert.equal(room.state, 'lobby');
  assert.equal(room.background.id, 'neon-arcade');
  const room2 = gm.createRoom({ quiz: sampleQuiz() });
  assert.notEqual(room.pin, room2.pin);
});

test('quiz validation rejects bad quizzes', () => {
  assert.throws(() => validateQuiz({ title: 'x', questions: [] }), /at least one/);
  assert.throws(() => validateQuiz({ title: 'x', questions: [{ type: 'mc', text: 'q', options: ['a'], correctIndex: 0 }] }), /2 to 4/);
  assert.throws(() => validateQuiz({ title: 'x', questions: [{ type: 'mc', text: 'q', options: ['a', 'b', 'c', 'd', 'e'], correctIndex: 0 }] }), /2 to 4/);
  assert.throws(() => validateQuiz({ title: 'x', questions: [{ type: 'mc', text: 'q', options: ['a', 'b'], correctIndex: 5 }] }), /correct answer/);
  assert.throws(() => validateQuiz({ title: 'x', questions: [{ type: 'mc', text: '', options: ['a', 'b'], correctIndex: 0 }] }), /no text/);
  const v = validateQuiz({ title: 'x', questions: [{ type: 'tf', text: 'q', correctIndex: 1, timeLimit: 7 }] });
  assert.deepEqual(v.questions[0].options, ['True', 'False']);
  assert.equal(v.questions[0].timeLimit, 20); // invalid time limit falls back
});

test('background validation accepts presets, gradients, urls and data images; rejects junk', () => {
  assert.deepEqual(validateBackground({ type: 'preset', id: 'midnight-disco' }), { type: 'preset', id: 'midnight-disco' });
  assert.deepEqual(validateBackground({ type: 'gradient', color1: '#ABCDEF', color2: '#123456' }), { type: 'gradient', color1: '#abcdef', color2: '#123456', angle: 135 });
  assert.equal(validateBackground({ type: 'image', src: 'https://example.com/a.png' }).type, 'image');
  assert.equal(validateBackground({ type: 'image', src: 'data:image/jpeg;base64,/9j/4AAQ' }).type, 'image');
  assert.equal(validateBackground({ type: 'image', src: 'javascript:alert(1)' }).type, 'preset');
  assert.equal(validateBackground({ type: 'preset', id: 'nope' }).type, 'preset');
});

test('players join, duplicate nicknames rejected, kick works', () => {
  const { gm } = setup();
  const room = gm.createRoom({ quiz: sampleQuiz() });
  const [a, b] = addPlayers(gm, room, ['Alice', 'Bob']);
  assert.equal(gm.getHostView(room).players.length, 2);
  assert.throws(() => gm.joinPlayer(room.pin, { nickname: 'alice' }), /already taken/);
  assert.throws(() => gm.joinPlayer(room.pin, { nickname: '   ' }), /nickname/);
  assert.throws(() => gm.joinPlayer('000000', { nickname: 'Zed' }), /not found/);
  gm.kickPlayer(room.pin, room.hostToken, b.id);
  assert.equal(gm.getHostView(room).players.length, 1);
  assert.equal(gm.getHostView(room).players[0].id, a.id);
  // kicked player cannot reconnect
  assert.throws(() => gm.joinPlayer(room.pin, { nickname: 'Bob', playerId: b.id }), /removed/);
  // nickname freed after kick
  assert.ok(gm.joinPlayer(room.pin, { nickname: 'Bob' }).player);
  // non-host cannot kick
  assert.throws(() => gm.kickPlayer(room.pin, 'wrong-token', a.id), /host/);
});

test('player reconnect keeps identity and score; late joins rejected after start', () => {
  const t = setup();
  const { gm } = t;
  const room = gm.createRoom({ quiz: sampleQuiz() });
  const [a, b] = addPlayers(gm, room, ['Alice', 'Bob']);
  gm.startGame(room.pin, room.hostToken);
  toQuestion(gm, room);
  t.advance(1000);
  gm.submitAnswer(room.pin, a.id, 1);
  gm.submitAnswer(room.pin, b.id, 0);
  gm._endQuestion(room);
  const scoreBefore = a.score;
  assert.ok(scoreBefore > 0);

  gm.playerDisconnected('sock-Alice');
  assert.equal(a.connected, false);
  const res = gm.joinPlayer(room.pin, { nickname: 'whatever', playerId: a.id }, 'sock-Alice-2');
  assert.equal(res.reconnected, true);
  assert.equal(res.player.id, a.id);
  assert.equal(res.player.nickname, 'Alice');
  assert.equal(res.player.score, scoreBefore);
  assert.equal(res.player.connected, true);
  assert.throws(() => gm.joinPlayer(room.pin, { nickname: 'Late' }), /already started/);
});

test('speed-based scoring: 500-1000 standard, doubled for double points, streak bonus', () => {
  assert.deepEqual(computeScore({ correct: true, elapsedMs: 0, timeLimitMs: 20000, pointsMode: 'standard', streak: 1 }), { base: 1000, streakBonus: 0, points: 1000 });
  assert.deepEqual(computeScore({ correct: true, elapsedMs: 20000, timeLimitMs: 20000, pointsMode: 'standard', streak: 1 }), { base: 500, streakBonus: 0, points: 500 });
  assert.equal(computeScore({ correct: true, elapsedMs: 10000, timeLimitMs: 20000, pointsMode: 'standard', streak: 1 }).points, 750);
  assert.equal(computeScore({ correct: true, elapsedMs: 0, timeLimitMs: 20000, pointsMode: 'double', streak: 1 }).points, 2000);
  assert.equal(computeScore({ correct: true, elapsedMs: 10000, timeLimitMs: 10000, pointsMode: 'double', streak: 1 }).points, 1000);
  assert.equal(computeScore({ correct: false, elapsedMs: 0, timeLimitMs: 20000, pointsMode: 'standard', streak: 0 }).points, 0);
  assert.equal(computeScore({ correct: true, elapsedMs: 0, timeLimitMs: 20000, pointsMode: 'standard', streak: 2 }).points, 1100);
  assert.equal(computeScore({ correct: true, elapsedMs: 0, timeLimitMs: 20000, pointsMode: 'standard', streak: 3 }).points, 1200);
  assert.equal(computeScore({ correct: true, elapsedMs: 0, timeLimitMs: 20000, pointsMode: 'standard', streak: 20 }).points, 1500);
});

test('MC and True/False answers score correctly, wrong/no answer scores 0', () => {
  const t = setup();
  const { gm } = t;
  const room = gm.createRoom({ quiz: sampleQuiz() });
  const [a, b, c] = addPlayers(gm, room, ['Alice', 'Bob', 'Cara']);
  gm.startGame(room.pin, room.hostToken);
  assert.equal(room.state, 'getready');
  toQuestion(gm, room);
  t.advance(2000);
  gm.submitAnswer(room.pin, a.id, 1); // correct
  gm.submitAnswer(room.pin, b.id, 3); // wrong
  assert.throws(() => gm.submitAnswer(room.pin, a.id, 1), /already answered/);
  assert.throws(() => gm.submitAnswer(room.pin, c.id, 9), /Invalid/);
  gm._endQuestion(room);
  assert.equal(room.state, 'reveal');
  assert.equal(a.lastResult.correct, true);
  assert.equal(a.lastResult.points, Math.round(1000 * (1 - (2000 / 20000) / 2)));
  assert.equal(b.score, 0);
  assert.equal(c.lastResult.answered, false);
  assert.equal(c.score, 0);
  assert.deepEqual(room.lastResults.distribution, [0, 1, 0, 1]);
  assert.equal(room.lastResults.noAnswer, 1);

  // Q2 true/false double points
  gm.next(room.pin, room.hostToken); // leaderboard
  gm.next(room.pin, room.hostToken); // getready Q2
  assert.equal(room.currentIndex, 1);
  toQuestion(gm, room);
  t.advance(0);
  gm.submitAnswer(room.pin, b.id, 0); // True correct
  gm.submitAnswer(room.pin, a.id, 1); // wrong
  gm.submitAnswer(room.pin, c.id, 0);
  endIfRunning(gm, room);
  assert.equal(b.lastResult.correct, true);
  assert.equal(b.score, 2000);
  assert.equal(a.lastResult.correct, false);
  assert.equal(c.streak, 1);
});

test('rank changes (delta) are computed across multiple questions', () => {
  const t = setup();
  const { gm } = t;
  const room = gm.createRoom({ quiz: sampleQuiz() });
  const [a, b, c] = addPlayers(gm, room, ['Alice', 'Bob', 'Cara']);
  gm.startGame(room.pin, room.hostToken);

  // Q1: Alice fastest correct, Bob slower correct, Cara wrong
  toQuestion(gm, room);
  t.advance(1000);
  gm.submitAnswer(room.pin, a.id, 1);
  t.advance(5000);
  gm.submitAnswer(room.pin, b.id, 1);
  gm.submitAnswer(room.pin, c.id, 0);
  endIfRunning(gm, room);
  assert.equal(room.state, 'reveal');
  gm.next(room.pin, room.hostToken);
  assert.equal(room.state, 'leaderboard');
  let lb = room.leaderboard;
  assert.deepEqual(lb.map((r) => r.nickname), ['Alice', 'Bob', 'Cara']);
  assert.ok(lb.every((r) => r.change === 'new'));
  assert.equal(lb[0].gained, a.score);

  // Q2 (double points T/F): Bob and Cara correct instantly, Alice wrong -> Bob 1st, Alice 2nd?, Cara gains 2000 from 0
  gm.next(room.pin, room.hostToken);
  toQuestion(gm, room);
  gm.submitAnswer(room.pin, b.id, 0);
  gm.submitAnswer(room.pin, c.id, 0);
  gm.submitAnswer(room.pin, a.id, 1);
  endIfRunning(gm, room);
  gm.next(room.pin, room.hostToken);
  lb = room.leaderboard;
  const byName = Object.fromEntries(lb.map((r) => [r.nickname, r]));
  // Bob: 2nd -> 1st (up +1)
  assert.equal(byName.Bob.rank, 1);
  assert.equal(byName.Bob.change, 'up');
  assert.equal(byName.Bob.delta, 1);
  assert.equal(byName.Bob.previousRank, 2);
  // Cara: 3rd -> 2nd
  assert.equal(byName.Cara.rank, 2);
  assert.equal(byName.Cara.delta, 1);
  // Alice: 1st -> 3rd
  assert.equal(byName.Alice.rank, 3);
  assert.equal(byName.Alice.change, 'down');
  assert.equal(byName.Alice.delta, -2);
  assert.equal(byName.Alice.gained, 0);

  // Q3: nobody answers -> all unchanged
  gm.next(room.pin, room.hostToken);
  toQuestion(gm, room);
  gm._endQuestion(room);
  gm.next(room.pin, room.hostToken);
  lb = room.leaderboard;
  assert.ok(lb.every((r) => r.change === 'same' && r.delta === 0));

  // Final podium
  gm.next(room.pin, room.hostToken);
  assert.equal(room.state, 'podium');
  const final = gm.getFinalResults(room);
  assert.deepEqual(final.podium.map((r) => r.nickname), ['Bob', 'Cara', 'Alice']);
  assert.equal(final.scoreboard.length, 3);
  const bob = final.scoreboard[0];
  assert.equal(bob.correctCount, 2);
  assert.equal(bob.accuracy, 67);

  // Player view includes personal leaderboard info
  const pv = gm.getPlayerView(room, a.id);
  assert.equal(pv.final.you.nickname, 'Alice');
});

test('host controls: cannot start with no players; play again resets scores and returns to lobby', () => {
  const t = setup();
  const { gm } = t;
  const room = gm.createRoom({ quiz: sampleQuiz() });
  assert.throws(() => gm.startGame(room.pin, room.hostToken), /at least one player/);
  const [a] = addPlayers(gm, room, ['Alice']);
  gm.startGame(room.pin, room.hostToken);
  for (let i = 0; i < 3; i++) {
    toQuestion(gm, room);
    gm.submitAnswer(room.pin, a.id, room.quiz.questions[i].correctIndex);
    endIfRunning(gm, room);
    gm.next(room.pin, room.hostToken);
    gm.next(room.pin, room.hostToken);
  }
  assert.equal(room.state, 'podium');
  assert.ok(a.score > 0);
  gm.playAgain(room.pin, room.hostToken);
  assert.equal(room.state, 'lobby');
  assert.equal(a.score, 0);
  assert.equal(a.streak, 0);
  assert.equal(gm.getHostView(room).players.length, 1);
});

test('player view hides correct answers and optionally question text', () => {
  const t = setup();
  const { gm } = t;
  const room = gm.createRoom({ quiz: sampleQuiz() });
  const [a] = addPlayers(gm, room, ['Alice']);
  gm.updateSettings(room.pin, room.hostToken, { showQuestionOnPlayers: false, background: { type: 'gradient', color1: '#112233', color2: '#445566' } });
  assert.equal(room.background.type, 'gradient');
  gm.startGame(room.pin, room.hostToken);
  toQuestion(gm, room);
  const pv = gm.getPlayerView(room, a.id);
  assert.equal(pv.question.text, undefined);
  assert.equal(pv.question.correctIndex, undefined);
  assert.equal(pv.question.optionCount, 4);
  assert.equal(pv.background.type, 'gradient');
  gm.updateSettings(room.pin, room.hostToken, { showQuestionOnPlayers: true });
  assert.equal(gm.getPlayerView(room, a.id).question.text, 'Q1 MC');
  assert.deepEqual(gm.getPlayerView(room, a.id).question.optionTexts, ['A', 'B', 'C', 'D']);
});

test('host disconnect/reconnect and cleanup of abandoned rooms', () => {
  let clock = 5000;
  const gm = new GameManager({ autoTimers: false, now: () => clock, hostGraceMs: 1000 });
  const room = gm.createRoom({ quiz: sampleQuiz(), socketId: 'host-sock' });
  gm.hostDisconnected('host-sock');
  assert.equal(room.hostConnected, false);
  gm.reconnectHost(room.pin, room.hostToken, 'host-sock-2');
  assert.equal(room.hostConnected, true);
  gm.hostDisconnected('host-sock-2');
  clock += 5000;
  const removed = gm.cleanup();
  assert.deepEqual(removed, [room.pin]);
  assert.equal(gm.getRoom(room.pin), null);
});

test('automatic timers advance getready -> question -> reveal', async () => {
  const gm = new GameManager({ getReadyMs: 20 });
  const room = gm.createRoom({ quiz: sampleQuiz() });
  gm.joinPlayer(room.pin, { nickname: 'Alice' }, 's1');
  gm.startGame(room.pin, room.hostToken);
  assert.equal(room.state, 'getready');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(room.state, 'question');
  gm.closeRoom(room.pin, room.hostToken);
  assert.equal(gm.rooms.size, 0);
});

// ---- Per-question photos ----
const PNG_DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test('question images: valid http(s)/data images kept, unsafe or oversized ones stripped', () => {
  const { validateQuestionImage } = require('../src/gameManager');
  assert.equal(validateQuestionImage('https://example.com/photo.jpg'), 'https://example.com/photo.jpg');
  assert.equal(validateQuestionImage('http://example.com/a.png'), 'http://example.com/a.png');
  assert.equal(validateQuestionImage(PNG_DATA), PNG_DATA);
  assert.equal(validateQuestionImage(''), '');
  assert.equal(validateQuestionImage(undefined), '');
  assert.equal(validateQuestionImage('javascript:alert(1)'), '');
  assert.equal(validateQuestionImage('  JavaScript:alert(1)'), '');
  assert.equal(validateQuestionImage('data:text/html;base64,PHNjcmlwdD4='), '');
  assert.equal(validateQuestionImage('data:image/svg+xml;base64,PHN2Zz4='), '');
  assert.equal(validateQuestionImage('ftp://example.com/a.png'), '');
  assert.equal(validateQuestionImage('data:image/jpeg;base64,' + 'A'.repeat(600 * 1024)), '');

  const quiz = sampleQuiz();
  quiz.questions[0].image = 'https://example.com/q1.jpg';
  quiz.questions[1].image = PNG_DATA;
  quiz.questions[2].image = 'javascript:alert(1)';
  const v = validateQuiz(quiz);
  assert.equal(v.questions[0].image, 'https://example.com/q1.jpg');
  assert.equal(v.questions[1].image, PNG_DATA);
  assert.equal(v.questions[2].image, '');
  // backward compatible: quizzes without image get ''
  assert.ok(validateQuiz(sampleQuiz()).questions.every((q) => q.image === ''));
});

test('question images reach the host in question/reveal and players only when showQuestionOnPlayers is on', () => {
  const t = setup();
  const { gm } = t;
  const quiz = sampleQuiz();
  quiz.questions[0].image = 'https://example.com/q1.jpg';
  const room = gm.createRoom({ quiz });
  const [a] = addPlayers(gm, room, ['Alice']);
  gm.startGame(room.pin, room.hostToken);
  toQuestion(gm, room);
  assert.equal(gm.getHostView(room).question.image, 'https://example.com/q1.jpg');
  assert.equal(gm.getPlayerView(room, a.id).question.image, 'https://example.com/q1.jpg');

  gm.updateSettings(room.pin, room.hostToken, { showQuestionOnPlayers: false });
  const hidden = gm.getPlayerView(room, a.id).question;
  assert.equal(hidden.image, undefined);
  assert.equal(hidden.text, undefined);
  assert.equal(gm.getHostView(room).question.image, 'https://example.com/q1.jpg');

  gm.updateSettings(room.pin, room.hostToken, { showQuestionOnPlayers: true });
  assert.equal(gm.getPlayerView(room, a.id).question.image, 'https://example.com/q1.jpg');

  gm.next(room.pin, room.hostToken); // -> reveal
  assert.equal(room.state, 'reveal');
  assert.equal(gm.getHostView(room).question.image, 'https://example.com/q1.jpg');

  // question without a photo reports ''
  gm.next(room.pin, room.hostToken); // leaderboard
  gm.next(room.pin, room.hostToken); // getready Q2
  toQuestion(gm, room);
  assert.equal(gm.getHostView(room).question.image, '');
});
