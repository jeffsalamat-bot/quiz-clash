/* Quiz Clash client application */
(function () {
  'use strict';

  const Store = window.QuizStore;
  const BG = window.Backgrounds;
  const Audio = window.QuizAudio;

  const AVATARS = ['🦊', '🐼', '🐸', '🐵', '🦄', '🐙', '🐯', '🦁', '🐨', '🐰', '🐶', '🐱', '🦖', '🐧', '🦉', '🐝', '🐳', '🦋', '🐲', '🤖', '👻', '🎃', '🍕', '🚀'];
  const SHAPES = ['▲', '◆', '●', '■'];
  const COLORS = ['c-red', 'c-blue', 'c-yellow', 'c-green'];
  const TF_COLORS = ['c-blue', 'c-red'];

  const app = document.getElementById('app');
  const topbar = document.getElementById('topbar');
  const audioControls = document.getElementById('audio-controls');
  const topbarPin = document.getElementById('topbar-pin');
  const modalRoot = document.getElementById('modal-root');

  const socket = io({ transports: ['websocket', 'polling'] });

  // ---------- state ----------
  const S = {
    screen: 'landing', // landing | join | studio | editor | game
    role: null, // host | player
    game: null, // latest server state
    pin: null,
    playerId: null,
    hostToken: null,
    quizzes: Store.load(),
    editing: null, // quiz being edited
    selectedQ: 0,
    joinPin: '',
    joinNick: '',
    joinAvatar: AVATARS[Math.floor(Math.random() * AVATARS.length)],
    joinError: '',
    localLocked: null, // optimistic lock
    clockOffset: 0,
    lastPhaseKey: null,
    kicked: false,
    closedMessage: null,
    hostReplaced: false,
    currentBg: null,
    playerMusic: false,
  };

  // ---------- utils ----------
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmt(n) { return Number(n || 0).toLocaleString('en-US'); }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }
  function serverNow() { return Date.now() + S.clockOffset; }

  function toast(msg, kind) {
    const box = document.getElementById('toasts');
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .4s'; }, 3200);
    setTimeout(() => el.remove(), 3700);
  }

  function ssGet(key) { try { return JSON.parse(sessionStorage.getItem(key) || 'null'); } catch (e) { return null; } }
  function ssSet(key, val) { try { sessionStorage.setItem(key, JSON.stringify(val)); } catch (e) {} }
  function ssDel(key) { try { sessionStorage.removeItem(key); } catch (e) {} }

  function emitAck(event, payload) {
    return new Promise((resolve) => {
      socket.timeout(8000).emit(event, payload || {}, (err, res) => {
        if (err) return resolve({ ok: false, error: 'Connection timed out. Please try again.' });
        resolve(res || { ok: false, error: 'No response from server.' });
      });
    });
  }

  function optionColor(type, i) { return type === 'tf' ? TF_COLORS[i] : COLORS[i]; }
  function optionShape(type, i) { return type === 'tf' ? (i === 0 ? '✓' : '✗') : SHAPES[i]; }

  function joinUrl(pin) { return location.origin + '/?pin=' + pin; }

  function setBackground(bg) {
    if (BG.same(bg, S.currentBg)) return;
    S.currentBg = bg;
    BG.apply(bg);
  }

  // ---------- audio controls ----------
  const musicSelect = document.getElementById('music-select');
  const volumeSlider = document.getElementById('volume-slider');
  const muteBtn = document.getElementById('mute-btn');
  let landingPreview = false;

  function syncAudioUI() {
    const st = Audio.getState();
    musicSelect.value = st.track;
    volumeSlider.value = Math.round(st.volume * 100);
    muteBtn.textContent = st.muted || st.volume === 0 ? '🔇' : '🔊';
  }
  musicSelect.addEventListener('change', () => {
    // Read the choice first: unlock() notifies listeners, which re-sync the dropdown to the old value.
    const choice = musicSelect.value;
    Audio.unlock();
    Audio.setTrack(choice);
    // Explicit interaction with the music dropdown on the landing screen: preview the chosen track
    // (music stays off on the initial landing load so phones opening the link don't blast sound).
    if (S.screen === 'landing' && S.role !== 'player') {
      landingPreview = choice !== 'off';
      Audio.setMusicEnabled(landingPreview);
    }
  });
  volumeSlider.addEventListener('input', () => { Audio.unlock(); Audio.setVolume(Number(volumeSlider.value) / 100); if (Audio.muted && Number(volumeSlider.value) > 0) Audio.setMuted(false); });
  muteBtn.addEventListener('click', () => { Audio.unlock(); Audio.toggleMute(); });
  Audio.onChange(syncAudioUI);
  syncAudioUI();

  // Autoplay unlock on first user gesture
  function unlockOnce() {
    Audio.unlock();
    window.removeEventListener('pointerdown', unlockOnce);
    window.removeEventListener('keydown', unlockOnce);
    window.removeEventListener('touchstart', unlockOnce);
  }
  window.addEventListener('pointerdown', unlockOnce);
  window.addEventListener('keydown', unlockOnce);
  window.addEventListener('touchstart', unlockOnce);

  function updateChrome() {
    const inGame = S.screen === 'game' || S.screen === 'studio' || S.screen === 'editor';
    topbar.classList.toggle('hidden', S.screen === 'landing' && false);
    if (S.screen === 'join' && window.innerWidth < 600) topbar.classList.add('hidden');
    const showAudio = S.role === 'host' || ((S.screen === 'studio' || S.screen === 'editor' || S.screen === 'landing') && S.role !== 'player');
    audioControls.classList.toggle('hidden', !showAudio);
    const showPin = S.screen === 'game' && S.pin;
    topbarPin.classList.toggle('hidden', !showPin);
    if (showPin) topbarPin.textContent = 'PIN ' + S.pin;
    void inGame;
  }

  topbar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action="go-home"]');
    if (!b) return;
    if (S.screen === 'game') {
      if (!confirm(S.role === 'host' ? 'Leave the game screen? You can come back by refreshing, but players will see you as disconnected.' : 'Leave the game?')) return;
    }
    goHome();
  });

  function goHome() {
    S.screen = 'landing';
    S.role = null;
    S.game = null;
    stopTicker();
    stopConfetti();
    Audio.setSpeedUp(false);
    Audio.setMusicEnabled(false);
    landingPreview = false;
    Audio.setPhaseTrack('lobby');
    setBackground(BG.DEFAULT);
    history.replaceState(null, '', '/');
    render();
  }

  // ---------- socket lifecycle ----------
  socket.on('connect', () => {
    // try to restore sessions after refresh / reconnect
    if (S.role === 'host' && S.pin && S.hostToken && !S.hostReplaced) {
      emitAck('host:resume', { pin: S.pin, hostToken: S.hostToken }).then((res) => {
        if (res.ok) { applyState(res.state); }
        else { toast('Could not reconnect to your game: ' + res.error, 'error'); hostSessionLost(); }
      });
    } else if (S.role === 'player' && S.pin && S.playerId && !S.kicked) {
      emitAck('player:join', { pin: S.pin, playerId: S.playerId }).then((res) => {
        if (res.ok) { applyState(res.state); }
        else if (res.code === 'KICKED') { handleKicked(res.error); }
        else { toast('Could not rejoin the game: ' + res.error, 'error'); playerSessionLost(); }
      });
    }
  });

  socket.on('disconnect', () => {
    if (S.screen === 'game') toast('Connection lost. Reconnecting…', 'error');
  });

  socket.on('state', (state) => applyState(state));
  socket.on('player_joined', () => { if (S.role === 'host') Audio.sfx('join'); });
  socket.on('kicked', (p) => handleKicked(p && p.message));
  socket.on('room_closed', (p) => {
    if (S.role === 'player') {
      S.closedMessage = (p && p.message) || 'The host ended this game.';
      ssDel('quizclash.player');
      render();
    }
  });
  socket.on('host_replaced', (p) => {
    S.hostReplaced = true;
    S.closedMessage = (p && p.message) || 'This game was opened elsewhere.';
    render();
  });

  function handleKicked(msg) {
    S.kicked = true;
    S.closedMessage = msg || 'You were removed from this game by the host.';
    ssDel('quizclash.player');
    render();
  }
  function hostSessionLost() {
    ssDel('quizclash.host');
    S.role = null; S.game = null; S.pin = null; S.hostToken = null;
    S.screen = 'studio';
    render();
  }
  function playerSessionLost() {
    ssDel('quizclash.player');
    S.role = null; S.game = null; S.playerId = null;
    S.screen = 'join';
    render();
  }

  function applyState(state) {
    if (!state) return;
    if (typeof state.serverNow === 'number') S.clockOffset = state.serverNow - Date.now();
    const prev = S.game;
    S.game = state;
    S.role = state.role;
    Audio.setMusicEnabled(state.role === 'host');
    S.pin = state.pin;
    S.screen = 'game';
    S.closedMessage = null;
    setBackground(state.background);
    handlePhaseSounds(prev, state);
    render();
  }

  function phaseKey(st) {
    return st ? st.state + ':' + st.questionNumber + ':' + st.pin : '';
  }

  function handlePhaseSounds(prev, st) {
    const key = phaseKey(st);
    if (key === S.lastPhaseKey) return;
    const prevState = prev && prev.pin === st.pin ? prev.state : null;
    S.lastPhaseKey = key;
    S.localLocked = null;

    const isHost = st.role === 'host';
    // music selection by phase (host drives music; players can opt-in)
    if (isHost) {
      Audio.setMusicEnabled(true);
      // In Auto mode the engine follows these phase tracks; a manually locked track (or Off) is kept.
      if (st.state === 'lobby') Audio.setPhaseTrack('lobby');
      else if (['getready', 'question', 'reveal', 'leaderboard'].includes(st.state)) {
        const dbl = st.state === 'question' && st.question && st.question.pointsMode === 'double';
        Audio.setPhaseTrack(dbl ? 'suspense' : 'frenzy');
      } else if (st.state === 'podium') Audio.setPhaseTrack('chill');
      else Audio.setPhaseTrack('lobby');
    }
    Audio.setSpeedUp(false);

    if (st.state === 'reveal' && prevState === 'question') {
      if (isHost) { Audio.sfx('timeup'); setTimeout(() => Audio.sfx('reveal'), 700); }
      else if (st.result) Audio.sfx(st.result.correct ? 'correct' : 'wrong');
    }
    if (st.state === 'leaderboard') Audio.sfx('whoosh');
    if (st.state === 'podium') {
      Audio.sfx('victory');
      startConfetti(9000);
    } else {
      stopConfetti();
    }
  }

  // ---------- ticker (timers / countdown) ----------
  let tickerId = null;
  let lastCountShown = null;
  function startTicker() { if (!tickerId) tickerId = setInterval(tick, 150); }
  function stopTicker() { if (tickerId) { clearInterval(tickerId); tickerId = null; } }

  function tick() {
    const st = S.game;
    if (S.screen !== 'game' || !st) return;
    if (st.state === 'getready') {
      const remain = Math.max(0, (st.phaseEndsAt || 0) - serverNow());
      const n = Math.max(1, Math.ceil(remain / 1000));
      const el = $('#countdown-num');
      if (el && lastCountShown !== n) {
        lastCountShown = n;
        el.textContent = n;
        el.style.animation = 'none';
        void el.offsetWidth;
        el.style.animation = '';
        Audio.sfx('countdown');
      }
    } else {
      lastCountShown = null;
    }
    if (st.state === 'question' && st.question) {
      const total = st.question.timeLimit * 1000;
      const remain = Math.max(0, (st.question.endsAt || 0) - serverNow());
      const secs = Math.ceil(remain / 1000);
      const pct = Math.max(0, Math.min(100, (remain / total) * 100));
      const num = $('#timer-num');
      if (num) { num.textContent = secs; num.classList.toggle('urgent', secs <= 5); }
      const fill = $('#timer-fill');
      if (fill) fill.style.width = pct + '%';
      if (st.role === 'host') Audio.setSpeedUp(secs <= 5 && remain > 0);
    }
  }

  // ---------- confetti ----------
  const confettiCanvas = document.getElementById('confetti-canvas');
  let confettiRAF = null;
  let confettiParticles = [];
  let confettiEnd = 0;
  function startConfetti(durationMs) {
    const ctx = confettiCanvas.getContext('2d');
    const resize = () => { confettiCanvas.width = window.innerWidth; confettiCanvas.height = window.innerHeight; };
    resize();
    const colors = ['#ff3d77', '#ffd23d', '#4dd0e1', '#b388ff', '#69f0ae', '#ff8a3d', '#ffffff'];
    confettiEnd = Date.now() + (durationMs || 6000);
    if (confettiParticles.length === 0) {
      for (let i = 0; i < 180; i++) {
        confettiParticles.push({
          x: Math.random() * confettiCanvas.width,
          y: -20 - Math.random() * confettiCanvas.height,
          w: 6 + Math.random() * 8,
          h: 8 + Math.random() * 10,
          color: colors[Math.floor(Math.random() * colors.length)],
          vy: 2 + Math.random() * 3.5,
          vx: -1.5 + Math.random() * 3,
          rot: Math.random() * Math.PI,
          vr: -0.1 + Math.random() * 0.2,
        });
      }
    }
    if (confettiRAF) return;
    const loop = () => {
      ctx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
      const spawning = Date.now() < confettiEnd;
      let alive = 0;
      for (const p of confettiParticles) {
        p.y += p.vy; p.x += p.vx + Math.sin(p.y / 30); p.rot += p.vr;
        if (p.y > confettiCanvas.height + 20) {
          if (spawning) { p.y = -20; p.x = Math.random() * confettiCanvas.width; }
          else continue;
        }
        alive++;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      if (!spawning && alive === 0) { confettiRAF = null; confettiParticles = []; ctx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height); return; }
      confettiRAF = requestAnimationFrame(loop);
    };
    confettiRAF = requestAnimationFrame(loop);
    window.addEventListener('resize', resize);
  }
  function stopConfetti() {
    confettiEnd = 0;
  }

  // ---------- modal ----------
  function openModal(html) {
    modalRoot.innerHTML = '<div class="modal-backdrop" data-action="modal-backdrop"><div class="modal" role="dialog" aria-modal="true">' + html + '</div></div>';
  }
  function closeModal() { modalRoot.innerHTML = ''; }
  modalRoot.addEventListener('click', (e) => {
    if (e.target.matches('[data-action="modal-backdrop"]') || e.target.closest('[data-action="modal-close"]')) closeModal();
  });

  // ==========================================================
  // RENDER
  // ==========================================================
  function render() {
    updateChrome();
    stopTickerIfNotNeeded();
    switch (S.screen) {
      case 'landing': return renderLanding();
      case 'join': return renderJoin();
      case 'studio': return renderStudio();
      case 'editor': return renderEditor();
      case 'game': return renderGame();
      default: return renderLanding();
    }
  }
  function stopTickerIfNotNeeded() {
    const st = S.game;
    if (S.screen === 'game' && st && (st.state === 'getready' || st.state === 'question')) startTicker();
    else stopTicker();
  }

  // ---------- Landing ----------
  function renderLanding() {
    setBackground(BG.DEFAULT);
    app.innerHTML = `
      <section class="landing">
        <h1 class="logo">Quiz <span>Clash</span></h1>
        <p class="tagline">Live party quizzes on every phone. 🎉</p>
        <div class="landing-grid">
          <div class="card landing-card">
            <div class="landing-emoji">📱</div>
            <h2>Join a Game</h2>
            <p>Got a Game PIN? Jump in with a nickname and a fun avatar.</p>
            <button class="btn btn-primary btn-lg btn-block" data-action="goto-join">Join a Game</button>
          </div>
          <div class="card landing-card">
            <div class="landing-emoji">🎤</div>
            <h2>Host / Quiz Studio</h2>
            <p>Create custom quizzes, pick backgrounds and music, and host the big screen.</p>
            <button class="btn btn-success btn-lg btn-block" data-action="goto-studio">Host / Quiz Studio</button>
          </div>
        </div>
        <p class="footer-note">Tip: click anywhere to enable sound 🔊</p>
      </section>`;
  }

  // ---------- Join ----------
  function renderJoin() {
    const avatars = AVATARS.map((a) => `<button type="button" class="avatar-opt ${a === S.joinAvatar ? 'selected' : ''}" data-avatar="${a}" aria-label="Avatar ${a}">${a}</button>`).join('');
    app.innerHTML = `
      <section class="center" style="min-height:80vh">
        <form class="card" id="join-form" style="width:min(94vw,460px); display:flex; flex-direction:column; gap:14px" autocomplete="off">
          <h2 style="text-align:center; margin:0">Join a Game 🎮</h2>
          <div class="field">
            <label for="join-pin">Game PIN</label>
            <input class="input pin-input" id="join-pin" inputmode="numeric" pattern="[0-9]*" maxlength="7" placeholder="000000" value="${esc(S.joinPin)}" />
          </div>
          <div class="field">
            <label for="join-nick">Nickname</label>
            <input class="input" id="join-nick" maxlength="16" placeholder="Your party name" value="${esc(S.joinNick)}" />
          </div>
          <div class="field">
            <label>Pick your avatar</label>
            <div class="avatar-grid" id="avatar-grid">${avatars}</div>
          </div>
          <div class="error-text" id="join-error">${esc(S.joinError)}</div>
          <button class="btn btn-primary btn-lg btn-block" type="submit">Enter Game</button>
          <button class="btn btn-block" type="button" data-action="go-landing">Back</button>
        </form>
      </section>`;
    const form = $('#join-form');
    const pinInput = $('#join-pin');
    pinInput.addEventListener('input', () => { pinInput.value = pinInput.value.replace(/\D/g, '').slice(0, 6); S.joinPin = pinInput.value; });
    $('#join-nick').addEventListener('input', (e) => { S.joinNick = e.target.value; });
    $('#avatar-grid').addEventListener('click', (e) => {
      const b = e.target.closest('[data-avatar]');
      if (!b) return;
      S.joinAvatar = b.dataset.avatar;
      $$('.avatar-opt').forEach((x) => x.classList.toggle('selected', x === b));
      Audio.sfx('click');
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      Audio.unlock();
      const pin = pinInput.value.replace(/\D/g, '');
      const nickname = $('#join-nick').value.trim();
      const errEl = $('#join-error');
      if (pin.length !== 6) { errEl.textContent = 'Enter the 6-digit Game PIN.'; return; }
      if (!nickname) { errEl.textContent = 'Enter a nickname.'; return; }
      errEl.textContent = '';
      const saved = ssGet('quizclash.player');
      const playerId = saved && saved.pin === pin ? saved.playerId : undefined;
      const res = await emitAck('player:join', { pin, nickname, avatar: S.joinAvatar, playerId });
      if (!res.ok) {
        S.joinError = res.error;
        errEl.textContent = res.error;
        return;
      }
      S.joinError = '';
      S.playerId = res.playerId;
      S.pin = res.pin;
      S.kicked = false;
      ssSet('quizclash.player', { pin: res.pin, playerId: res.playerId });
      Audio.sfx('join');
      applyState(res.state);
    });
    setTimeout(() => { (S.joinPin ? $('#join-nick') : pinInput).focus(); }, 50);
  }

  // ---------- Studio ----------
  function saveQuizzes() {
    const ok = Store.save(S.quizzes);
    if (!ok) {
      if (Store.getLastSaveError && Store.getLastSaveError() === 'quota') {
        toast('Your browser storage is full, so this quiz could not be saved. Remove some question photos (or use image URLs), delete unused quizzes, or export a backup first.', 'error');
      } else {
        toast('Could not save to browser storage. Export your quizzes to keep them!', 'error');
      }
    }
    return ok;
  }

  function quizThumb(q) {
    const bg = q.background || BG.DEFAULT;
    const cls = bg.type === 'preset' ? 'bg-' + (BG.PRESETS.some((p) => p.id === bg.id) ? bg.id : 'confetti-fiesta') : 'bg-custom';
    return `<div class="quiz-thumb bg-layer ${cls}" style="position:relative; ${BG.previewStyle(bg)}">${q.starter ? '<span class="badge">Starter</span>' : ''}</div>`;
  }

  function renderStudio() {
    setBackground(BG.DEFAULT);
    const cards = S.quizzes.map((q) => `
      <div class="card quiz-card">
        ${quizThumb(q)}
        <div class="quiz-body">
          <h3>${esc(q.title)}</h3>
          <div class="muted">${q.questions.length} question${q.questions.length === 1 ? '' : 's'} · ${q.questions.filter((x) => x.type === 'tf').length} True/False</div>
          <div class="quiz-actions">
            <button class="btn btn-success btn-sm" data-action="host-quiz" data-id="${esc(q.id)}">▶ Host</button>
            <button class="btn btn-sm" data-action="edit-quiz" data-id="${esc(q.id)}">✏️ Edit</button>
            <button class="btn btn-sm" data-action="dup-quiz" data-id="${esc(q.id)}">⧉ Duplicate</button>
            <button class="btn btn-sm" data-action="export-quiz" data-id="${esc(q.id)}">⬇ Export</button>
            <button class="btn btn-sm btn-danger" data-action="delete-quiz" data-id="${esc(q.id)}">🗑 Delete</button>
          </div>
        </div>
      </div>`).join('');

    app.innerHTML = `
      <section>
        <div class="studio-header">
          <h1>🎤 Quiz Studio</h1>
          <div class="toolbar">
            <button class="btn btn-primary" data-action="new-quiz">＋ New Quiz</button>
            <button class="btn btn-light" data-action="import">⬆ Import (.json)</button>
            <button class="btn btn-light" data-action="export-all">⬇ Export All (.json)</button>
            <button class="btn btn-ghost" data-action="restore-starters">↺ Restore Starters</button>
            <input type="file" id="import-file" accept="application/json,.json" class="hidden" />
          </div>
        </div>
        <div class="banner" style="background:rgba(255,255,255,0.9)">💾 Quizzes are saved in this browser. Use <b>Export</b> to back them up before the next party or to move them to another device.</div>
        <div class="quiz-grid">
          ${cards}
          <div class="quiz-card-new" data-action="new-quiz" role="button" tabindex="0">＋ Create a new quiz</div>
        </div>
      </section>`;

    const fileInput = $('#import-file');
    fileInput.addEventListener('change', () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const imported = Store.parseImport(String(reader.result));
          for (const q of imported) {
            if (S.quizzes.some((x) => x.id === q.id)) q.id = Store.uid();
            q.starter = false;
            S.quizzes.push(q);
          }
          saveQuizzes();
          toast('Imported ' + imported.length + ' quiz' + (imported.length === 1 ? '' : 'zes') + '!', 'success');
          render();
        } catch (err) {
          toast(err.message || 'Import failed.', 'error');
        }
      };
      reader.onerror = () => toast('Could not read that file.', 'error');
      reader.readAsText(file);
    });
  }

  function downloadJson(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function safeName(s) { return String(s || 'quiz').replace(/[^a-z0-9-_ ]/gi, '').trim().replace(/\s+/g, '-').toLowerCase() || 'quiz'; }

  async function hostQuiz(id) {
    const quiz = S.quizzes.find((q) => q.id === id);
    if (!quiz) return;
    const errors = Store.validateForPlay(quiz);
    if (errors.length) {
      toast(errors[0] + ' Edit the quiz to fix it.', 'error');
      return;
    }
    Audio.unlock();
    const res = await emitAck('host:create', { quiz });
    if (!res.ok) { toast(res.error, 'error'); return; }
    S.hostToken = res.hostToken;
    S.pin = res.pin;
    S.hostReplaced = false;
    ssSet('quizclash.host', { pin: res.pin, hostToken: res.hostToken });
    ssDel('quizclash.player');
    applyState(res.state);
  }

  // ---------- Editor ----------
  function openEditor(quiz) {
    S.editing = Store.clone(quiz);
    S.selectedQ = 0;
    S.screen = 'editor';
    render();
  }

  function bgPickerHtml(current) {
    const cur = current || BG.DEFAULT;
    const opts = BG.PRESETS.map((p) => `
      <button type="button" class="bg-option ${cur.type === 'preset' && cur.id === p.id ? 'selected' : ''}" data-bg-preset="${p.id}">
        <div class="swatch bg-layer bg-${p.id}" style="position:relative"></div>
        <div class="name">${p.emoji} ${esc(p.name)}</div>
      </button>`).join('');
    const customSelected = cur.type !== 'preset';
    const c1 = cur.type === 'gradient' ? cur.color1 : '#7c3aed';
    const c2 = cur.type === 'gradient' ? cur.color2 : '#db2777';
    const url = cur.type === 'image' && /^https?:/i.test(cur.src) ? cur.src : '';
    return `
      <div class="bg-picker">${opts}
        <div class="bg-option ${customSelected ? 'selected' : ''}" style="cursor:default">
          <div class="swatch bg-layer ${customSelected ? 'bg-custom' : ''}" style="position:relative; ${customSelected ? BG.previewStyle(cur) : 'background:#eee'}">${customSelected ? '' : '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#888;font-weight:700">Custom</div>'}</div>
          <div class="name">🎨 ${cur.type === 'gradient' ? 'Custom Gradient' : cur.type === 'image' ? 'Custom Image' : 'Custom'}</div>
        </div>
      </div>
      <div class="custom-bg-row">
        <div class="custom-bg-box">
          <h4>🌈 Custom gradient</h4>
          <div class="color-row">
            <input type="color" id="grad-c1" value="${esc(c1)}" aria-label="Gradient color 1" />
            <input type="color" id="grad-c2" value="${esc(c2)}" aria-label="Gradient color 2" />
            <button type="button" class="btn btn-sm btn-primary" data-action="apply-gradient">Apply</button>
          </div>
        </div>
        <div class="custom-bg-box">
          <h4>🔗 Image URL</h4>
          <div class="color-row">
            <input type="url" class="input" id="bg-url" placeholder="https://example.com/party.jpg" value="${esc(url)}" />
            <button type="button" class="btn btn-sm btn-primary" data-action="apply-url">Apply</button>
          </div>
        </div>
        <div class="custom-bg-box">
          <h4>📁 Upload image</h4>
          <input type="file" id="bg-file" accept="image/*" />
          <small class="muted">Images are resized & compressed on your device.</small>
        </div>
      </div>`;
  }

  function bindBgPicker(container, getCurrent, setCurrent) {
    container.addEventListener('click', (e) => {
      const preset = e.target.closest('[data-bg-preset]');
      if (preset) { setCurrent({ type: 'preset', id: preset.dataset.bgPreset }); return; }
      const grad = e.target.closest('[data-action="apply-gradient"]');
      if (grad) {
        setCurrent({ type: 'gradient', color1: $('#grad-c1', container).value, color2: $('#grad-c2', container).value, angle: 135 });
        return;
      }
      const urlBtn = e.target.closest('[data-action="apply-url"]');
      if (urlBtn) {
        const url = $('#bg-url', container).value.trim();
        if (!/^https?:\/\//i.test(url)) { toast('Enter a full image URL starting with http:// or https://', 'error'); return; }
        setCurrent({ type: 'image', src: url });
      }
    });
    const file = $('#bg-file', container);
    if (file) {
      file.addEventListener('change', async () => {
        const f = file.files && file.files[0];
        if (!f) return;
        try {
          const data = await BG.compressImageFile(f);
          setCurrent({ type: 'image', src: data });
          toast('Background image added!', 'success');
        } catch (err) {
          toast(err.message || 'Could not use that image.', 'error');
        }
      });
    }
    void getCurrent;
  }

  function questionPhotoHtml(q) {
    const img = Store.normalizeImage(q.image);
    const url = /^https?:/i.test(img) ? img : '';
    return `
      <div class="q-photo-editor">
        <div class="q-photo-head"><label>🖼️ Question Photo <span class="muted">(optional)</span></label></div>
        <div class="q-photo-body">
          <div class="q-photo-preview ${img ? '' : 'empty'}" id="q-photo-preview">
            ${img ? `<img src="${esc(img)}" alt="Question photo preview" />` : '<span class="muted">No photo</span>'}
          </div>
          <div class="q-photo-controls">
            <div class="field">
              <label for="q-photo-file">📁 Upload Photo</label>
              <input type="file" id="q-photo-file" accept="image/*" />
            </div>
            <div class="field">
              <label for="q-photo-url">🔗 Or paste an Image URL</label>
              <div class="q-photo-url-row">
                <input class="input" type="url" id="q-photo-url" placeholder="https://…" value="${esc(url)}" />
                <button class="btn btn-sm" type="button" data-action="q-photo-url">Use URL</button>
              </div>
            </div>
            ${img ? `<div><button class="btn btn-sm" type="button" data-action="q-photo-remove">🗑 Remove Photo</button>
              <small class="muted q-photo-size">${img.startsWith('data:') ? 'Uploaded · ~' + Math.round(img.length * 0.75 / 1024) + ' KB' : 'Linked image URL'}</small></div>` : ''}
            <small class="muted">Photos are resized automatically so they load fast on every phone.</small>
          </div>
        </div>
      </div>`;
  }

  function renderEditor() {
    const quiz = S.editing;
    if (!quiz) { S.screen = 'studio'; return render(); }
    setBackground(quiz.background);
    if (S.selectedQ >= quiz.questions.length) S.selectedQ = Math.max(0, quiz.questions.length - 1);
    const q = quiz.questions[S.selectedQ];

    const list = quiz.questions.map((item, i) => `
      <div class="q-item ${i === S.selectedQ ? 'active' : ''}" data-select-q="${i}">
        <span class="q-num">${i + 1}</span>
        <span class="q-title">${esc(item.text) || '<i>Untitled question</i>'}</span>
        ${Store.normalizeImage(item.image) ? '<span class="q-photo-badge" title="Has a question photo" aria-label="Has a question photo">🖼️</span>' : ''}
        <span class="q-type">${item.type === 'tf' ? 'T/F' : 'MC'}</span>
        <span class="q-item-actions">
          <button class="mini-btn" data-move-up="${i}" ${i === 0 ? 'disabled' : ''} title="Move up">▲</button>
          <button class="mini-btn" data-move-down="${i}" ${i === quiz.questions.length - 1 ? 'disabled' : ''} title="Move down">▼</button>
          <button class="mini-btn" data-del-q="${i}" title="Delete question">🗑</button>
        </span>
      </div>`).join('');

    let answersHtml = '';
    if (q) {
      if (q.type === 'tf') {
        answersHtml = `<div class="answer-grid tf-grid">
          ${['True', 'False'].map((label, i) => `
            <div class="answer-edit tf-choice ${optionColor('tf', i)} ${q.correctIndex === i ? 'is-correct' : ''}" data-set-correct="${i}" role="button" tabindex="0">
              <span>${i === 0 ? '✓' : '✗'}</span> ${label} ${q.correctIndex === i ? '✅' : ''}
            </div>`).join('')}
        </div><small class="muted">Click the correct answer.</small>`;
      } else {
        answersHtml = `<div class="answer-grid">
          ${q.options.map((opt, i) => `
            <div class="answer-edit ${COLORS[i]}">
              <span class="shape">${SHAPES[i]}</span>
              <input type="text" maxlength="80" placeholder="Answer ${i + 1}${i >= 2 ? ' (optional)' : ''}" value="${esc(opt)}" data-opt="${i}" />
              <label class="correct-toggle ${q.correctIndex === i ? 'is-correct' : ''}"><input type="radio" name="correct" data-set-correct="${i}" ${q.correctIndex === i ? 'checked' : ''} /> ${q.correctIndex === i ? 'Correct' : 'Correct?'}</label>
              ${i >= 2 ? `<button class="mini-btn" data-remove-opt="${i}" title="Remove this answer">✕</button>` : ''}
            </div>`).join('')}
        </div>
        <div class="row-between">
          <small class="muted">2 to 4 answers. Select the correct one.</small>
          ${q.options.length < 4 ? '<button class="btn btn-sm" data-action="add-opt">＋ Add answer</button>' : ''}
        </div>`;
      }
    }

    const timeOpts = Store.TIME_LIMITS.map((t) => `<option value="${t}" ${q && q.timeLimit === t ? 'selected' : ''}>${t} seconds</option>`).join('');

    app.innerHTML = `
      <section>
        <div class="studio-header">
          <div class="toolbar" style="align-items:center">
            <button class="btn btn-light" data-action="editor-back">← Studio</button>
            <input class="input" id="quiz-title" maxlength="60" value="${esc(quiz.title)}" style="font-size:1.3rem; font-weight:800; width:min(60vw,380px)" aria-label="Quiz title" />
          </div>
          <div class="toolbar">
            <button class="btn btn-light" data-action="editor-background">🎨 Background</button>
            <button class="btn btn-light" data-action="editor-export">⬇ Export</button>
            <button class="btn btn-success" data-action="editor-save">💾 Save</button>
            <button class="btn btn-primary" data-action="editor-save-host">▶ Save & Host</button>
          </div>
        </div>
        <div class="editor-layout">
          <div class="card" style="display:flex; flex-direction:column; gap:10px">
            <h3 style="margin:0">Questions (${quiz.questions.length})</h3>
            <div class="q-list">${list || '<div class="muted">No questions yet.</div>'}</div>
            <div class="toolbar">
              <button class="btn btn-sm btn-primary" data-action="add-mc">＋ Multiple Choice</button>
              <button class="btn btn-sm btn-primary" data-action="add-tf">＋ True / False</button>
            </div>
          </div>
          <div class="card editor-panel">
            ${q ? `
            <div class="row-between">
              <h3 style="margin:0">Question ${S.selectedQ + 1} · ${q.type === 'tf' ? 'True / False' : 'Multiple Choice'}</h3>
              <div class="toolbar">
                <button class="btn btn-sm ${q.type === 'mc' ? 'btn-primary' : ''}" data-action="set-type-mc">Multiple Choice</button>
                <button class="btn btn-sm ${q.type === 'tf' ? 'btn-primary' : ''}" data-action="set-type-tf">True / False</button>
              </div>
            </div>
            <textarea class="input q-text" id="q-text" maxlength="200" placeholder="Type your question here…">${esc(q.text)}</textarea>
            ${questionPhotoHtml(q)}
            ${answersHtml}
            <div class="settings-row">
              <div class="field">
                <label for="q-time">⏱ Time limit</label>
                <select class="input" id="q-time">${timeOpts}</select>
              </div>
              <div class="field">
                <label for="q-points">⭐ Points</label>
                <select class="input" id="q-points">
                  <option value="standard" ${q.pointsMode === 'standard' ? 'selected' : ''}>Standard (1000)</option>
                  <option value="double" ${q.pointsMode === 'double' ? 'selected' : ''}>Double Points (2000)</option>
                </select>
              </div>
            </div>` : '<div class="center muted" style="padding:40px">Add a question to get started.</div>'}
          </div>
        </div>
      </section>`;

    $('#quiz-title').addEventListener('input', (e) => { quiz.title = e.target.value; });
    if (q) {
      $('#q-text').addEventListener('input', (e) => {
        q.text = e.target.value;
        const item = $(`.q-item[data-select-q="${S.selectedQ}"] .q-title`);
        if (item) item.textContent = q.text || 'Untitled question';
      });
      $$('[data-opt]').forEach((inp) => inp.addEventListener('input', () => { q.options[Number(inp.dataset.opt)] = inp.value; }));
      $('#q-time').addEventListener('change', (e) => { q.timeLimit = Number(e.target.value); });
      $('#q-points').addEventListener('change', (e) => { q.pointsMode = e.target.value === 'double' ? 'double' : 'standard'; });
      const photoFile = $('#q-photo-file');
      if (photoFile) photoFile.addEventListener('change', async () => {
        const file = photoFile.files && photoFile.files[0];
        if (!file) return;
        const target = q;
        try {
          toast('Preparing photo…');
          let data = await BG.compressImageFile(file, 960, 0.76, 240000);
          if (data.length > 240000) data = await BG.compressImageFile(file, 720, 0.7, 240000);
          target.image = data;
          toast('Question photo added! (~' + Math.round(data.length * 0.75 / 1024) + ' KB)', 'success');
        } catch (err) {
          toast(err.message || 'Could not use that image.', 'error');
        }
        if (S.screen === 'editor') render();
      });
      const photoUrl = $('#q-photo-url');
      if (photoUrl) photoUrl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); applyQuestionPhotoUrl(); }
      });
      const preview = $('#q-photo-preview img');
      if (preview) preview.addEventListener('error', () => {
        preview.parentNode.classList.add('broken');
        preview.replaceWith(Object.assign(document.createElement('span'), { className: 'muted', textContent: 'Could not load this image' }));
      });
    }
  }

  function applyQuestionPhotoUrl() {
    const input = $('#q-photo-url');
    const q = S.editing && S.editing.questions[S.selectedQ];
    if (!input || !q) return;
    const url = input.value.trim();
    if (!url) { toast('Paste an image URL first.', 'error'); return; }
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(url) || url.length > 2048) { toast('Enter a full image URL starting with http:// or https://', 'error'); return; }
    q.image = url;
    toast('Question photo added!', 'success');
    render();
  }

  function saveEditing() {
    const quiz = S.editing;
    quiz.title = (quiz.title || '').trim() || 'Untitled Quiz';
    quiz.questions.forEach((q) => {
      if (q.type !== 'mc') return;
      const keep = [];
      let newCorrect = 0;
      q.options.forEach((o, i) => {
        if (o && o.trim()) {
          if (i === q.correctIndex) newCorrect = keep.length;
          keep.push(o);
        }
      });
      if (keep.length >= 2 && keep.length < q.options.length) {
        q.options = keep;
        q.correctIndex = newCorrect;
      }
    });
    // drop unused trailing empty optional options? keep as-is; validation handles empties
    quiz.updatedAt = Date.now();
    const idx = S.quizzes.findIndex((x) => x.id === quiz.id);
    if (idx >= 0) S.quizzes[idx] = Store.clone(quiz);
    else S.quizzes.push(Store.clone(quiz));
    saveQuizzes();
  }

  function openBackgroundModal(current, onApply) {
    openModal(`
      <h2>🎨 Choose a background</h2>
      <div id="bg-modal-picker">${bgPickerHtml(current)}</div>
      <div class="modal-actions"><button class="btn" data-action="modal-close">Done</button></div>`);
    const container = $('#bg-modal-picker');
    bindBgPicker(container, () => current, (bg) => {
      current = bg;
      onApply(bg);
      container.innerHTML = bgPickerHtml(bg);
    });
  }

  // ==========================================================
  // GAME screens
  // ==========================================================
  function renderGame() {
    if (S.closedMessage) return renderClosed();
    const st = S.game;
    if (!st) { S.screen = 'landing'; return render(); }
    if (st.role === 'host') return renderHost(st);
    return renderPlayer(st);
  }

  function renderClosed() {
    stopTicker();
    app.innerHTML = `
      <section class="center" style="min-height:70vh">
        <div class="card wait-card">
          <div class="big-avatar">👋</div>
          <h2>${esc(S.closedMessage)}</h2>
          <button class="btn btn-primary btn-lg" data-action="closed-home">Back to Home</button>
        </div>
      </section>`;
  }

  function hostBanner(st) {
    return '';
  }

  function renderHost(st) {
    switch (st.state) {
      case 'lobby': return renderHostLobby(st);
      case 'getready': return renderGetReady(st, true);
      case 'question': return renderHostQuestion(st);
      case 'reveal': return renderHostReveal(st);
      case 'leaderboard': return renderLeaderboard(st, true);
      case 'podium': return renderHostPodium(st);
      default: return renderHostLobby(st);
    }
  }

  function renderHostLobby(st) {
    const url = joinUrl(st.pin);
    const display = url.replace(/^https?:\/\//, '');
    const roster = st.players.length
      ? st.players.map((p) => `<span class="player-pill ${p.connected ? '' : 'offline'}" title="${p.connected ? '' : 'Disconnected'}"><span>${esc(p.avatar)}</span>${esc(p.nickname)}${p.connected ? '' : ' 💤'}<button class="kick" data-kick="${esc(p.id)}" title="Remove player" aria-label="Remove ${esc(p.nickname)}">✕</button></span>`).join('')
      : '<div class="empty-roster">Waiting for players to join… Scan the QR code or enter the PIN! 🎈</div>';
    app.innerHTML = `
      <section class="lobby">
        <div class="glass lobby-hero">
          <div>
            <div class="join-instructions">Join at <span class="join-url">${esc(display)}</span></div>
            <div class="join-instructions" style="margin-top:10px">Game PIN:</div>
            <div class="pin-big">${esc(st.pin)}</div>
            <div class="muted">${esc(st.quizTitle)} · ${st.totalQuestions} question${st.totalQuestions === 1 ? '' : 's'}</div>
          </div>
          <div class="qr-box"><img src="/api/qr?text=${encodeURIComponent(url)}" alt="QR code to join the game" /></div>
        </div>
        <div class="glass">
          <div class="row-between" style="margin-bottom:12px">
            <h2 style="margin:0">Players <span class="muted">(${st.players.length})</span></h2>
            <div class="lobby-controls">
              <label class="toggle"><input type="checkbox" id="toggle-show-q" ${st.settings.showQuestionOnPlayers ? 'checked' : ''} /> Show question text on player phones</label>
              <button class="btn btn-light" data-action="lobby-background">🎨 Background</button>
              <button class="btn btn-ghost" data-action="copy-link">🔗 Copy join link</button>
            </div>
          </div>
          <div class="roster">${roster}</div>
          <div class="row-between" style="margin-top:18px">
            <button class="btn btn-ghost" data-action="host-close">✕ Cancel</button>
            <button class="btn btn-success btn-lg" data-action="host-start" ${st.players.length ? '' : 'disabled'}>▶ Start Game</button>
          </div>
        </div>
      </section>`;
    $('#toggle-show-q').addEventListener('change', (e) => {
      emitAck('host:settings', { showQuestionOnPlayers: e.target.checked }).then((r) => { if (!r.ok) toast(r.error, 'error'); });
    });
  }

  function renderGetReady(st, isHost) {
    const q = st.question || {};
    app.innerHTML = `
      <section class="getready">
        <div class="glass" style="padding:10px 22px; font-weight:800; font-size:1.2rem">Question ${st.questionNumber} of ${st.totalQuestions}${q.pointsMode === 'double' ? ' · ⭐ Double Points' : ''}</div>
        <h2 style="font-size:clamp(1.6rem,4vw,2.6rem); margin:10px 0 0; text-shadow:0 3px 8px rgba(0,0,0,.4)">Get Ready!</h2>
        <div class="count-num" id="countdown-num">3</div>
        ${!isHost && st.you ? `<div class="glass">${esc(st.you.avatar)} ${esc(st.you.nickname)} · Score ${fmt(st.you.score)}</div>` : ''}
      </section>`;
    lastCountShown = null;
    tick();
  }

  function tilesHtml(q, opts) {
    opts = opts || {};
    return q.options.map((text, i) => {
      const cls = ['tile', optionColor(q.type, i)];
      if (opts.reveal) {
        if (i === opts.correctIndex) cls.push('correct'); else cls.push('dim');
      }
      return `<div class="${cls.join(' ')}"><span class="shape">${optionShape(q.type, i)}</span><span class="label">${esc(text)}</span>${opts.reveal && i === opts.correctIndex ? '<span class="tick">✔</span>' : ''}</div>`;
    }).join('');
  }

  function safeQuestionImage(q) {
    return q && typeof q.image === 'string' ? Store.normalizeImage(q.image) : '';
  }

  function questionImageHtml(q, cls) {
    const src = safeQuestionImage(q);
    if (!src) return '';
    return `<div class="q-image ${cls}"><img src="${esc(src)}" alt="Question photo" decoding="async" /></div>`;
  }

  function bindQuestionImageErrors() {
    $$('.q-image img').forEach((img) => img.addEventListener('error', () => { img.parentNode.style.display = 'none'; }));
  }

  function renderHostQuestion(st) {
    const q = st.question;
    const hasImg = !!safeQuestionImage(q);
    app.innerHTML = `
      <section class="q-host ${hasImg ? 'has-image' : ''}">
        <div class="q-meta">
          <span class="chip">Question ${st.questionNumber} / ${st.totalQuestions}</span>
          <span class="chip">${q.type === 'tf' ? 'True / False' : 'Multiple Choice'}</span>
          ${q.pointsMode === 'double' ? '<span class="chip double">⭐ Double Points</span>' : '<span class="chip">Standard points</span>'}
        </div>
        <div class="q-title-box">${esc(q.text)}</div>
        ${questionImageHtml(q, 'q-image-host')}
        <div class="timer-row">
          <div class="timer-circle" id="timer-num">${q.timeLimit}</div>
          <div class="timer-bar"><div class="timer-fill" id="timer-fill"></div></div>
          <div class="answer-count"><div class="n">${st.answeredCount || 0}</div><div class="muted">of ${st.connectedCount != null ? st.connectedCount : st.playerCount} answered</div></div>
          <button class="btn btn-warning" data-action="host-skip">Skip ⏭</button>
        </div>
        <div class="tiles ${q.type === 'tf' ? 'tf' : ''}">${tilesHtml(q)}</div>
      </section>`;
    bindQuestionImageErrors();
    tick();
  }

  function renderHostReveal(st) {
    const q = st.question;
    const hasImg = !!safeQuestionImage(q);
    const r = st.results || { distribution: q.options.map(() => 0), correctIndex: q.correctIndex, noAnswer: 0 };
    const max = Math.max(1, ...r.distribution);
    const bars = q.options.map((text, i) => `
      <div class="bar-col ${i === r.correctIndex ? '' : 'dim'}">
        <div class="bar-count">${r.distribution[i] || 0}</div>
        <div class="bar ${optionColor(q.type, i)}" data-bar-h="${Math.round(((r.distribution[i] || 0) / max) * 100)}" title="${esc(text)}"></div>
        <div class="bar-shape">${optionShape(q.type, i)}${i === r.correctIndex ? ' ✔' : ''}</div>
      </div>`).join('');
    app.innerHTML = `
      <section class="q-host ${hasImg ? 'has-image reveal-image' : ''}">
        <div class="q-meta">
          <span class="chip">Question ${st.questionNumber} / ${st.totalQuestions}</span>
          <span class="chip">Correct answer: <b>${esc(q.options[r.correctIndex])}</b></span>
        </div>
        <div class="q-title-box">${esc(q.text)}</div>
        <div class="reveal-media">
          ${questionImageHtml(q, 'q-image-reveal')}
          <div class="glass reveal-chart">
          <div class="chart">${bars}</div>
          <div class="center muted">${r.totalAnswers} answer${r.totalAnswers === 1 ? '' : 's'}${r.noAnswer ? ' · ' + r.noAnswer + ' no answer' : ''}</div>
          </div>
        </div>
        <div class="tiles ${q.type === 'tf' ? 'tf' : ''}">${tilesHtml(q, { reveal: true, correctIndex: r.correctIndex })}</div>
        <div class="lb-actions"><button class="btn btn-primary btn-lg" data-action="host-next">Leaderboard ➜</button></div>
      </section>`;
    bindQuestionImageErrors();
    // Animate bars upward on the next frame (timeout fallback for background tabs where rAF is paused)
    const growBars = () => $$('.bar').forEach((b) => { b.style.height = Math.max(4, Math.round(Number(b.dataset.barH) * 1.5)) + 'px'; });
    requestAnimationFrame(() => setTimeout(growBars, 60));
    setTimeout(growBars, 250);
  }

  function changeHtml(row) {
    if (row.change === 'new') return '<span class="change new">NEW</span>';
    if (row.change === 'up') return `<span class="change up">▲ +${row.delta}</span>`;
    if (row.change === 'down') return `<span class="change down">▼ -${Math.abs(row.delta)}</span>`;
    return '<span class="change same">—</span>';
  }

  function leaderboardRows(rows, meId, limit) {
    const list = limit ? rows.slice(0, limit) : rows;
    return list.map((r, i) => `
      <div class="lb-row ${r.rank === 1 ? 'rank-1' : ''} ${meId && r.playerId === meId ? 'me' : ''}" style="animation-delay:${i * 0.08}s">
        <span class="lb-rank">${r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : '#' + r.rank}</span>
        <span class="lb-avatar">${esc(r.avatar)}</span>
        <span class="lb-name">${esc(r.nickname)}${r.connected === false ? ' 💤' : ''}</span>
        <span class="lb-gained ${r.gained ? '' : 'zero'}">+${fmt(r.gained)}</span>
        <span class="lb-score">${fmt(r.score)}</span>
        ${changeHtml(r)}
      </div>`).join('');
  }

  function renderLeaderboard(st, isHost) {
    const rows = st.leaderboard || [];
    const meId = !isHost && st.you ? st.you.id : null;
    let body = leaderboardRows(rows, meId, isHost ? 8 : 5);
    if (!isHost && st.youLeaderboard && !rows.slice(0, 5).some((r) => r.playerId === meId)) {
      body += '<div class="center" style="font-weight:800">···</div>' + leaderboardRows([st.youLeaderboard], meId);
    }
    app.innerHTML = `
      <section class="lb">
        <h1 class="lb-title">🏆 Leaderboard <span style="font-size:.5em; opacity:.85">· Q${st.questionNumber}</span></h1>
        ${body || '<div class="center">No players</div>'}
        <div class="lb-actions">
          ${isHost
            ? `<button class="btn btn-primary btn-lg" data-action="host-next">${st.isLastQuestion ? '🎉 Final Podium' : 'Next Question ➜'}</button>
               <button class="btn btn-ghost" data-action="host-end">End Game</button>`
            : `<div class="glass">${st.isLastQuestion ? 'Final results coming up…' : 'Next question coming up…'}</div>`}
        </div>
      </section>`;
  }

  function podiumHtml(podium) {
    const p1 = podium[0], p2 = podium[1], p3 = podium[2];
    const col = (p, cls) => p ? `
      <div class="podium-col ${cls}">
        <div class="podium-head center">
          ${cls === 'p1' ? '<div class="crown">👑</div>' : ''}
          <div class="podium-avatar">${esc(p.avatar)}</div>
          <div class="podium-name">${esc(p.nickname)}</div>
          <div class="podium-score">${fmt(p.score)} pts</div>
        </div>
        <div class="podium-block">${cls === 'p1' ? '1' : cls === 'p2' ? '2' : '3'}</div>
      </div>` : '';
    return `<div class="podium">${col(p2, 'p2')}${col(p1, 'p1')}${col(p3, 'p3')}</div>`;
  }

  function scoreboardHtml(rows, meId) {
    return `<div class="scoreboard-wrap"><table class="scoreboard">
      <thead><tr><th>Rank</th><th>Player</th><th>Score</th><th>Correct</th><th>Accuracy</th><th>Best streak</th></tr></thead>
      <tbody>${rows.map((r) => `<tr class="${meId && r.playerId === meId ? 'me' : ''}">
        <td>#${r.rank}</td><td>${esc(r.avatar)} ${esc(r.nickname)}</td><td>${fmt(r.score)}</td><td>${r.correctCount}/${r.totalQuestions || ''}</td><td>${r.accuracy}%</td><td>🔥 ${r.bestStreak}</td>
      </tr>`).join('')}</tbody></table></div>`;
  }

  function renderHostPodium(st) {
    const f = st.final || { podium: [], scoreboard: [], totalQuestions: st.totalQuestions };
    const rows = f.scoreboard.map((r) => ({ ...r, totalQuestions: f.totalQuestions }));
    app.innerHTML = `
      <section class="podium-wrap">
        <h1>🎉 Final Results 🎉</h1>
        ${podiumHtml(f.podium)}
        ${scoreboardHtml(rows)}
        <div class="lb-actions">
          <button class="btn btn-success btn-lg" data-action="host-play-again">🔁 Play Again (Same Lobby)</button>
          <button class="btn btn-light btn-lg" data-action="host-back-studio">🎤 Back to Studio</button>
          <button class="btn btn-ghost" data-action="confetti-again">🎊 Confetti!</button>
        </div>
      </section>`;
  }

  // ---------- Player ----------
  function playerBanner(st) {
    return st.hostConnected === false ? '<div class="banner">⚠️ The host disconnected. Hang tight, they may reconnect…</div>' : '';
  }

  function renderPlayer(st) {
    let html = '';
    switch (st.state) {
      case 'lobby': html = renderPlayerLobby(st); break;
      case 'getready': return renderGetReadyWrap(st);
      case 'question': html = renderPlayerQuestion(st); break;
      case 'reveal': html = renderPlayerResult(st, false); break;
      case 'leaderboard': return renderPlayerLeaderboard(st);
      case 'podium': html = renderPlayerPodium(st); break;
      default: html = renderPlayerLobby(st);
    }
    app.innerHTML = playerBanner(st) + html;
    if (st.state === 'question') { bindQuestionImageErrors(); tick(); }
  }

  function renderGetReadyWrap(st) {
    renderGetReady(st, false);
    if (st.hostConnected === false) app.innerHTML = playerBanner(st) + app.innerHTML;
  }

  function renderPlayerLeaderboard(st) {
    renderLeaderboard(st, false);
    if (st.hostConnected === false) app.innerHTML = playerBanner(st) + app.innerHTML;
  }

  function renderPlayerLobby(st) {
    const you = st.you || {};
    return `
      <section class="center">
        <div class="glass wait-card">
          <div class="big-avatar">${esc(you.avatar)}</div>
          <h2 style="margin:0">You're in, ${esc(you.nickname)}!</h2>
          <p class="muted" style="margin:0">${esc(st.quizTitle)} · ${st.playerCount} player${st.playerCount === 1 ? '' : 's'} in the lobby</p>
          <div class="spinner" aria-label="Waiting"></div>
          <p>Waiting for the host to start the game…</p>
        </div>
      </section>`;
  }

  function renderPlayerQuestion(st) {
    const q = st.question;
    const locked = st.lockedChoice != null ? st.lockedChoice : S.localLocked;
    if (locked != null) {
      return `
        <section class="locked-screen">
          <div class="locked-icon">🔒</div>
          <h2 style="margin:0; font-size:2.2rem">Answer locked in!</h2>
          <div class="tile ${optionColor(q.type, locked)}" style="min-width:220px; justify-content:center"><span class="shape">${optionShape(q.type, locked)}</span>${q.optionTexts ? '<span>' + esc(q.optionTexts[locked]) + '</span>' : (q.type === 'tf' ? '<span>' + (locked === 0 ? 'True' : 'False') + '</span>' : '')}</div>
          <div class="spinner"></div>
          <p>Waiting for the other players… (${st.answeredCount || 0} answered)</p>
        </section>`;
    }
    const count = q.optionCount || (q.options ? q.options.length : 4);
    const hasImg = !!safeQuestionImage(q);
    const buttons = [];
    for (let i = 0; i < count; i++) {
      const text = q.type === 'tf' ? (q.options ? q.options[i] : (i === 0 ? 'True' : 'False')) : (q.optionTexts ? q.optionTexts[i] : '');
      buttons.push(`<button class="player-tile ${optionColor(q.type, i)}" data-answer="${i}" aria-label="${esc(text || 'Answer ' + (i + 1))}">
        <span class="shape">${optionShape(q.type, i)}</span>${text ? `<span class="opt-text">${esc(text)}</span>` : ''}
      </button>`);
    }
    return `
      <section class="player-q ${hasImg ? 'has-image' : ''}">
        <div class="row-between" style="font-weight:800">
          <span>Question ${st.questionNumber} / ${st.totalQuestions}</span>
          ${q.pointsMode === 'double' ? '<span class="streak-badge">⭐ Double Points</span>' : ''}
          <span>${esc(st.you ? st.you.avatar : '')} ${fmt(st.you ? st.you.score : 0)}</span>
        </div>
        <div class="player-timer"><div class="timer-fill" id="timer-fill"></div></div>
        ${q.text ? `<div class="player-q-text">${esc(q.text)}</div>` : '<div class="center muted">👀 Look at the host screen!</div>'}
        ${questionImageHtml(q, 'q-image-player')}
        <div class="player-tiles ${q.type === 'tf' ? 'tf' : ''} ${count === 2 ? 'two' : ''}">${buttons.join('')}</div>
      </section>`;
  }

  function renderPlayerResult(st, compact) {
    const r = st.result || {};
    const correct = !!r.correct;
    const title = !r.answered ? "Time's up!" : correct ? 'Correct!' : 'Wrong!';
    const emoji = !r.answered ? '⌛' : correct ? '🎉' : '😅';
    return `
      <section class="result-screen ${correct ? 'correct' : 'wrong'}">
        <div class="result-emoji">${emoji}</div>
        <h2 class="result-title">${title}</h2>
        <div class="result-points">+${fmt(r.points)} points</div>
        ${r.streakBonus ? `<div class="streak-badge">🔥 ${r.streak} in a row! +${r.streakBonus} streak bonus</div>` : (correct && r.streak >= 2 ? `<div class="streak-badge">🔥 ${r.streak} in a row!</div>` : '')}
        ${!correct ? `<div>Correct answer: <b>${esc(r.correctText)}</b></div>` : ''}
        <div class="result-stats">
          <div class="stat-pill">Score: ${fmt(st.you ? st.you.score : 0)}</div>
          <div class="stat-pill">Rank: #${r.rank || '–'} of ${r.totalPlayers || st.playerCount}</div>
        </div>
        ${compact ? '' : '<p class="muted">Leaderboard coming up…</p>'}
      </section>`;
  }

  function renderPlayerPodium(st) {
    const f = st.final || { podium: [], top: [] };
    const you = f.you;
    const rows = (f.top || []).map((r) => ({ ...r, totalQuestions: f.totalQuestions }));
    return `
      <section class="podium-wrap">
        <h1>🎉 Game Over! 🎉</h1>
        ${you ? `<div class="glass center" style="font-size:1.3rem; font-weight:800">${esc(you.avatar)} You finished <span style="font-size:1.6rem">#${you.rank}</span> with ${fmt(you.score)} points · ${you.accuracy}% accuracy</div>` : ''}
        ${podiumHtml(f.podium)}
        ${scoreboardHtml(rows, st.you ? st.you.id : null)}
        <p class="muted">Waiting for the host… they might start another round!</p>
      </section>`;
  }

  // ==========================================================
  // Global click handling
  // ==========================================================
  app.addEventListener('click', async (e) => {
    const kick = e.target.closest('[data-kick]');
    if (kick) {
      const r = await emitAck('host:kick', { playerId: kick.dataset.kick });
      if (!r.ok) toast(r.error, 'error');
      return;
    }
    const sel = e.target.closest('[data-select-q]');
    if (sel && S.screen === 'editor') {
      if (e.target.closest('[data-move-up],[data-move-down],[data-del-q]')) {
        // handled below
      } else {
        S.selectedQ = Number(sel.dataset.selectQ);
        return render();
      }
    }
    const up = e.target.closest('[data-move-up]');
    if (up) {
      const i = Number(up.dataset.moveUp);
      const qs = S.editing.questions;
      if (i > 0) { [qs[i - 1], qs[i]] = [qs[i], qs[i - 1]]; if (S.selectedQ === i) S.selectedQ = i - 1; else if (S.selectedQ === i - 1) S.selectedQ = i; }
      return render();
    }
    const down = e.target.closest('[data-move-down]');
    if (down) {
      const i = Number(down.dataset.moveDown);
      const qs = S.editing.questions;
      if (i < qs.length - 1) { [qs[i + 1], qs[i]] = [qs[i], qs[i + 1]]; if (S.selectedQ === i) S.selectedQ = i + 1; else if (S.selectedQ === i + 1) S.selectedQ = i; }
      return render();
    }
    const del = e.target.closest('[data-del-q]');
    if (del) {
      const i = Number(del.dataset.delQ);
      if (confirm('Delete question ' + (i + 1) + '?')) {
        S.editing.questions.splice(i, 1);
        if (S.selectedQ >= S.editing.questions.length) S.selectedQ = Math.max(0, S.editing.questions.length - 1);
        render();
      }
      return;
    }
    const rmOpt = e.target.closest('[data-remove-opt]');
    if (rmOpt) {
      const i = Number(rmOpt.dataset.removeOpt);
      const q = S.editing.questions[S.selectedQ];
      if (q.options.length > 2) {
        q.options.splice(i, 1);
        if (q.correctIndex === i) q.correctIndex = 0;
        else if (q.correctIndex > i) q.correctIndex--;
        render();
      }
      return;
    }
    const setCorrect = e.target.closest('[data-set-correct]');
    if (setCorrect && S.screen === 'editor') {
      const i = Number(setCorrect.dataset.setCorrect);
      const q = S.editing.questions[S.selectedQ];
      q.correctIndex = i;
      return render();
    }
    const ans = e.target.closest('[data-answer]');
    if (ans && S.screen === 'game') {
      const choice = Number(ans.dataset.answer);
      if (S.localLocked != null) return;
      S.localLocked = choice;
      Audio.unlock();
      Audio.sfx('lock');
      $$('.player-tile').forEach((b) => {
        b.disabled = true;
        b.classList.toggle('chosen', Number(b.dataset.answer) === choice);
        b.classList.toggle('not-chosen', Number(b.dataset.answer) !== choice);
      });
      const r = await emitAck('player:answer', { choice });
      if (!r.ok) {
        S.localLocked = null;
        toast(r.error, 'error');
        render();
      } else {
        render();
      }
      return;
    }

    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;

    switch (action) {
      case 'goto-join': S.screen = 'join'; S.joinError = ''; render(); break;
      case 'goto-studio': S.screen = 'studio'; landingPreview = false; Audio.unlock(); Audio.setPhaseTrack('lobby'); Audio.setMusicEnabled(true); S.quizzes = Store.load(); render(); break;
      case 'go-landing': goHome(); break;
      case 'closed-home':
        S.closedMessage = null; S.kicked = false; S.hostReplaced = false;
        ssDel('quizclash.player');
        if (S.role === 'host') ssDel('quizclash.host');
        goHome();
        break;
      case 'new-quiz': openEditor(Store.newQuiz()); break;
      case 'edit-quiz': {
        const q = S.quizzes.find((x) => x.id === id);
        if (q) openEditor(q);
        break;
      }
      case 'dup-quiz': {
        const q = S.quizzes.find((x) => x.id === id);
        if (!q) break;
        const copy = Store.clone(q);
        copy.id = Store.uid();
        copy.title = (q.title + ' (Copy)').slice(0, 60);
        copy.starter = false;
        S.quizzes.splice(S.quizzes.indexOf(q) + 1, 0, copy);
        if (saveQuizzes()) toast('Quiz duplicated!', 'success');
        render();
        break;
      }
      case 'delete-quiz': {
        const q = S.quizzes.find((x) => x.id === id);
        if (q && confirm('Delete "' + q.title + '"? Export it first if you want a backup.')) {
          S.quizzes = S.quizzes.filter((x) => x.id !== id);
          saveQuizzes();
          render();
        }
        break;
      }
      case 'export-quiz': {
        const q = S.quizzes.find((x) => x.id === id);
        if (q) { downloadJson('quiz-clash-' + safeName(q.title) + '.json', Store.exportPayload([q])); toast('Quiz exported!', 'success'); }
        break;
      }
      case 'export-all':
        downloadJson('quiz-clash-all-quizzes.json', Store.exportPayload(S.quizzes));
        toast('All quizzes exported!', 'success');
        break;
      case 'import': $('#import-file').click(); break;
      case 'restore-starters':
        S.quizzes = Store.restoreStarters(S.quizzes);
        saveQuizzes();
        toast('Starter quizzes restored.', 'success');
        render();
        break;
      case 'host-quiz': hostQuiz(id); break;

      // editor
      case 'editor-back':
        if (confirm('Save changes before leaving?')) saveEditing();
        S.editing = null; S.screen = 'studio'; render();
        break;
      case 'editor-save': saveEditing(); toast('Quiz saved!', 'success'); break;
      case 'editor-save-host': {
        const errors = Store.validateForPlay(S.editing);
        saveEditing();
        if (errors.length) { toast(errors[0], 'error'); break; }
        const qid = S.editing.id;
        S.editing = null; S.screen = 'studio';
        render();
        hostQuiz(qid);
        break;
      }
      case 'editor-export':
        saveEditing();
        downloadJson('quiz-clash-' + safeName(S.editing.title) + '.json', Store.exportPayload([S.editing]));
        break;
      case 'editor-background':
        openBackgroundModal(S.editing.background, (bg) => { S.editing.background = bg; setBackground(bg); });
        break;
      case 'add-mc': S.editing.questions.push(Store.newQuestion('mc')); S.selectedQ = S.editing.questions.length - 1; render(); break;
      case 'add-tf': S.editing.questions.push(Store.newQuestion('tf')); S.selectedQ = S.editing.questions.length - 1; render(); break;
      case 'add-opt': {
        const q = S.editing.questions[S.selectedQ];
        if (q.options.length < 4) q.options.push('');
        render();
        break;
      }
      case 'q-photo-url': applyQuestionPhotoUrl(); break;
      case 'q-photo-remove': {
        const q = S.editing && S.editing.questions[S.selectedQ];
        if (q) { q.image = ''; toast('Question photo removed.'); render(); }
        break;
      }
      case 'set-type-mc': {
        const q = S.editing.questions[S.selectedQ];
        if (q.type !== 'mc') { q.type = 'mc'; q.options = ['', '', '', '']; q.correctIndex = 0; }
        render();
        break;
      }
      case 'set-type-tf': {
        const q = S.editing.questions[S.selectedQ];
        if (q.type !== 'tf') { q.type = 'tf'; q.options = ['True', 'False']; q.correctIndex = 0; }
        render();
        break;
      }

      // host game
      case 'host-start': { const r = await emitAck('host:start'); if (!r.ok) toast(r.error, 'error'); break; }
      case 'host-next': { const r = await emitAck('host:next'); if (!r.ok) toast(r.error, 'error'); break; }
      case 'host-skip': { const r = await emitAck('host:skip'); if (!r.ok) toast(r.error, 'error'); break; }
      case 'host-end': { if (confirm('End the game now and show the final podium?')) { const r = await emitAck('host:end'); if (!r.ok) toast(r.error, 'error'); } break; }
      case 'host-play-again': { const r = await emitAck('host:playAgain'); if (!r.ok) toast(r.error, 'error'); break; }
      case 'host-back-studio': {
        await emitAck('host:close');
        ssDel('quizclash.host');
        S.role = null; S.game = null; S.pin = null; S.hostToken = null;
        S.screen = 'studio';
        stopConfetti();
        Audio.setPhaseTrack('lobby');
        Audio.setMusicEnabled(true);
        render();
        break;
      }
      case 'host-close': {
        if (!confirm('Cancel this game? Players will be removed.')) break;
        await emitAck('host:close');
        ssDel('quizclash.host');
        S.role = null; S.game = null; S.pin = null; S.hostToken = null;
        S.screen = 'studio';
        Audio.setPhaseTrack('lobby');
        render();
        break;
      }
      case 'lobby-background':
        openBackgroundModal(S.game && S.game.background, (bg) => {
          emitAck('host:settings', { background: bg }).then((r) => { if (!r.ok) toast(r.error, 'error'); });
        });
        break;
      case 'copy-link': {
        const url = joinUrl(S.pin);
        try { await navigator.clipboard.writeText(url); toast('Join link copied!', 'success'); }
        catch (err) { prompt('Copy this join link:', url); }
        break;
      }
      case 'confetti-again': startConfetti(6000); Audio.sfx('victory'); break;
      default: break;
    }
  });

  // ---------- startup ----------
  function init() {
    const params = new URLSearchParams(location.search);
    const pinParam = (params.get('pin') || '').replace(/\D/g, '').slice(0, 6);
    const hostSession = ssGet('quizclash.host');
    const playerSession = ssGet('quizclash.player');

    if (pinParam) {
      S.joinPin = pinParam;
      S.screen = 'join';
      if (playerSession && playerSession.pin === pinParam) {
        // refresh during a game: rejoin automatically
        S.role = 'player'; S.pin = playerSession.pin; S.playerId = playerSession.playerId;
      }
    } else if (hostSession && hostSession.pin && hostSession.hostToken) {
      S.role = 'host'; S.pin = hostSession.pin; S.hostToken = hostSession.hostToken;
      S.screen = 'studio';
    } else if (playerSession && playerSession.pin && playerSession.playerId) {
      S.role = 'player'; S.pin = playerSession.pin; S.playerId = playerSession.playerId;
      S.joinPin = playerSession.pin;
      S.screen = 'join';
    }
    Audio.setMusicEnabled(false);
    render();
    resumeSessions();
  }

  function resumeSessions() {
    if (!socket.connected) return;
    if (S.role === 'host' && S.pin && S.hostToken && !S.hostReplaced) {
      emitAck('host:resume', { pin: S.pin, hostToken: S.hostToken }).then((res) => {
        if (res.ok) applyState(res.state); else { ssDel('quizclash.host'); S.role = null; }
      });
    } else if (S.role === 'player' && S.pin && S.playerId && !S.kicked && S.screen !== 'game') {
      emitAck('player:join', { pin: S.pin, playerId: S.playerId }).then((res) => {
        if (res.ok) applyState(res.state);
        else if (res.code === 'KICKED') handleKicked(res.error);
        else { ssDel('quizclash.player'); S.role = null; S.playerId = null; }
      });
    }
  }

  init();

  // Expose for debugging/testing
  window.QuizClashApp = { state: S, socket };
})();
