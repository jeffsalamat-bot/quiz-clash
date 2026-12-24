/*
 * Quiz Clash audio engine - 100% synthesized with the Web Audio API.
 * No external audio files. Provides background music tracks and sound effects.
 */
(function () {
  'use strict';

  const PREFS_KEY = 'quizclash.audio.v1';
  // Selectable options (what the dropdown / saved preference holds).
  const TRACKS = {
    auto: { name: 'Auto (Match Phase)', bpm: 112, swing: 0 },
    lobby: { name: 'Lobby Groove', bpm: 112, swing: 0.08 },
    frenzy: { name: 'Quiz Frenzy', bpm: 132, swing: 0 },
    thinking: { name: 'Thinking Clock', bpm: 116, swing: 0 },
    suspense: { name: 'Millionaire Suspense', bpm: 92, swing: 0 },
    funk: { name: '80s Game Show Funk', bpm: 118, swing: 0 },
    lightning: { name: 'Lightning Round', bpm: 150, swing: 0 },
    chill: { name: 'Chill Celebration', bpm: 84, swing: 0.12 },
    xmas_bells: { name: 'Bethlehem Bells', bpm: 116, swing: 0 },
    xmas_nativity: { name: 'Star of Bethlehem', bpm: 92, swing: 0 },
    xmas_jingle: { name: 'Jingle Trivia Rush', bpm: 128, swing: 0 },
    off: { name: 'Off', bpm: 100, swing: 0 },
  };
  // Real playable tracks (everything except the 'auto' mode and 'off').
  const PLAYABLE = ['lobby', 'frenzy', 'thinking', 'suspense', 'funk', 'lightning', 'chill', 'xmas_bells', 'xmas_nativity', 'xmas_jingle'];

  const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.musicBus = null;
      this.sfxBus = null;
      this.unlocked = false;
      this.track = 'auto'; // dropdown selection: 'auto', a playable track, or 'off'
      this.phaseTrack = 'lobby'; // track requested by the current game phase (used in 'auto' mode)
      this.currentTrack = null; // track actually being played by the scheduler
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
          // Older saved prefs hold 'lobby' | 'frenzy' | 'chill' | 'off'; all remain valid selections.
          if (typeof p.track === 'string' && Object.prototype.hasOwnProperty.call(TRACKS, p.track)) this.track = p.track;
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
    /** The track that should be audible right now ('off' when music is off). */
    activeTrack() {
      if (this.track === 'off') return 'off';
      if (this.track === 'auto') return PLAYABLE.includes(this.phaseTrack) ? this.phaseTrack : 'lobby';
      return PLAYABLE.includes(this.track) ? this.track : 'lobby';
    }

    getState() {
      return {
        track: this.track,
        mode: this.track === 'auto' ? 'auto' : (this.track === 'off' ? 'off' : 'manual'),
        activeTrack: this.activeTrack(),
        phaseTrack: this.phaseTrack,
        volume: this.volume,
        muted: this.muted,
        unlocked: this.unlocked,
        playing: this.playing,
      };
    }

    /** Restart playback if the audible track differs from what is currently playing. */
    _syncPlayback() {
      const active = this.activeTrack();
      if (active === 'off' || !this.wantMusic) { this.stopMusic(); return; }
      if (!this.unlocked) return;
      if (this.playing && this.currentTrack === active) return; // already playing the right thing
      this.stopMusic();
      this.startMusic();
    }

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

    /**
     * User selection from the dropdown: 'auto', 'off', or a specific track.
     * A specific track locks playback to that track across all game phases.
     */
    setTrack(track) {
      if (typeof track !== 'string' || !Object.prototype.hasOwnProperty.call(TRACKS, track)) return;
      this.track = track;
      this.savePrefs();
      this._syncPlayback();
      this._notify();
    }

    /**
     * Tell the engine which track matches the current game phase.
     * Only changes what is heard when the selection is 'auto'; a manual lock or 'off' is respected.
     */
    setPhaseTrack(track) {
      if (!PLAYABLE.includes(track)) return;
      if (this.phaseTrack === track) return;
      this.phaseTrack = track;
      if (this.track === 'auto') this._syncPlayback();
      this._notify();
    }
    setAutoTrack(track) { this.setPhaseTrack(track); }

    /** Enable/disable music playback intent (e.g. only host plays music). */
    setMusicEnabled(enabled) {
      this.wantMusic = !!enabled;
      if (!enabled) this.stopMusic();
      else this._syncPlayback();
    }

    setSpeedUp(flag) { this.speedUp = !!flag; }

    startMusic() {
      const active = this.activeTrack();
      if (!this.ctx || this.playing || active === 'off') return;
      this.playing = true;
      this.currentTrack = active;
      this.step = 0;
      this.nextTime = this.ctx.currentTime + 0.08;
      this.schedulerId = setInterval(() => this._scheduler(), 25);
    }

    stopMusic() {
      this.playing = false;
      this.currentTrack = null;
      if (this.schedulerId) { clearInterval(this.schedulerId); this.schedulerId = null; }
    }

    _stepDuration() {
      const name = this.currentTrack || this.activeTrack();
      const t = TRACKS[name] || TRACKS.lobby;
      let bpm = t.bpm;
      if (this.speedUp) {
        if (name === 'frenzy') bpm *= 1.22;
        else if (name === 'thinking') bpm *= 1.08; // gentle urgency
        else if (name === 'suspense') bpm *= 1.15; // faster pulse
        else if (name === 'lightning') bpm *= 1.25; // countdown rush
        else if (name === 'xmas_bells') bpm *= 1.08; // gentle urgency
        else if (name === 'xmas_nativity') bpm *= 1.06; // slight lift
        else if (name === 'xmas_jingle') bpm *= 1.22; // holiday countdown rush
      }
      return 60 / bpm / 4; // 16th notes
    }

    _scheduler() {
      if (!this.playing || !this.ctx) return;
      const lookAhead = 0.15;
      while (this.nextTime < this.ctx.currentTime + lookAhead) {
        const name = this.currentTrack || this.activeTrack();
        const t = TRACKS[name] || TRACKS.lobby;
        const dur = this._stepDuration();
        const swing = this.step % 2 === 1 ? dur * (t.swing || 0) : 0;
        this._playStep(name, this.step, this.nextTime + swing, dur);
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
      if (track === 'thinking') return this._thinkingStep(step, time, dur);
      if (track === 'suspense') return this._suspenseStep(step, time, dur);
      if (track === 'funk') return this._funkStep(step, time, dur);
      if (track === 'lightning') return this._lightningStep(step, time, dur);
      if (track === 'xmas_bells') return this._xmasBellsStep(step, time, dur);
      if (track === 'xmas_nativity') return this._xmasNativityStep(step, time, dur);
      if (track === 'xmas_jingle') return this._xmasJingleStep(step, time, dur);
    }

    // woodblock / rimshot "tick" - short, pitched click
    _tick(time, freq = 1500, gain = 0.12) {
      this._tone(freq, time, 0.035, { type: 'sine', slideTo: freq * 0.72, gain });
      this._noise(time, 0.018, { filterType: 'bandpass', filter: freq * 1.6, gain: gain * 0.5 });
    }

    // bright marimba / xylophone pluck: fundamental + 4th harmonic that decays fast
    _marimba(time, note, dur, gain = 0.12) {
      const f = midi(note);
      this._tone(f, time, dur, { type: 'sine', gain, attack: 0.002 });
      this._tone(f * 4, time, Math.min(dur, 0.09), { type: 'sine', gain: gain * 0.28, attack: 0.001 });
      this._tone(f * 2, time, dur * 0.5, { type: 'triangle', gain: gain * 0.12, attack: 0.001 });
    }

    // glassy high chime with inharmonic partials
    _chime(time, note, dur, gain = 0.04) {
      const f = midi(note);
      this._tone(f, time, dur, { type: 'sine', gain, attack: 0.003 });
      this._tone(f * 2.76, time, dur * 0.45, { type: 'sine', gain: gain * 0.3, attack: 0.002 });
      this._tone(f * 5.4, time, dur * 0.2, { type: 'sine', gain: gain * 0.1, attack: 0.001 });
    }

    // warm synth brass stab
    _brass(time, notes, dur, gain = 0.045) {
      notes.forEach((n) => {
        this._tone(midi(n), time, dur, { type: 'sawtooth', gain, attack: 0.018, filter: 2400, filterTo: 800 });
        this._tone(midi(n) * 1.006, time, dur, { type: 'square', gain: gain * 0.3, attack: 0.02, filter: 1600 });
      });
    }

    // Thinking Clock (~116 BPM): ticking woodblock beat, bouncy walking bass, marimba melody
    _thinkingStep(step, time, dur) {
      const bar = Math.floor(step / 16);
      const s = step % 16;
      const prog = [
        { walk: [36, 40, 43, 45], chord: [64, 67, 72] }, // C
        { walk: [33, 36, 40, 43], chord: [64, 69, 72] }, // Am
        { walk: [29, 33, 36, 38], chord: [65, 69, 72] }, // F
        { walk: [31, 35, 38, 40], chord: [62, 67, 71] }, // G
      ][bar];
      // clock ticks: eighth notes alternate high/low woodblock, like a rimshot on the off-beats
      if (s % 2 === 0) {
        const onBeat = s % 4 === 0;
        this._tick(time, onBeat ? 1700 : 1150, onBeat ? 0.1 : 0.08);
      } else if (this.speedUp) {
        this._tick(time, 2100, 0.035); // extra sixteenth ticks add gentle urgency
      }
      // light kick on 1 and 3, soft brush on 2 and 4
      if (s === 0 || s === 8) this._kick(time, 0.4);
      if (s === 4 || s === 12) this._snare(time, 0.08);
      // bouncy walking bass on quarter notes (plucky triangle)
      const q = { 0: 0, 4: 1, 8: 2, 12: 3 };
      if (q[s] !== undefined) {
        this._tone(midi(prog.walk[q[s]]), time, dur * 2.6, { type: 'triangle', gain: 0.24, attack: 0.004 });
        this._tone(midi(prog.walk[q[s]] + 12), time, dur * 0.8, { type: 'sine', gain: 0.05 });
      }
      if (s === 14) { // chromatic approach into the next bar's root
        const next = [{ walk: [33] }, { walk: [29] }, { walk: [31] }, { walk: [36] }][bar].walk[0];
        this._tone(midi(next + (bar === 3 ? -1 : 1)), time, dur * 1.6, { type: 'triangle', gain: 0.18 });
      }
      // marimba melody - playful quiz-show motif, varies per bar
      const melodies = [
        { 0: 79, 2: 76, 4: 72, 6: 76, 8: 79, 10: 84, 12: 83, 14: 79 },
        { 0: 81, 2: 79, 4: 76, 6: 72, 9: 76, 12: 81, 14: 79 },
        { 0: 77, 2: 81, 4: 84, 6: 81, 8: 77, 10: 72, 12: 74, 14: 76 },
        { 0: 79, 2: 77, 4: 74, 6: 71, 8: 74, 10: 77, 12: 79, 13: 81, 14: 83 },
      ];
      const mel = melodies[bar];
      if (mel[s] !== undefined) this._marimba(time, mel[s], dur * 1.8, 0.13);
      // soft chord sparkle on the back half of bars 2 and 4
      if ((bar === 1 || bar === 3) && s === 10) {
        prog.chord.forEach((n) => this._marimba(time, n + 12, dur * 2, 0.035));
      }
    }

    // Millionaire Suspense (~92 BPM): deep pulsing pads, heartbeat kick/sub, high chimes
    _suspenseStep(step, time, dur) {
      const bar = Math.floor(step / 16);
      const s = step % 16;
      const prog = [
        { root: 33, pad: [57, 60, 64] }, // Am
        { root: 29, pad: [57, 60, 65] }, // F
        { root: 26, pad: [57, 62, 65] }, // Dm
        { root: 28, pad: [56, 59, 62, 65] }, // E7(b9)
      ][bar];
      // deep pad: swells at the start of each bar and pulses softly on every beat
      if (s === 0) {
        prog.pad.forEach((n) => {
          this._tone(midi(n), time, dur * 16, { type: 'sawtooth', gain: 0.035, attack: 0.5, filter: 700, filterTo: 1400 });
          this._tone(midi(n - 12), time, dur * 16, { type: 'sine', gain: 0.05, attack: 0.6 });
        });
      }
      if (s % 4 === 2) {
        prog.pad.forEach((n) => this._tone(midi(n + 12), time, dur * 2.2, { type: 'triangle', gain: 0.022, attack: 0.08 }));
      }
      // heartbeat: lub-dub on beats 1 and 3 (and all beats when the clock is urgent)
      const beatStarts = this.speedUp ? [0, 4, 8, 12] : [0, 8];
      beatStarts.forEach((b) => {
        if (s === b) {
          this._kick(time, 0.62);
          this._tone(midi(prog.root - 12), time, dur * 1.6, { type: 'sine', gain: 0.22 });
        }
        if (s === b + 2) {
          this._kick(time, 0.42);
          this._tone(midi(prog.root - 12), time, dur * 1.2, { type: 'sine', gain: 0.15 });
        }
      });
      // steady low pulse on the remaining beats keeps momentum
      if (!this.speedUp && (s === 4 || s === 12)) {
        this._tone(midi(prog.root), time, dur * 2.5, { type: 'triangle', gain: 0.12, filter: 600 });
      }
      // ticking clock feel, quiet
      if (s % 2 === 0) this._tick(time, this.speedUp ? 2400 : 2000, this.speedUp ? 0.05 : 0.03);
      // atmospheric high chimes
      const chimes = [
        { 6: 88, 14: 84 },
        { 6: 89, 12: 84 },
        { 2: 86, 10: 89 },
        { 6: 87, 10: 83, 14: 80 },
      ][bar];
      if (chimes[s] !== undefined) this._chime(time, chimes[s], dur * 6, 0.045);
      if (s === 0 && bar % 2 === 1) this._noise(time, dur * 8, { filter: 7000, gain: 0.012 }); // shimmer
      // rising tension in the last bar
      if (bar === 3 && s >= 8 && s % 2 === 0) this._tone(midi(64 + (s - 8)), time, dur * 1.6, { type: 'triangle', gain: 0.035 });
    }

    // 80s Game Show Funk (~118 BPM): syncopated funk bass, snare/clap groove, synth brass stabs
    _funkStep(step, time, dur) {
      const bar = Math.floor(step / 16);
      const s = step % 16;
      const prog = [
        { root: 40, brass: [64, 67, 71, 74] }, // Em7
        { root: 40, brass: [64, 67, 71, 74] }, // Em7
        { root: 45, brass: [64, 69, 73, 76] }, // A7
        { root: 38, brass: [62, 66, 69, 72] }, // D7
      ][bar];
      // groove: kick on 1, the "and" of 2, and 3-ish syncopation; snare+clap on 2 and 4
      if (s === 0 || s === 6 || s === 10) this._kick(time, s === 0 ? 0.68 : 0.5);
      if (bar === 3 && s === 14) this._kick(time, 0.4);
      if (s === 4 || s === 12) { this._snare(time, 0.2); this._clap(time, 0.12); }
      if (s === 7 || s === 15) this._snare(time, 0.05); // ghost notes
      if (s % 2 === 0) this._hat(time, s % 4 === 2 ? 0.06 : 0.04, s === 14);
      else this._hat(time, 0.03);
      // funky syncopated bassline (16th-note offsets, octave pops)
      const bass = { 0: [0, 2.4], 3: [12, 1.0], 4: [0, 1.0], 6: [7, 1.4], 8: [0, 1.6], 9: [12, 0.8], 11: [10, 1.2], 12: [7, 1.2], 14: [5, 1.0], 15: [6, 0.8] };
      if (bar === 2) { bass[11] = [10, 1.2]; }
      if (bass[s] !== undefined) {
        const [iv, len] = bass[s];
        this._tone(midi(prog.root + iv), time, dur * len, { type: 'sawtooth', gain: 0.2, attack: 0.004, filter: 1400, filterTo: 350 });
      }
      // warm synth brass stabs, syncopated
      const stabs = bar % 2 === 0 ? { 2: 1.2, 7: 0.8, 8: 1.6, 13: 0.8 } : { 3: 0.8, 6: 1.4, 10: 0.8, 12: 1.6 };
      if (stabs[s] !== undefined) this._brass(time, prog.brass, dur * stabs[s], 0.04);
      // little horn answer at the end of the phrase
      if (bar === 3 && s >= 14) this._brass(time, [74, 78, 81], dur * 1.2, 0.035);
    }

    // Lightning Round (~150 BPM): rapid synth arpeggio, punchy percussion, final-seconds rush
    _lightningStep(step, time, dur) {
      const bar = Math.floor(step / 16);
      const s = step % 16;
      const prog = [
        { root: 38, arp: [62, 65, 69, 74] }, // Dm
        { root: 34, arp: [62, 65, 70, 74] }, // Bb
        { root: 36, arp: [60, 64, 67, 72] }, // C
        { root: 33, arp: [61, 64, 69, 73] }, // A
      ][bar];
      // punchy percussion
      if (s % 4 === 0) this._kick(time, 0.68);
      if (this.speedUp && (s === 7 || s === 15)) this._kick(time, 0.35);
      if (s === 4 || s === 12) { this._snare(time, 0.22); this._clap(time, 0.1); }
      this._hat(time, s % 2 === 0 ? 0.045 : 0.03, s === 14);
      if (bar === 3 && s >= 12) this._snare(time, 0.08 + (s - 12) * 0.02); // fill into the loop
      // driving sixteenth-note synth bass
      if (s % 2 === 0 || this.speedUp) {
        const oct = s % 4 === 2 ? 12 : 0;
        this._tone(midi(prog.root + oct), time, dur * 0.9, { type: 'sawtooth', gain: 0.16, filter: 1200, filterTo: 400 });
      }
      // rapid arpeggio, up and down, one octave higher every other bar
      const seq = [0, 1, 2, 3, 2, 1, 2, 3];
      const n = prog.arp[seq[s % 8]] + (bar % 2 === 1 ? 12 : 0) + (this.speedUp && bar >= 2 ? 12 : 0);
      this._tone(midi(n), time, dur * 0.85, { type: 'square', gain: 0.04, attack: 0.002, filter: 3800 });
      this._tone(midi(n + 12), time, dur * 0.5, { type: 'triangle', gain: 0.025 });
      // bright accent chord on the downbeat of each bar
      if (s === 0) this._brass(time, prog.arp.map((x) => x + 12), dur * 2, 0.03);
    }

    // ---------- Christmas instruments ----------
    // celesta / music-box bell: pure sine with a soft octave shimmer
    _celesta(time, note, dur, gain = 0.1) {
      const f = midi(note);
      this._tone(f, time, dur, { type: 'sine', gain, attack: 0.002 });
      this._tone(f * 2, time, dur * 0.45, { type: 'sine', gain: gain * 0.25, attack: 0.001 });
      this._tone(f * 4, time, Math.min(dur, 0.08), { type: 'sine', gain: gain * 0.08, attack: 0.001 });
    }

    // plucked harp: mellow triangle with a quickly fading octave
    _harp(time, note, dur, gain = 0.07) {
      const f = midi(note);
      this._tone(f, time, dur, { type: 'triangle', gain, attack: 0.004, filter: 3200, filterTo: 900 });
      this._tone(f * 2, time, dur * 0.3, { type: 'sine', gain: gain * 0.18, attack: 0.002 });
    }

    // glockenspiel: bright bell with a strong octave and a short high partial
    _glock(time, note, dur, gain = 0.06) {
      const f = midi(note);
      this._tone(f, time, dur, { type: 'sine', gain, attack: 0.002 });
      this._tone(f * 2, time, dur * 0.6, { type: 'sine', gain: gain * 0.35, attack: 0.001 });
      this._tone(f * 3.01, time, dur * 0.25, { type: 'sine', gain: gain * 0.08, attack: 0.001 });
    }

    // sleigh bells: cluster of tiny bright, high-passed noise jingles
    _sleigh(time, gain = 0.05, shakes = 3) {
      for (let i = 0; i < shakes; i++) {
        this._noise(time + i * 0.022, 0.05 + i * 0.01, { filter: 7500 + i * 1200, gain: gain * (1 - i * 0.22) });
      }
    }

    // Bethlehem Bells (~116 BPM): joyful carol groove - celesta melody, sleigh bells, warm pads, bouncy bass
    _xmasBellsStep(step, time, dur) {
      const bar = Math.floor(step / 16);
      const s = step % 16;
      const prog = [
        { root: 36, pad: [60, 64, 67] }, // C
        { root: 36, pad: [60, 64, 67] }, // C
        { root: 41, pad: [60, 65, 69] }, // F
        { root: 43, pad: [59, 62, 67] }, // G
      ][bar];
      // warm festive pad, swelling gently across each bar
      if (s === 0) {
        prog.pad.forEach((n) => {
          this._tone(midi(n), time, dur * 15, { type: 'triangle', gain: 0.035, attack: 0.25 });
          this._tone(midi(n + 12), time, dur * 15, { type: 'sine', gain: 0.018, attack: 0.4 });
        });
      }
      // light kick on 1 and 3, soft clap on 2 and 4
      if (s === 0 || s === 8) this._kick(time, 0.45);
      if (s === 4 || s === 12) this._clap(time, 0.1);
      // sleigh-bell shaker on the eighth-note off-beats (every eighth when the clock is urgent)
      if (s % 4 === 2) this._sleigh(time, 0.045);
      else if (this.speedUp && s % 2 === 1) this._sleigh(time, 0.025, 2);
      // bouncy major-key bass: root, fifth, octave
      const bass = { 0: [0, 3], 3: [7, 1.5], 4: [12, 2], 6: [7, 1.5], 8: [0, 3], 11: [7, 1.5], 12: [12, 2], 14: [7, 1.5] };
      if (bass[s] !== undefined) {
        const [iv, len] = bass[s];
        this._tone(midi(prog.root + iv), time, dur * len, { type: 'triangle', gain: 0.22, attack: 0.004 });
      }
      // celesta carol melody: descending "Joy to the World" scale, answered by a "Hark!" fanfare figure
      const melodies = [
        { 0: [72, 6], 6: [71, 2], 8: [69, 4], 12: [67, 4] },
        { 0: [65, 3], 3: [64, 3], 6: [62, 2], 8: [60, 6], 14: [67, 2] },
        { 0: [72, 2], 2: [72, 2], 4: [72, 3], 8: [69, 3], 11: [71, 1], 12: [72, 3], 15: [74, 1] },
        { 0: [76, 3], 3: [74, 1], 4: [72, 3], 7: [71, 1], 8: [72, 4], 12: [67, 4] },
      ];
      const mel = melodies[bar];
      if (mel[s] !== undefined) {
        const [n, len] = mel[s];
        this._celesta(time, n, dur * len * 0.95, 0.11);
        if (bar >= 2) this._celesta(time, n - 12, dur * len * 0.6, 0.035); // harmony shimmer on the fanfare
      }
      // bright bell sparkle at the top of bars 2 and 4
      if ((bar === 1 || bar === 3) && s === 0) this._chime(time, 91, dur * 6, 0.03);
    }

    // Star of Bethlehem (~92 BPM): warm Nativity underscore - harp arpeggios, glockenspiel, pads, soft pulse
    _xmasNativityStep(step, time, dur) {
      const bar = Math.floor(step / 16);
      const s = step % 16;
      const prog = [
        { root: 36, chord: [60, 64, 67], arp: [60, 64, 67, 72, 76] }, // C
        { root: 43, chord: [59, 62, 67], arp: [59, 62, 67, 71, 74] }, // G
        { root: 45, chord: [57, 60, 64], arp: [57, 60, 64, 69, 72] }, // Am
        { root: 41, chord: [57, 60, 65], arp: [57, 60, 65, 69, 72] }, // F
      ][bar];
      // warm pad chord held across the bar
      if (s === 0) {
        prog.chord.forEach((n) => {
          this._tone(midi(n), time, dur * 16, { type: 'sine', gain: 0.05, attack: 0.6 });
          this._tone(midi(n - 12), time, dur * 16, { type: 'triangle', gain: 0.025, attack: 0.8, filter: 900 });
        });
      }
      // soft, steady pulse: gentle low root on each beat, fifth on the off-beats when lifted
      if (s % 4 === 0) this._tone(midi(prog.root - 12), time, dur * 3.2, { type: 'sine', gain: 0.2, attack: 0.02 });
      if (this.speedUp && s % 4 === 2) this._tone(midi(prog.root - 5), time, dur * 1.6, { type: 'sine', gain: 0.1, attack: 0.02 });
      // gentle harp arpeggio rolling up and back down through the chord
      const roll = [0, 1, 2, 3, 4, 3, 2, 1];
      if (s % 2 === 0) this._harp(time, prog.arp[roll[(s / 2) % 8]], dur * 3, 0.065);
      // glockenspiel melody: "O Come, All Ye Faithful" opening, then a "Silent Night" style phrase
      const melodies = [
        { 0: [67, 4], 4: [67, 4], 8: [62, 4], 12: [67, 2], 14: [69, 2] },
        { 0: [62, 8], 8: [69, 4], 12: [69, 2], 14: [71, 2] },
        { 0: [67, 6], 6: [69, 2], 8: [67, 4], 12: [64, 8] },
        { 0: [67, 6], 6: [69, 2], 8: [67, 4], 12: [64, 4] },
      ];
      const mel = melodies[bar];
      if (mel[s] !== undefined) {
        const [n, len] = mel[s];
        this._glock(time, n + 12, dur * len * 0.9, 0.055);
      }
      // shimmering chime accents
      const shimmer = [{ 10: 88 }, { 6: 86 }, { 2: 84, 12: 88 }, { 6: 89, 14: 84 }][bar];
      if (shimmer[s] !== undefined) this._chime(time, shimmer[s], dur * 6, 0.03);
      if (bar === 3 && s === 14) this._sleigh(time, 0.018, 2); // faint sleigh bells leading back to the loop
    }

    // Jingle Trivia Rush (~128 BPM): playful holiday countdown - sleigh-bell rhythm, punchy bass, bell melody
    _xmasJingleStep(step, time, dur) {
      const bar = Math.floor(step / 16);
      const s = step % 16;
      const prog = [
        { root: 36, chord: [64, 67, 72] }, // C
        { root: 36, chord: [64, 67, 72] }, // C
        { root: 41, chord: [65, 69, 72] }, // F
        { root: 43, chord: [62, 67, 71] }, // G
      ][bar];
      // bouncy beat: kick on 1 and 3, snare/clap on 2 and 4, extra kick pickup when rushing
      if (s === 0 || s === 8) this._kick(time, 0.6);
      if (this.speedUp && (s === 6 || s === 14)) this._kick(time, 0.32);
      if (s === 4 || s === 12) { this._snare(time, 0.16); this._clap(time, 0.1); }
      // crisp sleigh-bell rhythm on every eighth, sixteenths in the rush
      if (s % 2 === 0) this._sleigh(time, s % 4 === 0 ? 0.05 : 0.038, 2);
      else if (this.speedUp) this._sleigh(time, 0.022, 1);
      // punchy upbeat bass: root / octave bounce
      const bass = { 0: 0, 2: 12, 4: 0, 6: 7, 8: 0, 10: 12, 12: 7, 14: 12 };
      if (bass[s] !== undefined) {
        this._tone(midi(prog.root + bass[s]), time, dur * 1.5, { type: 'sawtooth', gain: 0.17, attack: 0.003, filter: 1100, filterTo: 350 });
      }
      // cheerful bell melody: "Jingle Bells" chorus, answered by a "Deck the Halls" run
      const melodies = [
        { 0: [76, 2], 2: [76, 2], 4: [76, 4], 8: [76, 2], 10: [76, 2], 12: [76, 4] },
        { 0: [76, 2], 2: [79, 2], 4: [72, 3], 7: [74, 1], 8: [76, 6], 14: [74, 2] },
        { 0: [79, 3], 3: [77, 1], 4: [76, 2], 6: [74, 2], 8: [72, 2], 10: [74, 2], 12: [76, 2], 14: [72, 2] },
        { 0: [74, 2], 2: [76, 2], 4: [77, 2], 6: [74, 2], 8: [76, 3], 11: [74, 1], 12: [74, 2], 14: [71, 2] },
      ];
      const mel = melodies[bar];
      if (mel[s] !== undefined) {
        const [n, len] = mel[s];
        const lift = this.speedUp && bar >= 2 ? 12 : 0;
        this._celesta(time, n + lift, dur * len * 0.9, 0.1);
      }
      // chord stabs on the off-beats keep the game-show bounce
      if (s === 6 || s === 14) this._chord(prog.chord, time, dur * 1.2, { type: 'square', gain: 0.03, filter: 2400 });
      // countdown fill at the end of the loop
      if (bar === 3 && s >= 13 && s % 2 === 1) this._snare(time, 0.06 + (s - 12) * 0.015);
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
  window.QuizAudio.PLAYABLE = PLAYABLE;
})();
