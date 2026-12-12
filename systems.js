// Modular Gameplay & UI Subsystems for РОЗЫСК (WANTED)
// Settings, Key Rebinding, Colorblind Palettes, Skill Tree, Faction Reputation,
// Pooled Particles & Floating Text, Run Statistics/Records, Gamepad Adapter, Tutorial.
(function () {
  // =========================================================
  // 1. SETTINGS MANAGER (Audio, Zoom, Graphics, Colorblind, Keybinds, Touch)
  // =========================================================
  class SettingsManager {
    static STORAGE_KEY = "rozysk_wanted_settings_v2";
    static DEFAULT_BINDS = {
      melee: "Space",
      block: "KeyF",
      throwItem: "KeyQ",
      interact: "KeyE",
      trap: "KeyG",
      crouch: "KeyC",
      sprint: "ShiftLeft"
    };
    static BIND_LABELS = {
      melee: "Ближний бой / Комбо",
      block: "Блок / Парирование (+ Shift+Space)",
      throwItem: "Бросок (кирпич / бутылка / нож)",
      interact: "Взаимодействие / Добивание / Тело",
      trap: "Установить ловушку",
      crouch: "Скрытность (присед)",
      sprint: "Бег (спринт)"
    };
    static COLOR_PALETTES = {
      none: {
        hpHigh: "#b5422a", hpMid: "#c97a32", hpLow: "#d9452b", hpTrail: "#d4be68",
        alert: "#e0603c", susp: "#d4be68", stealth: "#669c70", enemyDot: "#c75030",
        laser: "rgba(218, 62, 42, 0.85)", searchZone: "rgba(212, 190, 104, 0.55)"
      },
      protanopia: {
        hpHigh: "#3b82c4", hpMid: "#d9b343", hpLow: "#e8d264", hpTrail: "#f0f4f8",
        alert: "#f0c846", susp: "#64a8e0", stealth: "#4b8ec2", enemyDot: "#f0c846",
        laser: "rgba(240, 200, 70, 0.90)", searchZone: "rgba(100, 168, 224, 0.65)"
      },
      deuteranopia: {
        hpHigh: "#4888d4", hpMid: "#e0b038", hpLow: "#f0d058", hpTrail: "#f4f6f8",
        alert: "#f0bc42", susp: "#5ca2e6", stealth: "#4f94d4", enemyDot: "#f0bc42",
        laser: "rgba(240, 188, 66, 0.90)", searchZone: "rgba(92, 162, 230, 0.65)"
      },
      high_contrast: {
        hpHigh: "#ff5a36", hpMid: "#ffd147", hpLow: "#ff2e2e", hpTrail: "#ffffff",
        alert: "#ff4824", susp: "#ffe047", stealth: "#4ee07a", enemyDot: "#ff4824",
        laser: "rgba(255, 64, 36, 0.95)", searchZone: "rgba(255, 224, 71, 0.78)"
      }
    };

    constructor() {
      this.data = this.getDefaults();
      this.load();
      this.applyBodyClass();
    }

    getDefaults() {
      return {
        masterVol: 0.75,
        sfxVol: 0.85,
        ambientVol: 0.55,
        muted: false,
        zoomSensitivity: 1.0,
        screenShake: true,
        dynamicShadows: true,
        rainReflections: true,
        colorblindMode: "none",
        touchControls: "auto",
        tutorialDone: false,
        keybinds: { ...SettingsManager.DEFAULT_BINDS }
      };
    }

    load() {
      try {
        const raw = localStorage.getItem(SettingsManager.STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        this.data = {
          ...this.getDefaults(),
          ...parsed,
          keybinds: { ...SettingsManager.DEFAULT_BINDS, ...(parsed.keybinds || {}) }
        };
      } catch {}
    }

    save() {
      try {
        localStorage.setItem(SettingsManager.STORAGE_KEY, JSON.stringify(this.data));
      } catch {}
      this.applyBodyClass();
    }

    resetBinds() {
      this.data.keybinds = { ...SettingsManager.DEFAULT_BINDS };
      this.save();
    }

    getBind(action) {
      return this.data.keybinds[action] || SettingsManager.DEFAULT_BINDS[action];
    }

    setBind(action, code) {
      if (!code || code === "Escape") return false;
      this.data.keybinds[action] = code;
      this.save();
      return true;
    }

    static formatCode(code) {
      if (!code) return "—";
      if (code === "Space") return "Space";
      if (code.startsWith("Key")) return code.slice(3);
      if (code.startsWith("Digit")) return code.slice(5);
      if (code === "ShiftLeft" || code === "ShiftRight") return "Shift";
      if (code === "ControlLeft" || code === "ControlRight") return "Ctrl";
      return code;
    }

    getPalette() {
      return SettingsManager.COLOR_PALETTES[this.data.colorblindMode] || SettingsManager.COLOR_PALETTES.none;
    }

    applyBodyClass() {
      if (!document.body) return;
      document.body.classList.remove("cb-protanopia", "cb-deuteranopia", "cb-high-contrast");
      if (this.data.colorblindMode === "protanopia") document.body.classList.add("cb-protanopia");
      else if (this.data.colorblindMode === "deuteranopia") document.body.classList.add("cb-deuteranopia");
      else if (this.data.colorblindMode === "high_contrast") document.body.classList.add("cb-high-contrast");
    }

    shouldShowTouchControls() {
      if (this.data.touchControls === "on") return true;
      if (this.data.touchControls === "off") return false;
      return Boolean(("ontouchstart" in window) || (navigator.maxTouchPoints > 0 && window.innerWidth <= 1024));
    }
  }

  // =========================================================
  // 2. MELEE & STEALTH SKILL TREE (3 Branches x 3 Tiers = 9 Perks)
  // =========================================================
  class SkillTreeManager {
    static BRANCHES = [
      {
        id: "shadow", name: "ТЕНЬ", subtitle: "Скрытные добивания и тишина", color: "#5e8f6b",
        perks: [
          { id: "shadow_step", tier: 1, name: "Бесшумный шаг", desc: "-25% шума шагов на любых поверхностях.", req: null },
          { id: "finisher_master", tier: 2, name: "Мастер добиваний", desc: "+40% урон из скрытности, тихое добивание [E] снимает стресс и лечит +10 HP.", req: "shadow_step" },
          { id: "ghost_walker", tier: 3, name: "Призрак ночи", desc: "+28% скорость в приседе; в темноте враги видят вас на 60% хуже.", req: "finisher_master" }
        ]
      },
      {
        id: "brawler", name: "ГРОМИЛА", subtitle: "Урон, комбо, блок и оглушение", color: "#b55a36",
        perks: [
          { id: "heavy_blow", tier: 1, name: "Тяжёлый удар", desc: "+20% урон ближнего боя и +0.25с длительность оглушения.", req: null },
          { id: "iron_parry", tier: 2, name: "Железный блок", desc: "Шире окно парирования и +55% урон контрудара.", req: "heavy_blow" },
          { id: "shield_breaker", tier: 3, name: "Сокрушитель", desc: "3-й удар комбо бьёт на 360° и пробивает щиты Щитовиков!", req: "iron_parry" }
        ]
      },
      {
        id: "tactician", name: "ТАКТИК", subtitle: "Метание, ловушки и ремонт", color: "#b8a352",
        perks: [
          { id: "deadeye_throw", tier: 1, name: "Меткий бросок", desc: "+35% дальность и урон метательного оружия [Q].", req: null },
          { id: "sapper", tier: 2, name: "Сапёр-подпольщик", desc: "+50% урон и радиус ловушек и гранат.", req: "deadeye_throw" },
          { id: "craftsman", tier: 3, name: "Бережливый мастер", desc: "-45% износ оружия и ремонт восстанавливает 100% прочности.", req: "sapper" }
        ]
      }
    ];

    constructor() {
      this.points = 1; // 1 starter SP so player can try the Skill Tree immediately
      this.unlocked = new Set();
    }

    has(id) { return this.unlocked.has(id); }

    canUnlock(perk) {
      if (this.unlocked.has(perk.id)) return false;
      if (this.points < 1) return false;
      if (perk.req && !this.unlocked.has(perk.req)) return false;
      return true;
    }

    unlock(perkId) {
      for (const b of SkillTreeManager.BRANCHES) {
        const pk = b.perks.find(p => p.id === perkId);
        if (pk && this.canUnlock(pk)) {
          this.points -= 1;
          this.unlocked.add(pk.id);
          return pk;
        }
      }
      return null;
    }

    addPoint(n = 1) { this.points += n; }

    toDict() { return { points: this.points, unlocked: Array.from(this.unlocked) }; }
    fromDict(d) {
      this.points = Number(d?.points ?? 1);
      this.unlocked = new Set(Array.isArray(d?.unlocked) ? d.unlocked : []);
    }
  }

  // =========================================================
  // 3. FACTION REPUTATION SYSTEM (Underground, Smugglers, Precinct)
  // =========================================================
  class FactionReputationManager {
    static FACTIONS = [
      { id: "underground", name: "Подполье", desc: "Хакеры, информаторы и местные жители. Дают бонус ко взлому и финал Сопротивления." },
      { id: "smugglers", name: "Контрабандисты", desc: "Чёрный рынок и порт. Снижают цены (до -35%) и упрощают побег из страны." },
      { id: "precinct", name: "Продажный отдел", desc: "Коррумпированные копы. Снижают агрессию патрулей и открывают сделку со следствием." }
    ];

    constructor() {
      this.rep = { underground: 10, smugglers: 5, precinct: -10 };
    }

    get(id) { return this.rep[id] ?? 0; }

    add(id, delta, notifyFn = null) {
      if (!(id in this.rep)) return;
      this.rep[id] = Math.max(-100, Math.min(100, this.rep[id] + delta));
      const f = FactionReputationManager.FACTIONS.find(x => x.id === id);
      if (notifyFn && f && delta !== 0) {
        notifyFn(`Репутация (${f.name}): ${delta > 0 ? "+" : ""}${delta} (итого ${this.rep[id]})`, delta > 0 ? "success" : "warning");
      }
    }

    getStandingLabel(val) {
      if (val >= 55) return "Союзники";
      if (val >= 20) return "Лояльны";
      if (val > -20) return "Нейтральны";
      if (val > -55) return "Недоверие";
      return "Вражда";
    }

    getMarketDiscountMult() {
      const r = this.get("smugglers");
      return Math.max(0.65, Math.min(1.25, 1.0 - r * 0.0045));
    }

    getPatrolSuspicionMult() {
      const r = this.get("precinct");
      return Math.max(0.68, Math.min(1.25, 1.0 - r * 0.004));
    }

    getHackBonus() {
      return Math.max(0, this.get("underground") * 0.0025);
    }

    toDict() { return { ...this.rep }; }
    fromDict(d) {
      this.rep = {
        underground: Number(d?.underground ?? 10),
        smugglers: Number(d?.smugglers ?? 5),
        precinct: Number(d?.precinct ?? -10)
      };
    }
  }

  // =========================================================
  // 4. RUN STATISTICS & PERSONAL RECORDS
  // =========================================================
  class RunStatsManager {
    static RECORDS_KEY = "rozysk_wanted_records_v1";

    constructor() {
      this.reset();
    }

    reset() {
      this.stats = {
        kills: 0,
        stealthFinishers: 0,
        parries: 0,
        comboFinishers: 0,
        thrownHits: 0,
        trapsTriggered: 0,
        bodiesHidden: 0,
        lampsSmashed: 0,
        distanceM: 0,
        elapsedSec: 0,
        peakWanted: 1
      };
    }

    add(key, val = 1) {
      if (key in this.stats) this.stats[key] += val;
    }

    updatePeakWanted(lvl) {
      if (lvl > this.stats.peakWanted) this.stats.peakWanted = lvl;
    }

    getRecords() {
      try {
        const raw = localStorage.getItem(RunStatsManager.RECORDS_KEY);
        return raw ? JSON.parse(raw) : [];
      } catch { return []; }
    }

    saveRunRecord({ won, title, day, money }) {
      const rec = {
        date: new Date().toLocaleDateString("ru-RU"),
        won: Boolean(won),
        title,
        day,
        money,
        elapsedSec: Math.round(this.stats.elapsedSec),
        kills: this.stats.kills,
        stealthFinishers: this.stats.stealthFinishers,
        parries: this.stats.parries,
        bodiesHidden: this.stats.bodiesHidden,
        score: Math.round(
          (won ? 2500 : 250) +
          this.stats.stealthFinishers * 180 +
          this.stats.parries * 140 +
          this.stats.kills * 75 +
          this.stats.bodiesHidden * 90 +
          this.stats.trapsTriggered * 85 +
          money * 0.5 +
          day * 120
        )
      };
      const all = this.getRecords();
      all.push(rec);
      all.sort((a, b) => b.score - a.score);
      try {
        localStorage.setItem(RunStatsManager.RECORDS_KEY, JSON.stringify(all.slice(0, 12)));
      } catch {}
      return rec;
    }

    static formatDuration(sec) {
      const m = Math.floor(sec / 60);
      const s = Math.floor(sec % 60);
      return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }

    toDict() { return { ...this.stats }; }
    fromDict(d) {
      this.reset();
      if (d) Object.assign(this.stats, d);
    }
  }

  // =========================================================
  // 5. OBJECT POOLS (Zero-GC Particles & Floating Combat Text)
  // =========================================================
  class ParticlePool {
    constructor(capacity = 260) {
      this.capacity = capacity;
      this.pool = Array.from({ length: capacity }, () => ({
        active: false, kind: "spark", x: 0, y: 0, z: 0,
        vx: 0, vy: 0, vz: 0, gravity: 0, size: 2,
        color: "#b8a352", life: 0, maxLife: 0.4, drag: 0.94
      }));
      this.cursor = 0;
    }

    clear() {
      for (let i = 0; i < this.capacity; i++) this.pool[i].active = false;
    }

    spawn(kind, x, y, z, vx, vy, vz, color, life = 0.45, size = 2.4, gravity = 3.2) {
      const p = this.pool[this.cursor];
      this.cursor = (this.cursor + 1) % this.capacity;
      p.active = true;
      p.kind = kind;
      p.x = x; p.y = y; p.z = z;
      p.vx = vx; p.vy = vy; p.vz = vz;
      p.color = color;
      p.life = life; p.maxLife = life;
      p.size = size;
      p.gravity = gravity;
      p.drag = kind === "smoke" ? 0.91 : kind === "ripple" ? 1.0 : 0.94;
      return p;
    }

    burst(kind, x, y, z, count, color, speed = 95) {
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = speed * (0.35 + Math.random() * 0.85);
        const vz = kind === "smoke" ? 0.7 + Math.random() * 0.6 : 1.1 + Math.random() * 1.9;
        const life = kind === "blood" ? 0.42 + Math.random() * 0.32 : kind === "smoke" ? 0.65 + Math.random() * 0.45 : 0.25 + Math.random() * 0.28;
        const sz = kind === "smoke" ? 5 + Math.random() * 6 : kind === "glass" ? 2.4 + Math.random() * 2.2 : 1.8 + Math.random() * 2.0;
        this.spawn(kind, x, y, z, Math.cos(a) * sp, Math.sin(a) * sp, vz, color, life, sz, kind === "smoke" ? -0.35 : 4.2);
      }
    }

    update(dt) {
      for (let i = 0; i < this.capacity; i++) {
        const p = this.pool[i];
        if (!p.active) continue;
        p.life -= dt;
        if (p.life <= 0) { p.active = false; continue; }
        if (p.kind === "ripple") continue;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vz -= p.gravity * dt;
        p.z += p.vz * dt;
        if (p.z < 0.02) {
          p.z = 0.02;
          p.vz *= -0.22;
          p.vx *= 0.55;
          p.vy *= 0.55;
        }
        p.vx *= p.drag;
        p.vy *= p.drag;
      }
    }

    render(ctx, proj, bounds) {
      for (let i = 0; i < this.capacity; i++) {
        const p = this.pool[i];
        if (!p.active) continue;
        const pt = proj.worldToIso(p.x, p.y, p.z);
        if (pt.x < bounds.minX - 40 || pt.x > bounds.maxX + 40 || pt.y < bounds.minY - 40 || pt.y > bounds.maxY + 40) continue;
        const a = Math.max(0, Math.min(1, p.life / p.maxLife));
        ctx.save();
        ctx.globalAlpha = p.kind === "smoke" ? a * 0.42 : a;
        if (p.kind === "ripple") {
          const r = p.size * (1.2 + (1 - a) * 2.6);
          ctx.strokeStyle = p.color;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.ellipse(pt.x, pt.y, r, r * 0.5, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else if (p.kind === "spark") {
          ctx.strokeStyle = p.color;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(pt.x, pt.y);
          ctx.lineTo(pt.x - p.vx * 0.035, pt.y - p.vy * 0.018 + p.vz * 2.2);
          ctx.stroke();
        } else if (p.kind === "glass") {
          ctx.fillStyle = p.color;
          ctx.translate(pt.x, pt.y);
          ctx.rotate(p.life * 10);
          ctx.fillRect(-p.size * 0.6, -p.size * 0.4, p.size * 1.2, p.size * 0.8);
        } else if (p.kind === "smoke") {
          ctx.fillStyle = p.color;
          const r = p.size * (1 + (1 - a) * 1.4);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, p.size, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }
  }

  class FloatingTextPool {
    constructor(capacity = 48) {
      this.capacity = capacity;
      this.pool = Array.from({ length: capacity }, () => ({
        active: false, x: 0, y: 0, z: 0, text: "", color: "#e36847", life: 0, maxLife: 0.9
      }));
      this.cursor = 0;
    }

    clear() {
      for (let i = 0; i < this.capacity; i++) this.pool[i].active = false;
    }

    spawn(x, y, z, text, color = "#e36847", duration = 0.9) {
      const f = this.pool[this.cursor];
      this.cursor = (this.cursor + 1) % this.capacity;
      f.active = true;
      f.x = x; f.y = y; f.z = z;
      f.text = text;
      f.color = color;
      f.life = duration;
      f.maxLife = duration;
      return f;
    }

    getActiveList() {
      const out = [];
      for (let i = 0; i < this.capacity; i++) {
        if (this.pool[i].active) out.push(this.pool[i]);
      }
      return out;
    }

    update(dt) {
      for (let i = 0; i < this.capacity; i++) {
        const f = this.pool[i];
        if (!f.active) continue;
        f.life -= dt;
        f.z += dt * 0.72;
        if (f.life <= 0) f.active = false;
      }
    }

    render(ctx, proj, bounds) {
      ctx.font = "bold 11px sans-serif";
      ctx.textAlign = "center";
      for (let i = 0; i < this.capacity; i++) {
        const ft = this.pool[i];
        if (!ft.active) continue;
        const pt = proj.worldToIso(ft.x, ft.y, ft.z);
        if (pt.x < bounds.minX - 60 || pt.x > bounds.maxX + 60 || pt.y < bounds.minY - 60 || pt.y > bounds.maxY + 60) continue;
        const a = Math.max(0, Math.min(1, ft.life / ft.maxLife));
        ctx.save();
        ctx.globalAlpha = a;
        ctx.fillStyle = "rgba(8, 10, 13, 0.9)";
        ctx.fillText(ft.text, pt.x + 1, pt.y + 1);
        ctx.fillStyle = ft.color;
        ctx.fillText(ft.text, pt.x, pt.y);
        ctx.restore();
      }
    }
  }

  // =========================================================
  // 6. GAMEPAD INPUT ADAPTER (Standard Controller Mapping)
  // =========================================================
  class GamepadInputAdapter {
    constructor() {
      this.prevButtons = [];
      this.moveX = 0;
      this.moveY = 0;
      this.aimX = 0;
      this.aimY = 0;
      this.connected = false;
    }

    poll(game) {
      if (!navigator.getGamepads) return;
      const pads = navigator.getGamepads();
      let gp = null;
      for (let i = 0; i < pads.length; i++) {
        if (pads[i] && pads[i].connected) { gp = pads[i]; break; }
      }
      if (!gp) {
        this.connected = false;
        this.moveX = 0; this.moveY = 0; this.aimX = 0; this.aimY = 0;
        return;
      }
      this.connected = true;
      const dz = v => (Math.abs(v) > 0.22 ? v : 0);
      this.moveX = dz(gp.axes[0] || 0);
      this.moveY = dz(gp.axes[1] || 0);
      this.aimX = dz(gp.axes[2] || 0);
      this.aimY = dz(gp.axes[3] || 0);

      const pressed = idx => Boolean(gp.buttons[idx] && gp.buttons[idx].pressed);
      const justPressed = idx => pressed(idx) && !this.prevButtons[idx];

      if (!game.inMainMenu && !game.isGameOver) {
        if (justPressed(9)) { // Start -> Pause
          if (game.activeModal) game.closeModal();
          else game.openModal("pause");
        }
        if (!game.activeModal && !game.isPaused) {
          if (justPressed(2) || justPressed(7)) game.playerMeleeAttack(); // X or RT
          if (justPressed(1) || justPressed(6)) game.triggerBlock(); // B or LT
          if (justPressed(5)) game.playerThrowActive(); // RB
          if (justPressed(0)) game.interactNearest(); // A
          if (justPressed(3)) game.placeActiveTrap(); // Y
          if (pressed(4)) game.gamepadCrouch = true; else game.gamepadCrouch = false; // LB
          if (pressed(10)) game.gamepadSprint = true; else game.gamepadSprint = false; // L3
        }
      }
      this.prevButtons = gp.buttons.map(b => Boolean(b && b.pressed));
    }
  }

  // =========================================================
  // 7. FIRST-LAUNCH INTERACTIVE TUTORIAL MANAGER
  // =========================================================
  class TutorialManager {
    static STEPS = [
      {
        id: "move",
        title: "ШАГ 1/4 · ПЕРЕДВИЖЕНИЕ И КАМЕРА",
        text: "Двигайтесь клавишами WASD / Стрелки (или ПКМ по тайлу). Колесо мыши или +/- меняет зум изометрии."
      },
      {
        id: "combat",
        title: "ШАГ 2/4 · БЛИЖНИЙ БОЙ, КОМБО И БЛОК",
        text: "Нажмите Space (до 3 ударов в комбо!). Зажмите Shift+Space или F — Блок и Парирование (контрудар с оглушением)."
      },
      {
        id: "stealth",
        title: "ШАГ 3/4 · МЕТАНИЕ, ДОБИВАНИЕ И ФОНАРИ",
        text: "Q — бросок бутылки/кирпича (приманка или разбить фонарь). E рядом с оглушённым врагом — Тихое добивание; G — ловушка."
      },
      {
        id: "menus",
        title: "ШАГ 4/4 · ИНВЕНТАРЬ, КРАФТ И ДЕРЕВО НАВЫКОВ",
        text: "I — инвентарь и ремонт оружия, K — крафт, J — задания, Дерево навыков (1 очко уже доступно!) и фракции."
      }
    ];

    constructor(settings) {
      this.settings = settings;
      this.active = false;
      this.stepIdx = 0;
    }

    start(force = false) {
      if (!force && this.settings.data.tutorialDone) {
        this.active = false;
        this.render();
        return;
      }
      this.active = true;
      this.stepIdx = 0;
      this.render();
    }

    notifyAction(stepId) {
      if (!this.active) return;
      const cur = TutorialManager.STEPS[this.stepIdx];
      if (cur && cur.id === stepId) this.next();
    }

    next() {
      if (!this.active) return;
      this.stepIdx++;
      if (this.stepIdx >= TutorialManager.STEPS.length) {
        this.complete();
      } else {
        this.render();
      }
    }

    complete() {
      this.active = false;
      this.settings.data.tutorialDone = true;
      this.settings.save();
      this.render();
    }

    render() {
      const box = document.getElementById("tutorial-overlay");
      if (!box) return;
      if (!this.active) {
        box.style.display = "none";
        return;
      }
      const st = TutorialManager.STEPS[this.stepIdx];
      box.style.display = "block";
      box.innerHTML = `
        <div class="tut-head">
          <span class="tut-title">${st.title}</span>
          <button class="tut-skip" onclick="window.game.tutorial.complete()">Пропустить ×</button>
        </div>
        <div class="tut-text">${st.text}</div>
        <div class="tut-actions">
          <button class="btn btn-accent" onclick="window.game.tutorial.next()">${this.stepIdx < TutorialManager.STEPS.length - 1 ? "Далее →" : "Понятно, начать"}</button>
        </div>`;
    }
  }

  window.SettingsManager = SettingsManager;
  window.SkillTreeManager = SkillTreeManager;
  window.FactionReputationManager = FactionReputationManager;
  window.RunStatsManager = RunStatsManager;
  window.ParticlePool = ParticlePool;
  window.FloatingTextPool = FloatingTextPool;
  window.GamepadInputAdapter = GamepadInputAdapter;
  window.TutorialManager = TutorialManager;
})();
