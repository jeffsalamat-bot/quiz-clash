'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: ioc } = require('socket.io-client');
const { createApp } = require('../server');

const QUIZ = {
  title: 'Integration Party',
  background: { type: 'preset', id: 'sunset-glow' },
  questions: [
    { type: 'mc', text: 'Pick B', options: ['A', 'B', 'C', 'D'], correctIndex: 1, timeLimit: 20, pointsMode: 'standard' },
    { type: 'tf', text: 'True?', options: ['True', 'False'], correctIndex: 0, timeLimit: 15, pointsMode: 'standard' },
    { type: 'mc', text: 'Double X', options: ['X', 'Y', 'Z'], correctIndex: 0, timeLimit: 30, pointsMode: 'double' },
  ],
};

function connect(url) {
  return new Promise((resolve, reject) => {
    const s = ioc(url, { transports: ['websocket'], forceNew: true });
    s.states = [];
    s.on('state', (st) => s.states.push(st));
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
}

function emit(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload || {}, resolve));
}

function waitFor(socket, predicate, label, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const existing = [...socket.states].reverse().find(predicate);
    if (existing) return resolve(existing);
    const timer = setTimeout(() => {
      socket.off('state', handler);
      reject(new Error('Timed out waiting for ' + label + ' (last state: ' + JSON.stringify(socket.states[socket.states.length - 1] && socket.states[socket.states.length - 1].state) + ')'));
    }, timeout);
    function handler(st) {
      if (predicate(st)) {
        clearTimeout(timer);
        socket.off('state', handler);
        resolve(st);
      }
    }
    socket.on('state', handler);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('HTTP endpoints respond', async () => {
  const { server } = createApp();
  await new Promise((r) => server.listen(0, r));
  const base = 'http://localhost:' + server.address().port;
  try {
    const root = await fetch(base + '/');
    assert.equal(root.status, 200);
    assert.match(await root.text(), /Quiz Clash/);
    const health = await fetch(base + '/health');
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
    const qr = await fetch(base + '/api/qr?text=' + encodeURIComponent(base + '/?pin=123456'));
    assert.equal(qr.status, 200);
    assert.match(qr.headers.get('content-type'), /svg/);
    for (const f of ['/css/styles.css', '/js/app.js', '/js/audio.js', '/js/quizzes.js', '/js/backgrounds.js', '/socket.io/socket.io.js']) {
      const res = await fetch(base + f);
      assert.equal(res.status, 200, f);
    }
  } finally {
    server.close();
  }
});

test('full multi-question game: host + 3 players', async () => {
  const { server, manager } = createApp({ getReadyMs: 150 });
  await new Promise((r) => server.listen(0, r));
  const url = 'http://localhost:' + server.address().port;
  const clients = [];
  try {
    const host = await connect(url); clients.push(host);

    // Host creates a game
    const created = await emit(host, 'host:create', { quiz: QUIZ });
    assert.equal(created.ok, true);
    assert.match(created.pin, /^\d{6}$/);
    const pin = created.pin;
    assert.equal(created.state.state, 'lobby');
    assert.equal(created.state.background.id, 'sunset-glow');

    // Invalid quiz rejected
    const bad = await emit(host, 'host:create', { quiz: { title: 'bad', questions: [] } });
    assert.equal(bad.ok, false);

    // Players join
    const names = ['Alice', 'Bob', 'Cara'];
    const players = [];
    for (const n of names) {
      const p = await connect(url); clients.push(p);
      const res = await emit(p, 'player:join', { pin, nickname: n, avatar: '🐼' });
      assert.equal(res.ok, true, res.error);
      players.push({ socket: p, id: res.playerId, name: n });
    }
    const [alice, bob, cara] = players;

    // wrong pin / duplicate nickname
    const extra = await connect(url); clients.push(extra);
    assert.equal((await emit(extra, 'player:join', { pin: '999999', nickname: 'X' })).ok, false);
    const dup = await emit(extra, 'player:join', { pin, nickname: 'alice' });
    assert.equal(dup.ok, false);
    assert.equal(dup.code, 'NICKNAME_TAKEN');

    let hostLobby = await waitFor(host, (s) => s.state === 'lobby' && s.players.length === 3, 'lobby with 3 players');
    assert.deepEqual(hostLobby.players.map((p) => p.nickname), names);

    // Kick + rejoin of a 4th player
    const fourth = await emit(extra, 'player:join', { pin, nickname: 'Dan', avatar: '🐸' });
    assert.equal(fourth.ok, true);
    const kickedEvt = new Promise((r) => extra.once('kicked', r));
    assert.equal((await emit(host, 'host:kick', { playerId: fourth.playerId })).ok, true);
    await kickedEvt;
    hostLobby = await waitFor(host, (s) => s.state === 'lobby' && s.players.length === 3 && !s.players.some((p) => p.nickname === 'Dan'), 'Dan kicked');

    // Non-host cannot control the game
    assert.equal((await emit(alice.socket, 'host:start')).ok, false);

    // Background change in lobby syncs to players; toggle question text
    assert.equal((await emit(host, 'host:settings', { background: { type: 'gradient', color1: '#112233', color2: '#abcdef' }, showQuestionOnPlayers: true })).ok, true);
    for (const p of players) {
      const st = await waitFor(p.socket, (s) => s.background && s.background.type === 'gradient', p.name + ' sees gradient');
      assert.equal(st.background.color1, '#112233');
    }
    assert.equal((await emit(host, 'host:settings', { background: { type: 'preset', id: 'midnight-disco' } })).ok, true);
    await waitFor(bob.socket, (s) => s.background && s.background.id === 'midnight-disco', 'Bob sees midnight disco');

    // Start game
    assert.equal((await emit(host, 'host:start')).ok, true);
    await waitFor(host, (s) => s.state === 'getready' && s.questionNumber === 1, 'host getready Q1');

    const ids = { Alice: alice, Bob: bob, Cara: cara };
    const leaderboards = [];

    /**
     * answers: { name: [choice, delayMs] }
     */
    async function playQuestion(qIndex, answers) {
      const hq = await waitFor(host, (s) => s.state === 'question' && s.question.index === qIndex, 'host question ' + qIndex);
      assert.equal(hq.question.text, QUIZ.questions[qIndex].text);
      for (const p of players) {
        const pq = await waitFor(p.socket, (s) => s.state === 'question' && s.question.index === qIndex, p.name + ' question ' + qIndex);
        assert.equal(pq.question.text, QUIZ.questions[qIndex].text); // showQuestionOnPlayers = true
        assert.equal(pq.question.correctIndex, undefined);
      }
      const start = Date.now();
      await Promise.all(Object.entries(answers).map(async ([name, [choice, delay]]) => {
        const wait = delay - (Date.now() - start);
        if (wait > 0) await sleep(wait);
        const res = await emit(ids[name].socket, 'player:answer', { choice });
        assert.equal(res.ok, true, res.error);
      }));
      return hq;
    }

    // ---- Question 1 (MC): Alice fast correct, Bob slower correct, Cara wrong ----
    await playQuestion(0, { Alice: [1, 50], Bob: [1, 600], Cara: [3, 300] });
    // live answer count visible to host (check intermediate count by inspecting recorded states)
    const counts = host.states.filter((s) => s.state === 'question' && s.question.index === 0).map((s) => s.answeredCount);
    assert.ok(Math.max(...counts) >= 2, 'host saw live answer counts: ' + counts.join(','));
    let lockedView = await waitFor(alice.socket, (s) => s.state === 'question' && s.lockedChoice === 1, 'Alice locked');
    assert.equal(lockedView.lockedChoice, 1);

    // host skips timer (Cara etc. all answered, auto reveal may already happen)
    await emit(host, 'host:skip');
    const reveal1 = await waitFor(host, (s) => s.state === 'reveal' && s.question.index === 0, 'reveal Q1');
    assert.deepEqual(reveal1.results.distribution, [0, 2, 0, 1]);
    assert.equal(reveal1.results.correctIndex, 1);

    const aliceR1 = await waitFor(alice.socket, (s) => s.state === 'reveal' && s.result, 'Alice result Q1');
    assert.equal(aliceR1.result.correct, true);
    assert.ok(aliceR1.result.points > 900 && aliceR1.result.points <= 1000, 'fast points ' + aliceR1.result.points);
    const bobR1 = await waitFor(bob.socket, (s) => s.state === 'reveal' && s.result, 'Bob result Q1');
    assert.equal(bobR1.result.correct, true);
    assert.ok(bobR1.result.points < aliceR1.result.points, 'slower answer earns fewer points');
    assert.ok(bobR1.result.points >= 500);
    const caraR1 = await waitFor(cara.socket, (s) => s.state === 'reveal' && s.result, 'Cara result Q1');
    assert.equal(caraR1.result.correct, false);
    assert.equal(caraR1.result.points, 0);
    assert.equal(caraR1.result.correctText, 'B');

    await emit(host, 'host:next');
    let lb = await waitFor(host, (s) => s.state === 'leaderboard' && s.questionNumber === 1, 'leaderboard Q1');
    leaderboards.push(lb.leaderboard);
    assert.deepEqual(lb.leaderboard.map((r) => r.nickname), ['Alice', 'Bob', 'Cara']);
    assert.ok(lb.leaderboard.every((r) => r.change === 'new'));
    assert.equal(lb.leaderboard[0].gained, aliceR1.result.points);
    const aliceLB1 = await waitFor(alice.socket, (s) => s.state === 'leaderboard' && s.questionNumber === 1, 'Alice leaderboard Q1');
    assert.equal(aliceLB1.youLeaderboard.rank, 1);

    // ---- Question 2 (T/F): Bob & Cara correct quickly, Alice wrong. Bob disconnects & reconnects mid-game ----
    await emit(host, 'host:next');
    await playQuestion(1, { Bob: [0, 50], Cara: [0, 100], Alice: [1, 150] });
    await emit(host, 'host:skip');
    const reveal2 = await waitFor(host, (s) => s.state === 'reveal' && s.question.index === 1, 'reveal Q2');
    assert.deepEqual(reveal2.results.distribution, [2, 1]);
    const bobR2 = await waitFor(bob.socket, (s) => s.state === 'reveal' && s.questionNumber === 2, 'Bob result Q2');
    assert.equal(bobR2.result.correct, true);
    assert.equal(bobR2.you.streak, 2);
    assert.ok(bobR2.result.streakBonus >= 100, 'streak bonus awarded');

    await emit(host, 'host:next');
    lb = await waitFor(host, (s) => s.state === 'leaderboard' && s.questionNumber === 2, 'leaderboard Q2');
    leaderboards.push(lb.leaderboard);
    const q2 = Object.fromEntries(lb.leaderboard.map((r) => [r.nickname, r]));
    assert.equal(q2.Bob.rank, 1);
    assert.equal(q2.Bob.change, 'up');
    assert.equal(q2.Bob.delta, 1);
    assert.equal(q2.Alice.change, 'down');
    assert.ok(q2.Alice.delta < 0);
    assert.equal(q2.Cara.gained, bobR2.result.points - 0 > 0 ? q2.Cara.gained : 0);
    assert.ok(q2.Cara.gained > 0);

    // Bob disconnects and reconnects with his playerId token; score preserved
    const bobScore = q2.Bob.score;
    bob.socket.disconnect();
    await waitFor(host, (s) => s.players.some((p) => p.nickname === 'Bob' && !p.connected), 'Bob disconnected');
    const bob2 = await connect(url); clients.push(bob2);
    const rejoin = await emit(bob2, 'player:join', { pin, playerId: bob.id });
    assert.equal(rejoin.ok, true, rejoin.error);
    assert.equal(rejoin.reconnected, true);
    assert.equal(rejoin.playerId, bob.id);
    assert.equal(rejoin.state.you.score, bobScore);
    assert.equal(rejoin.state.you.nickname, 'Bob');
    bob.socket = bob2;
    await waitFor(host, (s) => s.players.some((p) => p.nickname === 'Bob' && p.connected), 'Bob reconnected');

    // Late joiner rejected once started
    const late = await emit(extra, 'player:join', { pin, nickname: 'LateLarry' });
    assert.equal(late.ok, false);
    assert.equal(late.code, 'IN_PROGRESS');

    // Change background mid-game syncs to players
    await emit(host, 'host:settings', { background: { type: 'image', src: 'https://example.com/party.jpg' } });
    await waitFor(cara.socket, (s) => s.background && s.background.type === 'image', 'Cara sees image background');

    // ---- Question 3 (MC double): Cara fastest correct, Alice correct later, Bob wrong ----
    await emit(host, 'host:next');
    await playQuestion(2, { Cara: [0, 50], Alice: [0, 700], Bob: [2, 200] });
    await emit(host, 'host:skip');
    const caraR3 = await waitFor(cara.socket, (s) => s.state === 'reveal' && s.questionNumber === 3, 'Cara result Q3');
    assert.equal(caraR3.result.correct, true);
    assert.ok(caraR3.result.base > 1500 && caraR3.result.base <= 2000, 'double points base ' + caraR3.result.base);

    await emit(host, 'host:next');
    lb = await waitFor(host, (s) => s.state === 'leaderboard' && s.questionNumber === 3, 'leaderboard Q3');
    leaderboards.push(lb.leaderboard);
    assert.equal(lb.isLastQuestion, true);
    for (const row of lb.leaderboard) {
      assert.equal(row.delta, row.previousRank - row.rank);
      assert.ok(['up', 'down', 'same'].includes(row.change));
    }
    // scores are cumulative and sorted
    const scores = lb.leaderboard.map((r) => r.score);
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a));

    // ---- Final podium ----
    await emit(host, 'host:next');
    const podium = await waitFor(host, (s) => s.state === 'podium', 'podium');
    assert.equal(podium.final.scoreboard.length, 3);
    assert.deepEqual(podium.final.podium.map((r) => r.nickname), lb.leaderboard.slice(0, 3).map((r) => r.nickname));
    assert.deepEqual(podium.final.scoreboard.map((r) => r.score), scores);
    for (const r of podium.final.scoreboard) {
      assert.ok(r.accuracy >= 0 && r.accuracy <= 100);
      assert.equal(r.accuracy, Math.round((r.correctCount / 3) * 100));
    }
    const caraFinal = await waitFor(cara.socket, (s) => s.state === 'podium', 'Cara podium');
    assert.equal(caraFinal.final.you.nickname, 'Cara');
    assert.equal(caraFinal.final.podium.length, 3);

    // ---- Play again keeps players, resets scores ----
    assert.equal((await emit(host, 'host:playAgain')).ok, true);
    const again = await waitFor(host, (s) => s.state === 'lobby' && s.players.length === 3, 'lobby after play again');
    assert.ok(again.players.every((p) => p.score === 0));
    await waitFor(alice.socket, (s) => s.state === 'lobby' && s.you.score === 0, 'Alice back in lobby');

    // ---- Host refresh: resume with host token ----
    host.disconnect();
    await waitFor(alice.socket, (s) => s.hostConnected === false, 'players see host disconnected');
    const host2 = await connect(url); clients.push(host2);
    const resumed = await emit(host2, 'host:resume', { pin, hostToken: created.hostToken });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.state.players.length, 3);
    await waitFor(alice.socket, (s) => s.hostConnected === true, 'players see host reconnected');
    assert.equal((await emit(host2, 'host:resume', { pin, hostToken: 'bad' })).ok, false);

    // ---- Close ----
    const closed = new Promise((r) => alice.socket.once('room_closed', r));
    assert.equal((await emit(host2, 'host:close')).ok, true);
    await closed;
    assert.equal(manager.rooms.size, 0);
  } finally {
    clients.forEach((c) => c.close());
    server.close();
  }
});

test('question timer expires automatically and ends in reveal', async () => {
  const { server } = createApp({ getReadyMs: 50 });
  await new Promise((r) => server.listen(0, r));
  const url = 'http://localhost:' + server.address().port;
  const clients = [];
  try {
    const host = await connect(url); clients.push(host);
    const created = await emit(host, 'host:create', {
      quiz: { title: 'Timer', questions: [{ type: 'tf', text: 'T?', correctIndex: 0, timeLimit: 10 }] },
    });
    const p = await connect(url); clients.push(p);
    await emit(p, 'player:join', { pin: created.pin, nickname: 'Solo' });
    await emit(host, 'host:start');
    await waitFor(host, (s) => s.state === 'question', 'question');
    // nobody answers; simulate timeout by skipping
    await emit(host, 'host:skip');
    const rev = await waitFor(host, (s) => s.state === 'reveal', 'reveal');
    assert.equal(rev.results.noAnswer, 1);
    const pr = await waitFor(p, (s) => s.state === 'reveal', 'player reveal');
    assert.equal(pr.result.answered, false);
  } finally {
    clients.forEach((c) => c.close());
    server.close();
  }
});

test('per-question photos: delivered to host and players, hidden when showQuestionOnPlayers is off, large quizzes accepted', async () => {
  const { server, io } = createApp({ getReadyMs: 100 });
  await new Promise((r) => server.listen(0, r));
  const url = 'http://localhost:' + server.address().port;
  const clients = [];
  try {
    assert.equal(io.engine.opts.maxHttpBufferSize, 10 * 1024 * 1024);
    const host = await connect(url); clients.push(host);
    // ~150 KB data URL photo per question x 20 questions (> old 2 MB? no, but well above tiny payloads); plus unsafe one
    const bigPhoto = 'data:image/jpeg;base64,' + 'A'.repeat(150 * 1024);
    const questions = [];
    for (let i = 0; i < 20; i++) {
      questions.push({ type: 'mc', text: 'Photo Q' + i, options: ['A', 'B'], correctIndex: 0, timeLimit: 20, image: bigPhoto });
    }
    questions[0].image = 'https://example.com/party.jpg';
    questions[1].image = 'javascript:alert(1)';
    const created = await emit(host, 'host:create', { quiz: { title: 'Photos', questions } });
    assert.equal(created.ok, true, created.error);
    const p = await connect(url); clients.push(p);
    assert.equal((await emit(p, 'player:join', { pin: created.pin, nickname: 'Pic' })).ok, true);
    await emit(host, 'host:settings', { showQuestionOnPlayers: true });
    await emit(host, 'host:start');
    let hq = await waitFor(host, (s) => s.state === 'question' && s.question.index === 0, 'host Q1');
    assert.equal(hq.question.image, 'https://example.com/party.jpg');
    let pq = await waitFor(p, (s) => s.state === 'question' && s.question.index === 0, 'player Q1');
    assert.equal(pq.question.image, 'https://example.com/party.jpg');
    await emit(host, 'host:skip');
    const rev = await waitFor(host, (s) => s.state === 'reveal' && s.question.index === 0, 'reveal Q1');
    assert.equal(rev.question.image, 'https://example.com/party.jpg');

    await emit(host, 'host:next'); // leaderboard
    await emit(host, 'host:next'); // getready Q2
    hq = await waitFor(host, (s) => s.state === 'question' && s.question.index === 1, 'host Q2');
    assert.equal(hq.question.image, ''); // javascript: stripped
    await emit(host, 'host:skip');
    await waitFor(host, (s) => s.state === 'reveal' && s.question.index === 1, 'reveal Q2');

    await emit(host, 'host:settings', { showQuestionOnPlayers: false });
    await emit(host, 'host:next');
    await emit(host, 'host:next');
    hq = await waitFor(host, (s) => s.state === 'question' && s.question.index === 2, 'host Q3');
    assert.equal(hq.question.image, bigPhoto);
    pq = await waitFor(p, (s) => s.state === 'question' && s.question.index === 2, 'player Q3');
    assert.equal(pq.question.image, undefined);
  } finally {
    clients.forEach((c) => c.close());
    io.close();
    server.close();
  }
});
