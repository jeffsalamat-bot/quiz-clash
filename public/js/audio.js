/*
 * Quiz Clash audio engine - 100% synthesized with the Web Audio API.
 * No external audio files. Provides background music tracks and sound effects.
 */
(function () {
  'use strict';

  const PREFS_KEY = 'quizclash.audio.v1';
  const TRACKS = {
    lobby: { name: 'Lobby Groove', bpm: 112, swing: 0.08 },
    frenzy: { name: 'Quiz Frenzy', bpm: 132, swing: 0 },
    chill: { name: 'Chill Celebration', bpm: 84, swing: 0.12 },
    off: { name: 'Off', bpm: 100, swing: 0 },
  };

  const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.musicBus = null;
      this.sfxBus = null;
      this.unlocked = false;
      this.track = 'lobby';
      this.volume = 0.7;
      this.muted = false;
      this.playing = false;
      this.step = 0;
      this.nextTime = 0;
      this.schedulerId = null;
      this.speedUp = false; // frenzy final-seconds boost
      this.noiseBuffer = null;
      this.listeners = [];
      this.loadPrefs();
    }

    loadPrefs() {
      try {
        const p = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
        if (p && typeof p === 'object') {
          if (TRACKS[p.track]) this.track = p.track;
          if (typeof p.volume === 'number') this.volume = Math.max(0, Math.min(1, p.volume));
          if (typeof p.muted === 'boolean') this.muted = p.muted;
        }
      } catch (e) { /* ignore */ }
    }

    savePrefs() {
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify({ track: this.track, volume: this.volume, muted: this.muted }));
      } catch (e) { /* ignore */ }
    }

    onChange(fn) { this.listeners.push(fn); }
    _notify() { this.listeners.forEach((fn) => { try { fn(this.getState()); } catch (e) {} }); }
    getState() { return { track: this.track, volume: this.volume, muted: this.muted, unlocked: this.unlocked, playing: this.playing }; }

    /** Must be called from a user gesture at least once. */
    unlock() {
      try {
        if (!this.ctx) {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (!AC) return false;
          this.ctx = new AC();
          this.master = this.ctx.createGain();
          this.master.connect(this.ctx.destination);
          this.musicBus = this.ctx.createGain();
          this.musicBus.gain.value = 0.55;
          this.musicBus.connect(this.master);
          this.sfxBus = this.ctx.createGain();
          this.sfxBus.gain.value = 0.9;
          this.sfxBus.connect(this.master);
          // gentle limiter so stacked sounds never clip harshly
          this._applyVolume();
          this._makeNoise();
        }
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
        this.unlocked = true;
        if (this.wantMusic && !this.playing) this.startMusic();
        this._notify();
        return true;
      } catch (e) {
        console.warn('Audio unlock failed', e);
        return false;
      }
    }

    _makeNoise() {
      const len = this.ctx.sampleRate * 1;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;
    }

    _applyVolume() {
      if (!this.master) return;
      const v = this.muted ? 0 : this.volume;
      this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
    }

    setVolume(v) {
      this.volume = Math.max(0, Math.min(1, Number(v) || 0));
      this._applyVolume();
      this.savePrefs();
      this._notify();
    }

    setMuted(m) {
      this.muted = !!m;
      this._applyVolume();
      this.savePrefs();
      this._notify();
    }

    toggleMute() { this.setMuted(!this.muted); return this.muted; }

    setTrack(track) {
      if (!TRACKS[track]) return;
      this.track = track;
      this.savePrefs();
      if (track === 'off') {
        this.stopMusic();
      } else if (this.wantMusic && this.unlocked) {
        this.stopMusic();
        this.startMusic();
      }
      this._notify();
    }

    /** Enable/disable music playback intent (e.g. only host plays music). */
    setMusicEnabled(enabled) {
      this.wantMusic = !!enabled;
      if (!enabled) this.stopMusic();
      else if (this.unlocked && this.track !== 'off') this.startMusic();
    }

    setSpeedUp(flag) { this.speedUp = !!flag; }

    startMusic() {
      if (!this.ctx || this.playing || this.track === 'off') return;
      this.playing = true;
      this.step = 0;
      this.nextTime = this.ctx.currentTime + 0.08;
      this.schedulerId = setInterval(() => this._scheduler(), 25);
    }

    stopMusic() {
      this.playing = false;
      if (this.schedulerId) { clearInterval(this.schedulerId); this.schedulerId = null; }
    }

    _stepDuration() {
      const t = TRACKS[this.track] || TRACKS.lobby;
      let bpm = t.bpm;
      if (this.track === 'frenzy' && this.speedUp) bpm *= 1.22;
      return 60 / bpm / 4; // 16th notes
    }

    _scheduler() {
      if (!this.playing || !this.ctx) return;
      const lookAhead = 0.15;
      while (this.nextTime < this.ctx.currentTime + lookAhead) {
        const t = TRACKS[this.track] || TRACKS.lobby;
        const dur = this._stepDuration();
        const swing = this.step % 2 === 1 ? dur * t.swing : 0;
        this._playStep(this.track, this.step, this.nextTime + swing, dur);
        this.nextTime += dur;
        this.step = (this.step + 1) % 64; // 4 bars of 16ths
      }
    }

    // ---------- instruments ----------
    _tone(freq, time, dur, opts = {}) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = opts.type || 'sine';
      osc.frequency.setValueAtTime(freq, time);
      if (opts.slideTo) osc.frequency.exponentialRampToValueAtTime(opts.slideTo, time + dur);
      const peak = opts.gain == null ? 0.2 : opts.gain;
      const attack = opts.attack == null ? 0.005 : opts.attack;
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), time + attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
      let node = osc;
      if (opts.filter) {
        const f = ctx.createBiquadFilter();
        f.type = 'lowpass';
        f.frequency.setValueAtTime(opts.filter, time);
        if (opts.filterTo) f.frequency.exponentialRampToValueAtTime(opts.filterTo, time + dur);
        osc.connect(f);
        node = f;
      }
      node.connect(gain);
      gain.connect(opts.bus || this.musicBus);
      osc.start(time);
      osc.stop(time + dur + 0.05);
    }

    _noise(time, dur, opts = {}) {
      const ctx = this.ctx;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const f = ctx.createBiquadFilter();
      f.type = opts.filterType || 'highpass';
      f.frequency.value = opts.filter || 6000;
      const gain = ctx.createGain();
      const peak = opts.gain == null ? 0.15 : opts.gain;
      gain.gain.setValueAtTime(peak, time);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
      src.connect(f);
      f.connect(gain);
      gain.connect(opts.bus || this.musicBus);
      src.start(time);
      src.stop(time + dur + 0.02);
    }

    _kick(time, gain = 0.7) {
      this._tone(150, time, 0.28, { type: 'sine', slideTo: 42, gain });
    }
    _snare(time, gain = 0.25) {
      this._noise(time, 0.16, { filterType: 'bandpass', filter: 1800, gain });
      this._tone(220, time, 0.1, { type: 'triangle', gain: gain * 0.5 });
    }
    _hat(time, gain = 0.08, open = false) {
      this._noise(time, open ? 0.18 : 0.05, { filter: 8000, gain });
    }
    _clap(time, gain = 0.2) {
      this._noise(time, 0.12, { filterType: 'bandpass', filter: 1200, gain });
    }

    _chord(notes, time, dur, opts = {}) {
      notes.forEach((n) => this._tone(midi(n), time, dur, opts));
    }

    // ---------- tracks ----------
    _playStep(track, step, time, dur) {
      if (track === 'lobby') return this._lobbyStep(step, time, dur);
      if (track === 'frenzy') return this._frenzyStep(step, time, dur);
      if (track === 'chill') return this._chillStep(step, time, dur);
    }

    // Lobby Groove: bouncy bassline + stabs, C - Am - F - G progression
    _lobbyStep(step, time, dur) {
      const bar = Math.floor(step / 16);
      const s = step % 16;
      const prog = [
        { root: 36, chord: [60, 64, 67] }, // C
        { root: 33, chord: [57, 60, 64] }, // Am
        { root: 41, chord: [57, 60, 65] }, // F
        { root: 43, chord: [59, 62, 67] }, // G
      ][bar];
      // four-on-the-floor kick
      if (s % 4 === 0) this._kick(time, 0.65);
      if (s === 4 || s === 12) this._clap(time, 0.18);
      if (s % 2 === 1) this._hat(time, 0.06);
      if (s === 14) this._hat(time, 0.07, true);
      // bouncy bass: root, octave, fifth pattern
      const bassPattern = { 0: 0, 3: 12, 4: 0, 6: 7, 8: 0, 10: 12, 12: 7, 14: 10 };
      if (bassPattern[s] !== undefined) {
        this._tone(midi(prog.root + bassPattern[s]), time, dur * 2.2, { type: 'sawtooth', gain: 0.22, filter: 900, filterTo: 300 });
      }
      // chord stabs on off-beats
      if (s === 2 || s === 6 || s === 10 || s === 14) {
        this._chord(prog.chord, time, dur * 1.6, { type: 'square', gain: 0.045, filter: 2200 });
      }
      // little melody sparkle every other bar
      const mel = { 0: 72, 4: 76, 8: 79, 12: 76 };
      if (bar % 2 === 1 && mel[s] !== undefined) {
        this._tone(midi(mel[s] + (bar === 3 ? -2 : 0)), time, dur * 3, { type: 'triangle', gain: 0.12 });
      }
    }

    // Quiz Frenzy: driving game-show pulse
    _frenzyStep(step, time, dur) {
      const bar = Math.floor(step / 16);
      const s = step % 16;
      const roots = [40, 40, 43, 38]; // E E G D
      const root = roots[bar];
      if (s % 4 === 0) this._kick(time, 0.7);
      if (s === 4 || s === 12) this._snare(time, 0.22);
      this._hat(time, s % 2 === 0 ? 0.05 : 0.035);
      // pulsing eighth-note bass
      if (s % 2 === 0) {
        const oct = s % 4 === 2 ? 12 : 0;
        this._tone(midi(root + oct), time, dur * 1.5, { type: 'sawtooth', gain: 0.2, filter: 1100, filterTo: 400 });
      }
      // arpeggio lead
      const arpSets = [
        [64, 67, 71, 74],
        [64, 67, 71, 76],
        [67, 71, 74, 79],
        [62, 66, 69, 74],
      ];
      const arp = arpSets[bar];
      if (s % 2 === 0) {
        const n = arp[(s / 2) % 4];
        this._tone(midi(n), time, dur * 1.4, { type: 'square', gain: 0.05, filter: 3000 });
      }
      // tension riser in final bar
      if (bar === 3 && s >= 12) this._noise(time, dur, { filter: 3000 + s * 300, gain: 0.05 });
    }

    // Chill Celebration: warm pads and soft groove
    _chillStep(step, time, dur) {
      const bar = Math.floor(step / 16);
      const s = step % 16;
      const prog = [
        { root: 41, chord: [65, 69, 72, 76] }, // Fmaj7
        { root: 40, chord: [64, 67, 71, 74] }, // Em7
        { root: 38, chord: [62, 65, 69, 72] }, // Dm7
        { root: 36, chord: [60, 64, 67, 71] }, // Cmaj7
      ][bar];
      if (s === 0) this._chord(prog.chord, time, dur * 15, { type: 'sine', gain: 0.06, attack: 0.4 });
      if (s === 0 || s === 10) this._kick(time, 0.4);
      if (s === 8) this._snare(time, 0.1);
      if (s % 4 === 2) this._hat(time, 0.035);
      const bass = { 0: 0, 6: 7, 8: 12, 12: 7 };
      if (bass[s] !== undefined) this._tone(midi(prog.root - 12 + bass[s]), time, dur * 4, { type: 'triangle', gain: 0.2 });
      // gentle keys
      const keys = { 4: 0, 7: 2, 11: 1, 14: 3 };
      if (keys[s] !== undefined) this._tone(midi(prog.chord[keys[s]] + 12), time, dur * 3, { type: 'triangle', gain: 0.08 });
    }

    // ---------- sound effects ----------
    sfx(name) {
      if (!this.ctx || !this.unlocked) return;
      const t = this.ctx.currentTime + 0.01;
      const bus = this.sfxBus;
      switch (name) {
        case 'join': {
          this._tone(660, t, 0.12, { type: 'sine', slideTo: 990, gain: 0.35, bus });
          this._tone(1320, t + 0.08, 0.12, { type: 'sine', gain: 0.15, bus });
          break;
        }
        case 'countdown': {
          this._tone(880, t, 0.18, { type: 'square', gain: 0.18, bus, filter: 3000 });
          break;
        }
        case 'countdownGo': {
          this._tone(1320, t, 0.4, { type: 'square', gain: 0.2, bus, filter: 4000 });
          this._tone(1760, t + 0.02, 0.4, { type: 'triangle', gain: 0.15, bus });
          break;
        }
        case 'lock': {
          [784, 988, 1175].forEach((f, i) => this._tone(f, t + i * 0.06, 0.22, { type: 'sine', gain: 0.25, bus }));
          break;
        }
        case 'tick': {
          this._tone(1200, t, 0.04, { type: 'square', gain: 0.06, bus });
          break;
        }
        case 'timeup': {
          // gong / buzzer
          this._tone(110, t, 1.4, { type: 'sawtooth', gain: 0.25, bus, filter: 800, filterTo: 200 });
          this._tone(146, t, 1.2, { type: 'triangle', gain: 0.18, bus });
          this._tone(98, t, 1.6, { type: 'sine', slideTo: 80, gain: 0.3, bus });
          this._noise(t, 0.5, { filterType: 'lowpass', filter: 1200, gain: 0.15, bus });
          break;
        }
        case 'correct': {
          [523, 659, 784, 1047].forEach((f, i) => this._tone(f, t + i * 0.09, 0.35, { type: 'triangle', gain: 0.28, bus }));
          this._tone(1319, t + 0.36, 0.5, { type: 'sine', gain: 0.2, bus });
          break;
        }
        case 'wrong': {
          this._tone(330, t, 0.25, { type: 'sawtooth', gain: 0.18, bus, filter: 1200 });
          this._tone(247, t + 0.2, 0.45, { type: 'sawtooth', gain: 0.18, bus, filter: 1000 });
          break;
        }
        case 'whoosh': {
          const ctx = this.ctx;
          const src = ctx.createBufferSource();
          src.buffer = this.noiseBuffer;
          const f = ctx.createBiquadFilter();
          f.type = 'bandpass';
          f.frequency.setValueAtTime(300, t);
          f.frequency.exponentialRampToValueAtTime(4000, t + 0.35);
          f.frequency.exponentialRampToValueAtTime(500, t + 0.7);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.35, t + 0.2);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
          src.connect(f); f.connect(g); g.connect(bus);
          src.start(t); src.stop(t + 0.75);
          [659, 784, 988].forEach((fr, i) => this._tone(fr, t + 0.45 + i * 0.07, 0.3, { type: 'triangle', gain: 0.15, bus }));
          break;
        }
        case 'reveal': {
          [440, 554, 659].forEach((f, i) => this._tone(f, t + i * 0.05, 0.4, { type: 'triangle', gain: 0.18, bus }));
          break;
        }
        case 'victory': {
          // fanfare
          const seq = [[523, 0], [523, 0.15], [523, 0.3], [659, 0.45], [784, 0.75], [659, 1.05], [784, 1.2], [1047, 1.5]];
          seq.forEach(([f, dt]) => {
            this._tone(f, t + dt, dt >= 1.5 ? 1.4 : 0.28, { type: 'square', gain: 0.14, bus, filter: 3500 });
            this._tone(f / 2, t + dt, dt >= 1.5 ? 1.4 : 0.28, { type: 'triangle', gain: 0.16, bus });
          });
          [523, 659, 784, 1047].forEach((f) => this._tone(f, t + 1.5, 1.6, { type: 'sawtooth', gain: 0.05, bus, filter: 2500 }));
          this._noise(t + 1.5, 1.0, { filter: 5000, gain: 0.08, bus });
          break;
        }
        case 'click': {
          this._tone(600, t, 0.05, { type: 'sine', gain: 0.12, bus });
          break;
        }
        default:
          break;
      }
    }
  }

  window.QuizAudio = new AudioEngine();
  window.QuizAudio.TRACKS = TRACKS;
})();
