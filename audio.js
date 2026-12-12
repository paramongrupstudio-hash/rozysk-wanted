// Procedural Web Audio API Engine for РОЗЫСК (WANTED)
// Zero external audio dependencies — works offline & on GitHub Pages.
(function () {
  class UrbanAudioEngine {
    constructor(settings = null) {
      this.settings = settings;
      this.ctx = null;
      this.masterGain = null;
      this.sfxGain = null;
      this.ambientGain = null;
      this.rainGain = null;
      this.rainFilter = null;
      this.droneGain = null;
      this.droneOsc = null;
      this.droneOsc2 = null;
      this.noiseBuffer = null;
      this.unlocked = false;
      this.dripTimer = 0;
      this.heartbeatTimer = 0;
    }

    getPrefs() {
      const s = this.settings ? this.settings.data : null;
      return {
        muted: s ? Boolean(s.muted) : false,
        master: s ? Number(s.masterVol ?? 0.75) : 0.75,
        sfx: s ? Number(s.sfxVol ?? 0.85) : 0.85,
        ambient: s ? Number(s.ambientVol ?? 0.55) : 0.55
      };
    }

    init() {
      if (this.ctx) return true;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      try {
        this.ctx = new AC();
        this.masterGain = this.ctx.createGain();
        this.sfxGain = this.ctx.createGain();
        this.ambientGain = this.ctx.createGain();

        this.sfxGain.connect(this.masterGain);
        this.ambientGain.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);

        // Pre-bake 2s pink-ish noise buffer (reused for rain, footsteps, impacts, glass, explosions)
        const sr = this.ctx.sampleRate;
        const len = sr * 2;
        this.noiseBuffer = this.ctx.createBuffer(1, len, sr);
        const data = this.noiseBuffer.getChannelData(0);
        let b0 = 0, b1 = 0, b2 = 0;
        for (let i = 0; i < len; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.997 * b0 + white * 0.029;
          b1 = 0.985 * b1 + white * 0.032;
          b2 = 0.950 * b2 + white * 0.048;
          data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.14) * 1.4));
        }

        // Continuous Rain Bed
        const rainSrc = this.ctx.createBufferSource();
        rainSrc.buffer = this.noiseBuffer;
        rainSrc.loop = true;
        this.rainFilter = this.ctx.createBiquadFilter();
        this.rainFilter.type = "bandpass";
        this.rainFilter.frequency.value = 1150;
        this.rainFilter.Q.value = 0.7;
        this.rainGain = this.ctx.createGain();
        this.rainGain.gain.value = 0.0;
        rainSrc.connect(this.rainFilter);
        this.rainFilter.connect(this.rainGain);
        this.rainGain.connect(this.ambientGain);
        rainSrc.start();

        // Dark Urban Tension Drone (sub-bass + eerie fifth)
        this.droneGain = this.ctx.createGain();
        this.droneGain.gain.value = 0.0;
        const droneFilter = this.ctx.createBiquadFilter();
        droneFilter.type = "lowpass";
        droneFilter.frequency.value = 180;

        this.droneOsc = this.ctx.createOscillator();
        this.droneOsc.type = "sawtooth";
        this.droneOsc.frequency.value = 46;

        this.droneOsc2 = this.ctx.createOscillator();
        this.droneOsc2.type = "triangle";
        this.droneOsc2.frequency.value = 69.2;

        this.droneOsc.connect(droneFilter);
        this.droneOsc2.connect(droneFilter);
        droneFilter.connect(this.droneGain);
        this.droneGain.connect(this.ambientGain);
        this.droneOsc.start();
        this.droneOsc2.start();

        this.applyVolumes();
        return true;
      } catch {
        this.ctx = null;
        return false;
      }
    }

    unlock() {
      if (!this.init()) return;
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      this.unlocked = true;
      this.applyVolumes();
    }

    applyVolumes() {
      if (!this.ctx || !this.masterGain) return;
      const p = this.getPrefs();
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(p.muted ? 0 : p.master, now, 0.04);
      this.sfxGain.gain.setTargetAtTime(p.sfx, now, 0.04);
      this.ambientGain.gain.setTargetAtTime(p.ambient, now, 0.05);
    }

    updateAmbient(dt, { weather = "Дождь", wantedLevel = 0, inCombat = false, indoors = false, inMenu = false } = {}) {
      if (!this.ctx || this.ctx.state !== "running") return;
      const now = this.ctx.currentTime;
      const targetRain = inMenu ? 0.14 : weather === "Дождь" ? (indoors ? 0.08 : 0.22) : weather === "Туман" ? 0.05 : 0.025;
      const targetFreq = indoors ? 480 : weather === "Дождь" ? 1320 : 620;
      this.rainGain.gain.setTargetAtTime(targetRain, now, 0.25);
      this.rainFilter.frequency.setTargetAtTime(targetFreq, now, 0.25);

      const tension = inMenu ? 0.045 : Math.min(0.22, 0.03 + wantedLevel * 0.026 + (inCombat ? 0.085 : 0));
      this.droneGain.gain.setTargetAtTime(tension, now, 0.35);
      if (this.droneOsc) {
        this.droneOsc.frequency.setTargetAtTime(inCombat ? 55 : 46 + wantedLevel * 1.4, now, 0.4);
      }

      // Subtle rain puddle drip accents
      if (weather === "Дождь" && !indoors) {
        this.dripTimer -= dt;
        if (this.dripTimer <= 0) {
          this.dripTimer = 0.45 + Math.random() * 1.4;
          this._playTone(720 + Math.random() * 520, 420 + Math.random() * 200, 0.045, "sine", 0.028, this.ambientGain);
        }
      }

      // Heartbeat thump during high combat/wanted tension
      if (!inMenu && (inCombat || wantedLevel >= 4)) {
        this.heartbeatTimer -= dt;
        if (this.heartbeatTimer <= 0) {
          this.heartbeatTimer = inCombat ? 0.62 : 0.92;
          this._playTone(72, 34, 0.12, "sine", 0.14, this.ambientGain);
        }
      }
    }

    _ready() {
      if (!this.ctx) this.init();
      return Boolean(this.ctx && this.ctx.state === "running");
    }

    _playNoise(duration, filterType, freq, q, gainVal, dest = null) {
      if (!this._ready() || !this.noiseBuffer) return;
      const now = this.ctx.currentTime;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const flt = this.ctx.createBiquadFilter();
      flt.type = filterType;
      flt.frequency.setValueAtTime(freq, now);
      flt.Q.value = q;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(gainVal, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + duration);
      src.connect(flt);
      flt.connect(g);
      g.connect(dest || this.sfxGain);
      src.start(now, Math.random() * 0.8, duration + 0.02);
    }

    _playTone(freqStart, freqEnd, duration, type = "sine", gainVal = 0.18, dest = null, delay = 0) {
      if (!this._ready()) return;
      const now = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, now);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
      }
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(gainVal, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(g);
      g.connect(dest || this.sfxGain);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    playFootstep(surface = "asphalt", isSprint = false, isCrouch = false) {
      const vol = isSprint ? 0.19 : isCrouch ? 0.045 : 0.11;
      const jitter = 0.9 + Math.random() * 0.22;
      if (surface === "puddle") {
        this._playNoise(0.11, "bandpass", 1900 * jitter, 1.3, vol * 1.25);
        this._playTone(320 * jitter, 140, 0.06, "sine", vol * 0.45);
      } else if (surface === "glass") {
        this._playNoise(0.09, "highpass", 3400 * jitter, 1.8, vol * 1.3);
        this._playTone(2600 * jitter, 1400, 0.05, "triangle", vol * 0.45);
      } else if (surface === "metal") {
        this._playTone(240 * jitter, 120, 0.09, "triangle", vol * 0.9);
        this._playNoise(0.07, "bandpass", 1400 * jitter, 3.0, vol * 0.85);
      } else if (surface === "carpet") {
        this._playNoise(0.06, "lowpass", 420 * jitter, 0.8, vol * 0.55);
      } else {
        this._playNoise(0.065, "bandpass", 620 * jitter, 0.9, vol * 0.9);
        this._playTone(115 * jitter, 58, 0.055, "sine", vol * 0.55);
      }
    }

    playMeleeSwing(style = "shiv", comboStep = 1) {
      const pitch = comboStep === 3 ? 0.78 : comboStep === 2 ? 1.12 : 1.0;
      const heavy = style === "pipe" || style === "crowbar" || style === "machete";
      this._playNoise(heavy ? 0.16 : 0.10, "bandpass", (heavy ? 520 : 980) * pitch, 1.2, heavy ? 0.20 : 0.14);
      this._playTone((heavy ? 240 : 420) * pitch, (heavy ? 90 : 180) * pitch, heavy ? 0.13 : 0.08, "triangle", 0.09);
    }

    playMeleeHit(style = "shiv", isCrit = false, isBlocked = false) {
      if (isBlocked) {
        this._playTone(980, 420, 0.14, "square", 0.16);
        this._playNoise(0.11, "highpass", 2400, 2.2, 0.22);
        return;
      }
      const metal = style === "pipe" || style === "crowbar";
      const blade = style === "shiv" || style === "knife" || style === "machete";
      const boost = isCrit ? 1.35 : 1.0;
      this._playTone(metal ? 310 : 155, 45, 0.13, metal ? "triangle" : "sine", 0.24 * boost);
      if (metal) {
        this._playTone(840, 520, 0.16, "square", 0.10 * boost);
      } else if (blade) {
        this._playNoise(0.09, "highpass", 2600, 1.4, 0.22 * boost);
      } else {
        this._playNoise(0.10, "lowpass", 780, 1.0, 0.22 * boost);
      }
    }

    playParry() {
      this._playTone(1260, 740, 0.24, "triangle", 0.22);
      this._playTone(1880, 1320, 0.18, "sine", 0.14, null, 0.02);
      this._playNoise(0.12, "highpass", 3100, 2.5, 0.18);
    }

    playFinisher() {
      this._playTone(135, 36, 0.22, "sawtooth", 0.26);
      this._playNoise(0.14, "bandpass", 1500, 1.1, 0.24);
      this._playTone(540, 280, 0.16, "triangle", 0.11, null, 0.05);
    }

    playThrow(type = "brick") {
      const f = type === "knife" ? 1350 : 680;
      this._playNoise(0.11, "bandpass", f, 1.4, 0.14);
      this._playTone(f * 0.5, f * 0.25, 0.09, "sine", 0.07);
    }

    playImpact(type = "brick") {
      if (type === "bottle" || type === "glass") {
        this._playNoise(0.24, "highpass", 2900, 1.2, 0.26);
        this._playTone(2900, 1100, 0.12, "triangle", 0.14);
        this._playTone(3700, 1800, 0.09, "sine", 0.10, null, 0.04);
      } else if (type === "grenade") {
        this._playTone(120, 26, 0.45, "sawtooth", 0.36);
        this._playNoise(0.48, "lowpass", 650, 0.7, 0.38);
      } else if (type === "knife") {
        this._playNoise(0.08, "highpass", 2200, 1.6, 0.18);
        this._playTone(460, 180, 0.07, "triangle", 0.12);
      } else {
        this._playTone(150, 52, 0.14, "sine", 0.24);
        this._playNoise(0.12, "lowpass", 680, 1.0, 0.18);
      }
    }

    playLampBreak() {
      this._playTone(1800, 320, 0.08, "sawtooth", 0.18);
      this.playImpact("bottle");
    }

    playTrap(action = "arm") {
      if (action === "arm") {
        this._playTone(420, 620, 0.08, "triangle", 0.12);
      } else if (action === "noise_can") {
        this._playTone(1150, 740, 0.18, "square", 0.16);
        this._playTone(1480, 920, 0.14, "triangle", 0.14, null, 0.06);
      } else {
        this._playTone(220, 58, 0.18, "sawtooth", 0.26);
        this._playNoise(0.16, "bandpass", 1200, 1.2, 0.24);
      }
    }

    playGunshot(kind = "pistol") {
      if (kind === "sniper") {
        this._playTone(240, 38, 0.28, "sawtooth", 0.30);
        this._playNoise(0.24, "bandpass", 1450, 0.8, 0.32);
      } else if (kind === "rifle") {
        this._playTone(180, 48, 0.15, "sawtooth", 0.22);
        this._playNoise(0.14, "bandpass", 1200, 1.0, 0.24);
      } else {
        this._playTone(210, 64, 0.11, "triangle", 0.18);
        this._playNoise(0.10, "bandpass", 1600, 1.1, 0.20);
      }
    }

    playAlert(level = 1) {
      if (level >= 2) {
        this._playTone(440, 660, 0.12, "sawtooth", 0.15);
        this._playTone(660, 580, 0.16, "sawtooth", 0.13, null, 0.11);
      } else {
        this._playTone(340, 460, 0.10, "triangle", 0.10);
      }
    }

    playInteract(kind = "ui") {
      if (kind === "lockpick") {
        this._playTone(1420, 1780, 0.05, "triangle", 0.11);
        this._playTone(980, 1240, 0.06, "sine", 0.09, null, 0.06);
      } else if (kind === "hack") {
        this._playTone(680, 920, 0.06, "square", 0.08);
        this._playTone(920, 1240, 0.07, "square", 0.08, null, 0.07);
      } else if (kind === "repair") {
        this._playTone(540, 820, 0.09, "triangle", 0.13);
        this._playNoise(0.08, "bandpass", 2200, 2.0, 0.12);
      } else if (kind === "levelup" || kind === "success") {
        this._playTone(392, 392, 0.11, "triangle", 0.13);
        this._playTone(494, 494, 0.12, "triangle", 0.13, null, 0.09);
        this._playTone(587, 587, 0.18, "triangle", 0.15, null, 0.18);
      } else if (kind === "fail") {
        this._playTone(240, 150, 0.16, "sawtooth", 0.14);
      } else if (kind === "door") {
        this._playTone(180, 110, 0.14, "sine", 0.11);
      } else {
        this._playTone(520, 620, 0.045, "sine", 0.07);
      }
    }
  }

  window.UrbanAudioEngine = UrbanAudioEngine;
})();
