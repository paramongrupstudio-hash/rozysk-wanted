"use strict";

// =========================================================
// UTILITY HELPERS (Math, Geometry, Line-of-Sight Raycast)
// =========================================================
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dist = (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1);
const wrapAngle = (a) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
const lerpAngle = (a, b, t) => a + wrapAngle(b - a) * clamp(t, 0, 1);
const randRange = (a, b) => a + Math.random() * (b - a);
const randInt = (a, b) => Math.floor(randRange(a, b + 1));

function segmentIntersectsRect(x1, y1, x2, y2, r) {
  let t0 = 0, t1 = 1;
  const dx = x2 - x1, dy = y2 - y1;
  const checks = [
    [-dx, x1 - r.x],
    [dx, r.x + r.w - x1],
    [-dy, y1 - r.y],
    [dy, r.y + r.h - y1]
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

function circleRectResolve(cx, cy, radius, r) {
  const closestX = clamp(cx, r.x, r.x + r.w);
  const closestY = clamp(cy, r.y, r.y + r.h);
  const dx = cx - closestX;
  const dy = cy - closestY;
  const d2 = dx * dx + dy * dy;
  if (d2 >= radius * radius) return { x: cx, y: cy, hit: false };
  const d = Math.sqrt(d2) || 0.001;
  const overlap = radius - d;
  return { x: cx + (dx / d) * overlap, y: cy + (dy / d) * overlap, hit: true };
}

// =========================================================
// CORE DATA CLASSES (ItemData, ItemInstance, InventorySlot)
// =========================================================
class ItemData {
  constructor(raw) {
    this.id = raw.id;
    this.name = raw.name;
    this.description = raw.description || "";
    this.category = raw.category || "Food";
    this.equip_slot = raw.equip_slot || "";
    this.weight = Number(raw.weight ?? 0.1);
    this.price = Number(raw.price ?? 10);
    this.rarity = raw.rarity || "Common";
    this.stackable = Boolean(raw.stackable);
    this.max_stack = Number(raw.max_stack ?? 1);
    this.max_durability = Number(raw.durability ?? 100);
    this.effects = raw.effects ? { ...raw.effects } : {};
    this.modifiers = raw.modifiers ? { ...raw.modifiers } : {};
  }
  getRarityColor() {
    switch (this.rarity) {
      case "Uncommon": return "#669c70";
      case "Rare": return "#6a95bd";
      case "Epic": return "#c96f44";
      case "Legendary": return "#d4be68";
      default: return "#b8bcc0";
    }
  }
  isEquippable() { return Boolean(this.equip_slot); }
  isConsumable() {
    return ["Food", "Drink", "Medicine"].includes(this.category) ||
      this.effects.money || this.effects.jam_cameras;
  }
}

class ItemInstance {
  constructor(data, quantity = 1, durability = -1) {
    this.data = data;
    this.quantity = Math.max(1, quantity);
    this.durability = durability < 0 ? (data ? data.max_durability : 100) : durability;
  }
  getTotalWeight() { return this.data ? this.data.weight * this.quantity : 0; }
  canStackWith(other) {
    return this.data && other && other.data &&
      this.data.stackable && this.data.id === other.data.id &&
      this.quantity < this.data.max_stack;
  }
  clone(qty = -1) { return new ItemInstance(this.data, qty < 0 ? this.quantity : qty, this.durability); }
  toDict() { return { item_id: this.data.id, quantity: this.quantity, durability: this.durability }; }
  static fromDict(d, db) {
    const data = db.items.get(d.item_id);
    return data ? new ItemInstance(data, d.quantity, d.durability) : null;
  }
}

class InventorySlot {
  constructor(index, item = null) {
    this.index = index;
    this.item = item;
  }
  isEmpty() { return !this.item || !this.item.data || this.item.quantity <= 0; }
  clear() { this.item = null; }
  getWeight() { return this.isEmpty() ? 0 : this.item.getTotalWeight(); }
  toDict() { return this.isEmpty() ? null : this.item.toDict(); }
}

// =========================================================
// INVENTORY & EQUIPMENT COMPONENTS
// =========================================================
class InventoryComponent {
  constructor(baseSlots = 16, baseMaxWeight = 18.0) {
    this.baseSlots = baseSlots;
    this.baseMaxWeight = baseMaxWeight;
    this.bonusSlots = 0;
    this.bonusWeight = 0;
    this.slots = [];
    this.ensureCapacity();
  }
  getMaxSlots() { return this.baseSlots + this.bonusSlots; }
  getMaxWeight() { return this.baseMaxWeight + this.bonusWeight; }
  ensureCapacity() {
    const target = this.getMaxSlots();
    while (this.slots.length < target) this.slots.push(new InventorySlot(this.slots.length));
    while (this.slots.length > target && this.slots[this.slots.length - 1].isEmpty()) this.slots.pop();
  }
  setBonuses(extraSlots, extraWeight) {
    this.bonusSlots = extraSlots;
    this.bonusWeight = extraWeight;
    this.ensureCapacity();
  }
  getCurrentWeight() { return this.slots.reduce((s, sl) => s + sl.getWeight(), 0); }
  isOverencumbered() { return this.getCurrentWeight() > this.getMaxWeight(); }
  addItem(inst) {
    if (!inst || !inst.data || inst.quantity <= 0) return false;
    this.ensureCapacity();
    if (inst.data.stackable) {
      for (const sl of this.slots) {
        if (!sl.isEmpty() && sl.item.canStackWith(inst)) {
          const add = Math.min(sl.item.data.max_stack - sl.item.quantity, inst.quantity);
          sl.item.quantity += add;
          inst.quantity -= add;
          if (inst.quantity <= 0) return true;
        }
      }
    }
    for (const sl of this.slots) {
      if (sl.isEmpty()) {
        const take = inst.data.stackable ? Math.min(inst.quantity, inst.data.max_stack) : inst.quantity;
        sl.item = inst.clone(take);
        inst.quantity -= take;
        if (inst.quantity <= 0) return true;
      }
    }
    return inst.quantity <= 0;
  }
  addItemById(db, itemId, qty = 1) {
    const data = db.items.get(itemId);
    return data ? this.addItem(new ItemInstance(data, qty)) : false;
  }
  removeItemAt(idx, qty = 1) {
    if (idx < 0 || idx >= this.slots.length) return null;
    const sl = this.slots[idx];
    if (sl.isEmpty()) return null;
    const take = Math.min(qty, sl.item.quantity);
    const removed = sl.item.clone(take);
    sl.item.quantity -= take;
    if (sl.item.quantity <= 0) sl.clear();
    return removed;
  }
  countItem(itemId) {
    let t = 0;
    for (const sl of this.slots) if (!sl.isEmpty() && sl.item.data.id === itemId) t += sl.item.quantity;
    return t;
  }
  countCategory(cat) {
    let t = 0;
    for (const sl of this.slots) if (!sl.isEmpty() && sl.item.data.category === cat) t += sl.item.quantity;
    return t;
  }
  hasItem(itemId, qty = 1) { return this.countItem(itemId) >= qty; }
  removeItemById(itemId, qty = 1) {
    if (!this.hasItem(itemId, qty)) return false;
    let rem = qty;
    for (const sl of this.slots) {
      if (!sl.isEmpty() && sl.item.data.id === itemId) {
        const take = Math.min(rem, sl.item.quantity);
        sl.item.quantity -= take;
        rem -= take;
        if (sl.item.quantity <= 0) sl.clear();
        if (rem <= 0) break;
      }
    }
    return true;
  }
  getFilteredSlots(cat = "All", search = "") {
    const q = search.trim().toLowerCase();
    return this.slots.filter(sl => {
      if (sl.isEmpty()) return false;
      if (cat !== "All" && sl.item.data.category !== cat) return false;
      if (q && !sl.item.data.name.toLowerCase().includes(q) && !sl.item.data.description.toLowerCase().includes(q)) return false;
      return true;
    });
  }
  sort(mode = "category") {
    const items = [];
    for (const sl of this.slots) { if (!sl.isEmpty()) items.push(sl.item); sl.clear(); }
    if (mode === "name") items.sort((a, b) => a.data.name.localeCompare(b.data.name));
    else if (mode === "weight") items.sort((a, b) => b.getTotalWeight() - a.getTotalWeight());
    else if (mode === "price") items.sort((a, b) => b.data.price - a.data.price);
    else items.sort((a, b) => a.data.category.localeCompare(b.data.category) || a.data.name.localeCompare(b.data.name));
    for (let i = 0; i < Math.min(items.length, this.slots.length); i++) this.slots[i].item = items[i];
  }
  toDict() {
    return { bonusSlots: this.bonusSlots, bonusWeight: this.bonusWeight, slots: this.slots.map(s => s.toDict()) };
  }
  fromDict(d, db) {
    this.bonusSlots = d.bonusSlots || 0;
    this.bonusWeight = d.bonusWeight || 0;
    this.slots = [];
    this.ensureCapacity();
    (d.slots || []).forEach((entry, i) => {
      if (entry && i < this.slots.length) this.slots[i].item = ItemInstance.fromDict(entry, db);
    });
  }
}

class EquipmentComponent {
  static SLOTS = ["Head", "Face", "Body", "Legs", "Shoes", "Backpack", "Tool", "Document", "Phone"];
  static LABELS = { Head: "Голова", Face: "Лицо", Body: "Тело", Legs: "Ноги", Shoes: "Обувь", Backpack: "Рюкзак", Tool: "Инструмент", Document: "Документ", Phone: "Связь" };
  constructor() {
    this.equipped = {};
    for (const s of EquipmentComponent.SLOTS) this.equipped[s] = null;
  }
  equipItem(inst, inventory) {
    if (!inst || !inst.data || !EquipmentComponent.SLOTS.includes(inst.data.equip_slot)) return false;
    const slot = inst.data.equip_slot;
    const prev = this.equipped[slot];
    this.equipped[slot] = inst;
    if (prev && inventory) inventory.addItem(prev);
    if (inventory) inventory.setBonuses(this.getStatSum("slot_bonus"), this.getStatSum("carry_weight_bonus"));
    return true;
  }
  unequipSlot(slot, inventory) {
    const inst = this.equipped[slot];
    if (!inst) return false;
    if (inventory && !inventory.addItem(inst)) return false;
    this.equipped[slot] = null;
    if (inventory) inventory.setBonuses(this.getStatSum("slot_bonus"), this.getStatSum("carry_weight_bonus"));
    return true;
  }
  hasEquippedItem(id) { return Object.values(this.equipped).some(i => i && i.data.id === id); }
  getStatSum(key) {
    let total = 0;
    for (const i of Object.values(this.equipped)) if (i && i.data.modifiers[key]) total += Number(i.data.modifiers[key]);
    return total;
  }
  getActiveDisguise() {
    const body = this.equipped.Body;
    return body && body.data.modifiers.disguise ? body.data.modifiers.disguise : "civilian";
  }
  getDetectionMultiplier() {
    return clamp(1 + this.getStatSum("recognition_mult") + this.getStatSum("suspicion_mult") - this.getStatSum("stealth_bonus"), 0.25, 1.5);
  }
  getNoiseMultiplier() { return clamp(1 + this.getStatSum("noise_mult"), 0.4, 1.5); }
  toDict() {
    const out = {};
    for (const s of EquipmentComponent.SLOTS) out[s] = this.equipped[s] ? this.equipped[s].toDict() : null;
    return out;
  }
  fromDict(d, db, inv) {
    for (const s of EquipmentComponent.SLOTS) this.equipped[s] = d && d[s] ? ItemInstance.fromDict(d[s], db) : null;
    if (inv) inv.setBonuses(this.getStatSum("slot_bonus"), this.getStatSum("carry_weight_bonus"));
  }
}

// =========================================================
// LOOT & CRAFTING SYSTEMS
// =========================================================
class LootTable {
  constructor(raw) {
    this.id = raw.id;
    this.name = raw.name;
    this.min_items = raw.min_items;
    this.max_items = raw.max_items;
    this.entries = raw.entries || [];
  }
  rollItems(db) {
    const out = [];
    const totalW = this.entries.reduce((s, e) => s + e.weight, 0);
    if (totalW <= 0) return out;
    const count = randInt(this.min_items, this.max_items);
    for (let i = 0; i < count; i++) {
      let pick = Math.random() * totalW, acc = 0;
      for (const e of this.entries) {
        acc += e.weight;
        if (pick <= acc) {
          const data = db.items.get(e.item_id);
          if (data) out.push(new ItemInstance(data, randInt(e.min_qty, e.max_qty)));
          break;
        }
      }
    }
    return out;
  }
}

class LootSpawner {
  populateContainer(container, tableId, db) {
    const table = db.lootTables.get(tableId) || db.lootTables.get("apartment");
    if (!table) return;
    for (const inst of table.rollItems(db)) container.addItem(inst);
  }
}

class CraftingRecipe {
  constructor(raw) {
    Object.assign(this, raw);
  }
}

class CraftingManager {
  constructor(db) {
    this.recipes = Array.from(db.recipes.values());
  }
  canCraft(recipe, inv, skills, db) {
    if (recipe.required_skill && skills.getLevel(recipe.required_skill) < recipe.required_level) {
      return { ok: false, reason: `Нужен навык ${skills.getLabel(recipe.required_skill)} ур.${recipe.required_level}` };
    }
    for (const ing of recipe.ingredients) {
      if (!inv.hasItem(ing.item_id, ing.quantity)) {
        const it = db.items.get(ing.item_id);
        return { ok: false, reason: `Не хватает: ${it ? it.name : ing.item_id} x${ing.quantity}` };
      }
    }
    return { ok: true, reason: "Можно создать" };
  }
  craft(recipe, inv, skills, db) {
    const chk = this.canCraft(recipe, inv, skills, db);
    if (!chk.ok) return chk;
    for (const ing of recipe.ingredients) inv.removeItemById(ing.item_id, ing.quantity);
    inv.addItemById(db, recipe.result_item_id, recipe.result_quantity);
    if (recipe.required_skill) skills.addXp(recipe.required_skill, 25);
    return { ok: true, reason: `Создано: ${recipe.name}` };
  }
}

// =========================================================
// WORLD INTERACTABLES (StorageContainer, BlackMarketVendor, Safehouse, etc.)
// =========================================================
class StorageContainer {
  constructor(x, y, name, lootTableId, locked = false, diff = 1, isStash = false) {
    this.x = x; this.y = y;
    this.name = name;
    this.lootTableId = lootTableId;
    this.isLocked = locked;
    this.lockDifficulty = diff;
    this.isStash = isStash;
    this.maxSlots = isStash ? 24 : 12;
    this.items = [];
  }
  addItem(inst) {
    if (inst.data.stackable) {
      for (const ex of this.items) {
        if (ex.canStackWith(inst)) {
          const add = Math.min(ex.data.max_stack - ex.quantity, inst.quantity);
          ex.quantity += add; inst.quantity -= add;
          if (inst.quantity <= 0) return true;
        }
      }
    }
    if (this.items.length < this.maxSlots) { this.items.push(inst); return true; }
    return false;
  }
  takeItem(idx) {
    if (idx < 0 || idx >= this.items.length) return null;
    return this.items.splice(idx, 1)[0];
  }
  getPrompt() {
    return this.isLocked ? `[E] Взломать: ${this.name} (сложн. ${this.lockDifficulty})` : `[E] Обыскать: ${this.name} (${this.items.length})`;
  }
}

class BlackMarketVendor {
  constructor(x, y, name, districtId) {
    this.x = x; this.y = y; this.name = name; this.districtId = districtId;
    this.stockIds = ["food_canned", "drink_water", "med_bandage", "med_medkit", "tool_lockpick", "tool_wirecutters", "cloth_mask", "cloth_backpack", "cloth_courier", "cloth_tech", "elec_phone", "elec_scanner"];
    this.rareOrderIds = ["doc_fake_docs", "cloth_police", "elec_jammer", "tool_fake_death_kit"];
  }
  getPrompt() { return `[E] Чёрный рынок: ${this.name}`; }
  getBuyPrice(item, wantedMult, persuasionLvl, crimeSpike) {
    let m = wantedMult * (crimeSpike ? 0.85 : 1.0);
    const disc = clamp(1 - (persuasionLvl - 1) * 0.04, 0.7, 1.0);
    return Math.max(5, Math.round(item.price * m * disc));
  }
  getSellPrice(item, persuasionLvl) {
    return Math.max(2, Math.round(item.price * clamp(0.5 + (persuasionLvl - 1) * 0.03, 0.5, 0.78)));
  }
}

class Safehouse {
  constructor(id, x, y, name, districtId) {
    this.id = id; this.x = x; this.y = y; this.name = name; this.districtId = districtId;
    this.isFortified = false;
    this.isCompromised = false;
    this.stash = new StorageContainer(x, y, "Тайник: " + name, "safehouse_supply", false, 1, true);
  }
  getPrompt() { return `[E] Убежище: ${this.name}${this.isFortified ? " [УКРЕПЛЕНО]" : ""}`; }
}

// =========================================================
// WANTED, MISSION, WORLD EVENT & SAVE MANAGERS
// =========================================================
class WantedManager {
  constructor() {
    this.wantedLevel = 1;
    this.heat = 25;
    this.lastKnownPos = { x: 260, y: 480 };
    this.timeSinceSpotted = 999;
    this.raidCooldown = 50;
    this.financeTimer = 0;
  }
  getLevelTitle(lvl = this.wantedLevel) {
    return [
      "",
      "Собаки-полицейские (патрули и проверки)",
      "Камеры, дроны-вороны и блокпосты",
      "Общегородской розыск и крысы-информаторы",
      "Кабаны-штурмовики, рейды и контроль счетов",
      "Волки-наёмники и тотальная облава"
    ][lvl] || "";
  }
  getBlackMarketMultiplier() { return 1 + (this.wantedLevel - 1) * 0.25; }
  addHeat(amount, game, notify = true) {
    const old = this.wantedLevel;
    this.heat = clamp(this.heat + amount, 10, 500);
    this.wantedLevel = this.heat >= 400 ? 5 : this.heat >= 300 ? 4 : this.heat >= 200 ? 3 : this.heat >= 100 ? 2 : 1;
    if (notify && this.wantedLevel !== old) {
      if (this.wantedLevel > old) {
        game.notify(`УРОВЕНЬ РОЗЫСКА ${this.wantedLevel}: ${this.getLevelTitle()}`, "danger");
        game.spawnWantedHunter(this.wantedLevel);
      } else {
        game.notify(`Розыск снижен до уровня ${this.wantedLevel}.`, "info");
      }
    }
  }
  tick(dt, game) {
    this.timeSinceSpotted += dt;
    if (this.timeSinceSpotted > 12 && this.heat > 15) {
      const rate = game.player.inShadow ? 3.2 : 1.4;
      this.addHeat(-rate * dt, game, false);
    }
    if (this.wantedLevel >= 4) {
      this.financeTimer += dt;
      if (this.financeTimer >= 30) {
        this.financeTimer = 0;
        if (game.player.money > 0) {
          const seized = Math.min(game.player.money, 25 * (this.wantedLevel - 3));
          game.addMoney(-seized);
          game.notify(`Финансовый контроль: списано ${seized}$!`, "danger");
        }
      }
      this.raidCooldown -= dt;
      if (this.raidCooldown <= 0) {
        this.raidCooldown = 75;
        game.triggerSafehouseRaid();
      }
    }
  }
  toDict() { return { wantedLevel: this.wantedLevel, heat: this.heat, lastKnownPos: this.lastKnownPos }; }
  fromDict(d) {
    this.heat = d.heat ?? 25;
    this.wantedLevel = d.wantedLevel ?? 1;
    this.lastKnownPos = d.lastKnownPos || { x: 260, y: 480 };
  }
}

class MissionManager {
  constructor() {
    this.active = window.GAME_DATA.MISSIONS.map(m => ({ ...m, progress: 0 }));
    this.completedIds = [];
    this.trackedId = this.active[0]?.id || "";
  }
  getTracked() { return this.active.find(m => m.id === this.trackedId) || this.active[0] || null; }
  generateProcedural(day) {
    const cats = ["SURVIVAL", "ECONOMY", "STEALTH"];
    const cat = cats[randInt(0, cats.length - 1)];
    const id = `proc_${day}_${randInt(100, 9999)}`;
    let m;
    if (cat === "SURVIVAL") m = { id, category: "SURVIVAL", title: "Срочный запас воды", description: "Добудьте 2 единицы напитков.", objective_type: "collect_category", target_value: "Drink", required_count: 2, reward_money: 120, reward_skill: "Endurance", reward_xp: 30, progress: 0 };
    else if (cat === "ECONOMY") {
      const target = 350 + day * 150;
      m = { id, category: "ECONOMY", title: "Фонд выживания", description: `Накопите ${target}$ наличными.`, objective_type: "reach_money", target_value: String(target), required_count: target, reward_money: 160, reward_skill: "Persuasion", reward_xp: 35, progress: 0 };
    } else m = { id, category: "STEALTH", title: "Зачистка следов", description: "Уничтожьте 2 улики в городе.", objective_type: "clean_evidence", target_value: "any", required_count: 2, reward_money: 170, reward_skill: "Stealth", reward_xp: 40, progress: 0 };
    this.active.push(m);
    if (!this.trackedId) this.trackedId = id;
    return m;
  }
  checkProgress(game, eventType = null) {
    const done = [];
    for (const m of this.active) {
      if (m.objective_type === "collect_category") m.progress = game.player.inventory.countCategory(m.target_value);
      else if (m.objective_type === "reach_money") m.progress = game.player.money;
      else if (eventType && m.objective_type === eventType) m.progress += 1;
      if (m.progress >= m.required_count) done.push(m);
    }
    for (const m of done) {
      this.active = this.active.filter(x => x.id !== m.id);
      this.completedIds.push(m.id);
      game.addMoney(m.reward_money);
      game.player.skills.addXp(m.reward_skill, m.reward_xp);
      game.notify(`Задание выполнено: ${m.title} (+${m.reward_money}$)`, "success");
      if (this.trackedId === m.id) this.trackedId = this.active[0]?.id || "";
      if (this.active.length < 3) this.generateProcedural(game.day);
    }
  }
  toDict() { return { active: this.active, completedIds: this.completedIds, trackedId: this.trackedId }; }
  fromDict(d) {
    this.active = d.active || [];
    this.completedIds = d.completedIds || [];
    this.trackedId = d.trackedId || (this.active[0]?.id || "");
  }
}

class SaveManager {
  constructor() {
    this.prefix = "rozysk_wanted_web_save_";
    this.autosaveTimer = 90;
  }
  save(slot, game, isAuto = false) {
    const payload = {
      meta: { time: game.getTimeString(), wanted: game.wanted.wantedLevel, money: game.player.money, savedAt: new Date().toLocaleTimeString() },
      game: { day: game.day, timeMinutes: game.timeMinutes, camerasDisabled: game.camerasDisabled, terminalsHacked: game.terminalsHacked, resistancePoints: game.resistancePoints },
      player: {
        x: game.player.x, y: game.player.y, money: game.player.money,
        stats: { ...game.player.stats },
        skills: game.player.skills.toDict(),
        inventory: game.player.inventory.toDict(),
        equipment: game.player.equipment.toDict()
      },
      wanted: game.wanted.toDict(),
      missions: game.missions.toDict(),
      safehouses: game.safehouses.map(sh => ({ id: sh.id, isFortified: sh.isFortified, isCompromised: sh.isCompromised, stash: sh.stash.items.map(i => i.toDict()) }))
    };
    try {
      localStorage.setItem(this.prefix + slot, JSON.stringify(payload));
      game.notify(isAuto ? "Автосохранение выполнено." : `Сохранено в слот ${slot.toUpperCase()}.`, "info");
      return true;
    } catch (e) {
      game.notify("Ошибка сохранения (localStorage недоступен).", "warning");
      return false;
    }
  }
  getInfo(slot) {
    try {
      const raw = localStorage.getItem(this.prefix + slot);
      return raw ? JSON.parse(raw).meta : null;
    } catch { return null; }
  }
  load(slot, game) {
    try {
      const raw = localStorage.getItem(this.prefix + slot);
      if (!raw) return false;
      const d = JSON.parse(raw);
      game.day = d.game.day; game.timeMinutes = d.game.timeMinutes;
      game.camerasDisabled = d.game.camerasDisabled || 0;
      game.terminalsHacked = d.game.terminalsHacked || 0;
      game.resistancePoints = d.game.resistancePoints || 0;
      game.player.x = d.player.x; game.player.y = d.player.y; game.player.money = d.player.money;
      game.player.stats = { ...d.player.stats };
      game.player.skills.fromDict(d.player.skills);
      game.player.inventory.fromDict(d.player.inventory, game.db);
      game.player.equipment.fromDict(d.player.equipment, game.db, game.player.inventory);
      game.wanted.fromDict(d.wanted);
      game.missions.fromDict(d.missions);
      (d.safehouses || []).forEach(s => {
        const sh = game.safehouses.find(x => x.id === s.id);
        if (sh) {
          sh.isFortified = s.isFortified; sh.isCompromised = s.isCompromised;
          sh.stash.items = (s.stash || []).map(it => ItemInstance.fromDict(it, game.db)).filter(Boolean);
        }
      });
      game.notify(`Загружен слот ${slot.toUpperCase()}.`, "success");
      return true;
    } catch { return false; }
  }
}

// =========================================================
// AI SYSTEM (EnemyBrain & AIController)
// =========================================================
class EnemyBrain {
  static STATES = { IDLE: "IDLE", PATROL: "PATROL", SUSPICIOUS: "SUSPICIOUS", INVESTIGATE: "INVESTIGATE", SEARCH: "SEARCH", CHASE: "CHASE", COMBAT: "COMBAT" };
  static FACTIONS = {
    POLICE_DOG: { id: "POLICE_DOG", ru: "Собака-полицейский", range: 265, fov: 80, speed: 105, chase: 180, combatRange: 34, hear: 1.25 },
    RAT_INFORMANT: { id: "RAT_INFORMANT", ru: "Крыса-информатор", range: 300, fov: 100, speed: 98, chase: 138, combatRange: 150, hear: 1.15 },
    RAVEN_DRONE: { id: "RAVEN_DRONE", ru: "Ворон-дрон", range: 330, fov: 120, speed: 140, chase: 205, combatRange: 120, hear: 0.6 },
    BOAR_ENFORCER: { id: "BOAR_ENFORCER", ru: "Кабан-штурмовик", range: 245, fov: 72, speed: 92, chase: 162, combatRange: 44, hear: 0.9 },
    WOLF_MERCENARY: { id: "WOLF_MERCENARY", ru: "Волк-наёмник", range: 350, fov: 90, speed: 130, chase: 218, combatRange: 48, hear: 1.4 }
  };
  constructor(factionId, patrolPoints) {
    this.faction = EnemyBrain.FACTIONS[factionId] || EnemyBrain.FACTIONS.POLICE_DOG;
    this.state = EnemyBrain.STATES.PATROL;
    this.patrolPoints = patrolPoints;
    this.patrolIdx = 0;
    this.lastKnownPlayer = { x: 0, y: 0, vx: 0, vy: 0 };
    this.investigateTarget = { x: 0, y: 0 };
    this.suspicion = 0;
    this.stateTimer = 0;
    this.searchTimer = 0;
    this.attackCd = 0;
    this.radioCd = 0;
  }
  setState(s) {
    if (this.state === s) return;
    this.state = s;
    this.stateTimer = 0;
    if (s === EnemyBrain.STATES.SEARCH) this.searchTimer = 7.5;
  }
  registerVisual(px, py, pvx, pvy, rate, dt) {
    this.lastKnownPlayer = { x: px, y: py, vx: pvx, vy: pvy };
    this.suspicion = clamp(this.suspicion + rate * dt, 0, 100);
    if (this.suspicion >= 100) {
      if (this.state !== EnemyBrain.STATES.CHASE && this.state !== EnemyBrain.STATES.COMBAT) {
        this.setState(EnemyBrain.STATES.CHASE);
        return true;
      }
      return false;
    }
    if (this.suspicion >= 35 && (this.state === EnemyBrain.STATES.IDLE || this.state === EnemyBrain.STATES.PATROL)) {
      this.investigateTarget = { x: px, y: py };
      this.setState(EnemyBrain.STATES.SUSPICIOUS);
    }
    return false;
  }
  registerNoise(nx, ny, intensity) {
    if (this.state === EnemyBrain.STATES.CHASE || this.state === EnemyBrain.STATES.COMBAT) return;
    this.investigateTarget = { x: nx, y: ny };
    this.suspicion = clamp(this.suspicion + intensity, 0, 95);
    this.setState(this.suspicion >= 45 ? EnemyBrain.STATES.INVESTIGATE : EnemyBrain.STATES.SUSPICIOUS);
  }
  registerAlert(tx, ty) {
    this.lastKnownPlayer.x = tx; this.lastKnownPlayer.y = ty;
    this.investigateTarget = { x: tx, y: ty };
    if ([EnemyBrain.STATES.IDLE, EnemyBrain.STATES.PATROL, EnemyBrain.STATES.SUSPICIOUS].includes(this.state)) {
      this.suspicion = Math.max(this.suspicion, 70);
      this.setState(EnemyBrain.STATES.INVESTIGATE);
    }
  }
  tickMemory(dt, sees) {
    this.stateTimer += dt;
    this.attackCd = Math.max(0, this.attackCd - dt);
    this.radioCd = Math.max(0, this.radioCd - dt);
    if (!sees) {
      this.suspicion = Math.max(0, this.suspicion - (this.state === EnemyBrain.STATES.PATROL ? 10 : 6) * dt);
      if (this.state === EnemyBrain.STATES.CHASE && this.stateTimer > 4.5) {
        this.investigateTarget = { x: this.lastKnownPlayer.x, y: this.lastKnownPlayer.y };
        this.setState(EnemyBrain.STATES.SEARCH);
      } else if (this.state === EnemyBrain.STATES.COMBAT && this.stateTimer > 1.4) this.setState(EnemyBrain.STATES.CHASE);
      else if (this.state === EnemyBrain.STATES.SEARCH) {
        this.searchTimer -= dt;
        if (this.searchTimer <= 0) this.setState(EnemyBrain.STATES.PATROL);
      } else if (this.state === EnemyBrain.STATES.SUSPICIOUS && this.stateTimer > 3.2) this.setState(EnemyBrain.STATES.INVESTIGATE);
      else if (this.state === EnemyBrain.STATES.INVESTIGATE && this.stateTimer > 6.5) this.setState(EnemyBrain.STATES.PATROL);
      else if (this.state === EnemyBrain.STATES.IDLE && this.stateTimer > 2.2) this.setState(EnemyBrain.STATES.PATROL);
    }
  }
  getChaseTarget() {
    if (this.faction.id === "WOLF_MERCENARY") {
      return { x: this.lastKnownPlayer.x + this.lastKnownPlayer.vx * 0.55, y: this.lastKnownPlayer.y + this.lastKnownPlayer.vy * 0.55 };
    }
    return { x: this.lastKnownPlayer.x, y: this.lastKnownPlayer.y };
  }
}

class AIController {
  constructor(x, y, factionId, patrolPoints, variant = null) {
    this.x = x; this.y = y;
    this.angle = randRange(0, Math.PI * 2);
    this.brain = new EnemyBrain(factionId, patrolPoints);
    this.seesPlayer = false;
    this.evidenceTimer = 0;
    this.animPhase = Math.random() * 12;
    this.isMoving = false;
    this.variant = variant || (Math.random() < 0.5 ? "boar_helmet" : "hog_goggles");
  }
  tick(dt, game) {
    const p = game.player;
    const f = this.brain.faction;
    const S = EnemyBrain.STATES;

    // 1. Vision check
    this.seesPlayer = false;
    const d = dist(this.x, this.y, p.x, p.y);
    const effRange = f.range * game.getEventDetectionMod();
    if (d <= effRange) {
      const angToP = Math.atan2(p.y - this.y, p.x - this.x);
      const diff = Math.abs(wrapAngle(angToP - this.angle));
      if (diff <= (f.fov * Math.PI / 360) || d < 46) {
        const hasLos = f.id === "RAVEN_DRONE" || game.hasLineOfSight(this.x, this.y, p.x, p.y);
        if (hasLos) {
          this.seesPlayer = true;
          let vis = game.getPlayerVisibility();
          if (f.id === "POLICE_DOG" && game.wanted.wantedLevel <= 2 && p.equipment.getStatSum("doc_quality") >= 0.85 && !p.isSprinting) {
            vis *= 0.25;
          }
          const rate = 74 * vis * clamp(1.3 - d / effRange, 0.35, 1.35);
          if (this.brain.registerVisual(p.x, p.y, p.vx, p.vy, rate, dt)) {
            game.onPlayerSpotted(p.x, p.y, f.ru, f.id === "WOLF_MERCENARY" ? 40 : 24);
            this.broadcastAlert(p.x, p.y, game);
          }
        }
      }
    }

    // 2. Evidence tracking (Police Dogs & Wolf Mercenaries)
    if (f.id === "POLICE_DOG" || f.id === "WOLF_MERCENARY") {
      this.evidenceTimer += dt;
      if (this.evidenceTimer >= 1.1) {
        this.evidenceTimer = 0;
        for (const ev of game.evidences) {
          if (!ev.discovered && dist(this.x, this.y, ev.x, ev.y) < 125) {
            ev.discovered = true;
            game.wanted.addHeat(18, game, true);
            game.notify(`Патруль нашёл улику (${ev.label})!`, "warning");
            this.brain.investigateTarget = { x: ev.x, y: ev.y };
            this.brain.setState(S.SEARCH);
            break;
          }
        }
      }
    }

    this.brain.tickMemory(dt, this.seesPlayer);

    // 3. Movement & Actions
    let vx = 0, vy = 0;
    const spMod = game.getEventSpeedMod();

    if (this.brain.state === S.PATROL && this.brain.patrolPoints.length) {
      const pt = this.brain.patrolPoints[this.brain.patrolIdx % this.brain.patrolPoints.length];
      const dd = dist(this.x, this.y, pt.x, pt.y);
      if (dd < 18) {
        this.brain.patrolIdx = (this.brain.patrolIdx + 1) % this.brain.patrolPoints.length;
        this.brain.setState(S.IDLE);
      } else {
        vx = ((pt.x - this.x) / dd) * f.speed * spMod;
        vy = ((pt.y - this.y) / dd) * f.speed * spMod;
      }
    } else if (this.brain.state === S.SUSPICIOUS) {
      const ang = Math.atan2(this.brain.investigateTarget.y - this.y, this.brain.investigateTarget.x - this.x);
      this.angle = lerpAngle(this.angle, ang, dt * 5);
    } else if (this.brain.state === S.INVESTIGATE) {
      const t = this.brain.investigateTarget;
      const dd = dist(this.x, this.y, t.x, t.y);
      if (dd < 22) this.brain.setState(S.SEARCH);
      else { vx = ((t.x - this.x) / dd) * f.speed * 1.15 * spMod; vy = ((t.y - this.y) / dd) * f.speed * 1.15 * spMod; }
    } else if (this.brain.state === S.SEARCH) {
      this.angle += dt * 1.9;
    } else if (this.brain.state === S.CHASE) {
      const t = this.brain.getChaseTarget();
      const dd = dist(this.x, this.y, t.x, t.y) || 1;
      if (f.id === "RAT_INFORMANT") {
        if (dd < 140) { vx = -((t.x - this.x) / dd) * f.chase; vy = -((t.y - this.y) / dd) * f.chase; }
        else if (dd > 220) { vx = ((t.x - this.x) / dd) * f.chase; vy = ((t.y - this.y) / dd) * f.chase; }
        if (this.brain.radioCd <= 0) {
          this.brain.radioCd = 5.0;
          this.broadcastAlert(t.x, t.y, game);
          game.onPlayerSpotted(t.x, t.y, f.ru, 18);
        }
      } else if (f.id === "RAVEN_DRONE") {
        vx = ((t.x - this.x) / dd) * f.chase; vy = ((t.y - this.y) / dd) * f.chase;
        if (this.brain.radioCd <= 0) {
          this.brain.radioCd = 4.2;
          this.broadcastAlert(t.x, t.y, game);
          game.onPlayerSpotted(t.x, t.y, f.ru, 16);
        }
      } else {
        if (dd <= f.combatRange && this.seesPlayer) this.brain.setState(S.COMBAT);
        else { vx = ((t.x - this.x) / dd) * f.chase * spMod; vy = ((t.y - this.y) / dd) * f.chase * spMod; }
      }
    } else if (this.brain.state === S.COMBAT) {
      this.angle = Math.atan2(p.y - this.y, p.x - this.x);
      if (d > f.combatRange * 1.4) this.brain.setState(S.CHASE);
      else if (this.brain.attackCd <= 0) {
        if (f.id === "POLICE_DOG") {
          this.brain.attackCd = 1.1;
          if (p.stats.energy < 12 && p.stats.health < 35) {
            game.triggerLose("АРЕСТ", "Патрульная собака-полицейский задержала вас. Без сил к бегству вы доставлены в спецприёмник.");
          } else game.damagePlayer(16, f.ru);
        } else if (f.id === "BOAR_ENFORCER") {
          this.brain.attackCd = 1.25;
          game.damagePlayer(28, this.variant === "hog_goggles" ? "Хряк-наёмник" : f.ru);
        } else if (f.id === "WOLF_MERCENARY") {
          this.brain.attackCd = 0.85;
          game.damagePlayer(24, f.ru);
        }
      }
    }

    this.isMoving = Math.hypot(vx, vy) > 5;
    if (this.isMoving) {
      this.animPhase += dt * 9.5;
      this.angle = lerpAngle(this.angle, Math.atan2(vy, vx), dt * 8);
      this.x += vx * dt; this.y += vy * dt;
      if (f.id !== "RAVEN_DRONE") {
        const res = game.resolveWorldCollision(this.x, this.y, 13);
        this.x = res.x; this.y = res.y;
      }
    }
  }
  broadcastAlert(tx, ty, game) {
    for (const e of game.enemies) {
      if (e !== this && dist(this.x, this.y, e.x, e.y) <= 520) e.brain.registerAlert(tx, ty);
    }
  }
}

// =========================================================
// SKILLS COMPONENT
// =========================================================
class SkillComponent {
  static NAMES = ["Stealth", "Athletics", "Lockpicking", "Hacking", "Observation", "Persuasion", "Medicine", "Repair", "Endurance"];
  static LABELS = { Stealth: "Скрытность", Athletics: "Атлетика", Lockpicking: "Взлом замков", Hacking: "Хакинг", Observation: "Наблюдательность", Persuasion: "Убеждение", Medicine: "Медицина", Repair: "Ремонт", Endurance: "Выносливость" };
  constructor() {
    this.levels = {}; this.xp = {};
    for (const n of SkillComponent.NAMES) { this.levels[n] = 1; this.xp[n] = 0; }
  }
  getLevel(n) { return this.levels[n] || 1; }
  getLabel(n) { return SkillComponent.LABELS[n] || n; }
  getNextXp(n) { return this.getLevel(n) * 100; }
  addXp(n, amount, notifyFn = null) {
    if (!(n in this.levels)) return;
    this.xp[n] += amount;
    while (this.xp[n] >= this.getNextXp(n) && this.levels[n] < 10) {
      this.xp[n] -= this.getNextXp(n);
      this.levels[n] += 1;
      if (notifyFn) notifyFn(`Навык повышен: ${this.getLabel(n)} (ур. ${this.levels[n]})`, "success");
    }
  }
  toDict() { return { levels: { ...this.levels }, xp: { ...this.xp } }; }
  fromDict(d) {
    for (const n of SkillComponent.NAMES) {
      this.levels[n] = d?.levels?.[n] ?? 1;
      this.xp[n] = d?.xp?.[n] ?? 0;
    }
  }
}

// =========================================================
// MAIN WEB GAME ENGINE
// =========================================================
class WantedGame {
  constructor() {
    this.canvas = document.getElementById("game-canvas");
    this.ctx = this.canvas.getContext("2d");
    this.miniCanvas = document.getElementById("minimap-canvas");
    this.miniCtx = this.miniCanvas.getContext("2d");

    // Load Data-Driven DB
    this.db = { items: new Map(), recipes: new Map(), lootTables: new Map(), districts: [] };
    window.GAME_DATA.ITEMS.forEach(r => this.db.items.set(r.id, new ItemData(r)));
    window.GAME_DATA.RECIPES.forEach(r => this.db.recipes.set(r.id, new CraftingRecipe(r)));
    window.GAME_DATA.LOOT_TABLES.forEach(r => this.db.lootTables.set(r.id, new LootTable(r)));
    const ds = window.GAME_DATA.DISTRICT_SIZE;
    this.db.districts = window.GAME_DATA.DISTRICTS.map(d => ({ ...d, rect: { x: d.gx * ds.w, y: d.gy * ds.h, w: ds.w, h: ds.h } }));
    this.worldW = ds.w * 4;
    this.worldH = ds.h * 2;

    this.lootSpawner = new LootSpawner();
    this.crafting = new CraftingManager(this.db);
    this.wanted = new WantedManager();
    this.missions = new MissionManager();
    this.saveManager = new SaveManager();

    this.keys = new Set();
    this.mouse = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    this.camera = { x: 260, y: 480, shakeX: 0, shakeY: 0 };

    this.day = 1;
    this.timeMinutes = 18 * 60;
    this.inMainMenu = true;
    this.isPaused = true;
    this.isGameOver = false;
    this.activeModal = null;
    this.modalContext = null;
    this.invFilter = "All";
    this.invSearch = "";

    this.menuFxCanvas = document.getElementById("menu-fx-canvas");
    this.menuFxCtx = this.menuFxCanvas ? this.menuFxCanvas.getContext("2d") : null;
    this.menuBgLayer = document.getElementById("menu-bg-layer");
    this.menuRain = Array.from({ length: 110 }, () => ({ x: Math.random() * 1600, y: Math.random() * 900, l: 12 + Math.random() * 14 }));

    // Weather & World Events
    this.weather = "Дождь";
    this.weatherTimer = 85;
    this.rainDrops = Array.from({ length: 120 }, () => ({ x: Math.random() * 1400, y: Math.random() * 900 }));
    this.activeEvent = null;
    this.eventCooldown = 50;
    this.blackout = false;

    // Win progress counters
    this.camerasDisabled = 0;
    this.terminalsHacked = 0;
    this.resistancePoints = 0;
    this.reinforcementTimer = 22;

    this.notifTimer = 0;
    this.hudTick = 0;

    this.initPlayer();
    this.generateCity();
    this.bindInput();
    this.resize();
    this.updateHUD();
    this.renderQuickbar();
    this.updateMenuContinueBtn();

    this.lastTs = performance.now();
    requestAnimationFrame(ts => this.loop(ts));
  }

  initPlayer() {
    const inv = new InventoryComponent(16, 18.0);
    inv.addItemById(this.db, "food_bread", 2);
    inv.addItemById(this.db, "drink_water", 2);
    inv.addItemById(this.db, "med_bandage", 2);
    inv.addItemById(this.db, "tool_lockpick", 2);
    inv.addItemById(this.db, "doc_passport", 1);
    inv.addItemById(this.db, "cloth_mask", 1);
    this.player = {
      x: 260, y: 480, vx: 0, vy: 0, angle: 0, money: 180,
      isSprinting: false, isCrouching: false, inShadow: false,
      stats: { health: 100, energy: 100, hunger: 15, thirst: 15, stress: 10 },
      inventory: inv,
      equipment: new EquipmentComponent(),
      skills: new SkillComponent(),
      noiseTimer: 0, evidenceTimer: 0, nearestInteractable: null
    };
  }

  generateCity() {
    this.buildings = [];
    this.roads = [];
    this.lamps = [];
    this.shadows = [];
    this.containers = [];
    this.cameras = [];
    this.safehouses = [];
    this.vendors = [];
    this.terminals = [];
    this.evidences = [];
    this.enemies = [];
    this.patrolVans = [];

    for (const d of this.db.districts) {
      const ox = d.rect.x, oy = d.rect.y, sw = d.rect.w, sh = d.rect.h;
      this.roads.push({ x: ox, y: oy + sh * 0.5 - 52, w: sw, h: 104 });
      this.roads.push({ x: ox + sw * 0.5 - 52, y: oy, w: 104, h: sh });

      // Parked Black Patrol Van near district checkpoint (like reference photo)
      if (d.danger >= 2) {
        this.patrolVans.push({
          x: ox + sw * 0.5 - 165,
          y: oy + sh * 0.5 - 38,
          w: 76,
          h: 34,
          dir: d.gx % 2 === 0 ? 1 : -1
        });
      }

      const blocks = [
        { x: ox + 110, y: oy + 110, w: 260, h: 180 },
        { x: ox + sw * 0.5 + 90, y: oy + 110, w: 230, h: 180 },
        { x: ox + 110, y: oy + sh * 0.5 + 90, w: 260, h: 170 },
        { x: ox + sw * 0.5 + 90, y: oy + sh * 0.5 + 90, w: 230, h: 170 }
      ];

      blocks.forEach((b, i) => {
        this.buildings.push({ ...b, color: d.building, accent: d.accent });
        this.shadows.push({ x: b.x + b.w * 0.5 - 60, y: b.y + b.h + 10, w: 120, h: 72 });
        this.lamps.push({ x: b.x - 24, y: b.y - 24, color: d.accent });

        const ltId = d.loot_tables[i % d.loot_tables.length];
        const lt = this.db.lootTables.get(ltId);
        const locked = (i === 1 || i === 3) && d.danger >= 2;
        const cont = new StorageContainer(b.x + b.w + 26, b.y + b.h * 0.5, `${lt ? lt.name : "Ящик"} (${d.name})`, ltId, locked, clamp(Math.floor(d.danger / 2), 1, 3));
        this.lootSpawner.populateContainer(cont, ltId, this.db);
        this.containers.push(cont);
      });

      for (let c = 0; c < d.cameras; c++) {
        const cx = ox + 180 + (c % 3) * 380;
        const cy = oy + (c < 3 ? sh * 0.5 - 64 : sh * 0.5 + 64);
        this.cameras.push({
          x: cx, y: cy, baseAngle: c < 3 ? Math.PI * 0.5 : -Math.PI * 0.5,
          angle: 0, phase: Math.random() * Math.PI * 2, range: 255, fov: 55,
          disabled: false, jamTimer: 0, alert: 0,
          getPrompt() { return this.disabled ? "Камера отключена" : "[E] Отключить камеру (Хакинг / Кусачки)"; }
        });
      }

      if (["residential", "suburbs", "slums", "abandoned"].includes(d.id)) {
        this.safehouses.push(new Safehouse("sh_" + d.id, ox + sw - 130, oy + sh - 110, "Убежище: " + d.name, d.id));
      }
      if (["slums", "port", "metro"].includes(d.id)) {
        const vName = d.id === "slums" ? "Скупщик «Крот» (Трущобы)" : d.id === "port" ? "Контрабандист «Якорь» (Порт)" : "Информатор «Шепот» (Метро)";
        this.vendors.push(new BlackMarketVendor(ox + 150, oy + sh - 115, vName, d.id));
      }
      if (d.id === "downtown") this.terminals.push({ id: "term_downtown", x: ox + sw * 0.5, y: oy + sh * 0.5, name: "Центральный сервер МВД", mode: "hack", hacked: false });
      if (d.id === "metro") this.terminals.push({ id: "term_metro", x: ox + sw * 0.5 + 110, y: oy + sh * 0.5, name: "Узел связи Метро", mode: "hack", hacked: false });
      if (d.id === "abandoned") this.terminals.push({ id: "term_resistance", x: ox + sw * 0.5, y: oy + sh * 0.5 + 110, name: "Ретранслятор Сопротивления", mode: "hack", hacked: false });
      if (d.id === "port") this.terminals.push({ id: "port_escape", x: ox + sw - 120, y: oy + 140, name: "Грузовой причал №4", mode: "port_escape", hacked: false });
      if (d.id === "slums") this.terminals.push({ id: "fake_death_clinic", x: ox + sw - 140, y: oy + 150, name: "Подпольный морг-клиника", mode: "fake_death_clinic", hacked: false });

      const patrols = clamp(d.patrols, 2, 4);
      for (let p = 0; p < patrols; p++) {
        let fac = "POLICE_DOG";
        let variant = null;
        if (p === 1 && d.danger >= 2) {
          fac = "BOAR_ENFORCER";
          variant = d.gx % 2 === 0 ? "boar_helmet" : "hog_goggles";
        } else if (p === 2 && d.danger >= 3) {
          fac = "BOAR_ENFORCER";
          variant = "hog_goggles";
        } else if (d.danger >= 5 && p === 3) {
          fac = "RAVEN_DRONE";
        } else if (d.crime >= 4 && p === 2) {
          fac = "RAT_INFORMANT";
        }
        const px = ox + sw * 0.5 + randRange(-190, 190);
        const py = oy + sh * 0.5 + randRange(-110, 110);
        this.enemies.push(new AIController(px, py, fac, [
          { x: ox + sw * 0.5 - 230, y: oy + sh * 0.5 },
          { x: ox + sw * 0.5 + 230, y: oy + sh * 0.5 },
          { x: ox + sw * 0.5, y: oy + sh * 0.5 + 210 },
          { x: ox + sw * 0.5, y: oy + sh * 0.5 - 210 }
        ], variant));
      }
    }
  }

  bindInput() {
    window.addEventListener("resize", () => this.resize());
    window.addEventListener("mousemove", e => {
      this.mouse.x = e.clientX;
      this.mouse.y = e.clientY;
      if (this.inMainMenu && this.menuBgLayer) {
        const nx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * -18;
        const ny = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * -10;
        this.menuBgLayer.style.transform = `translate3d(${nx.toFixed(1)}px, ${ny.toFixed(1)}px, 0) scale(1.05)`;
      }
    });
    window.addEventListener("keydown", e => {
      if (e.target.tagName === "INPUT") return;
      const code = e.code;
      this.keys.add(code);
      if (code === "Escape") {
        e.preventDefault();
        if (this.isGameOver) return;
        if (this.activeModal) this.closeModal();
        else if (!this.inMainMenu) this.openModal("pause");
        return;
      }
      if (this.inMainMenu) {
        if ((code === "Enter" || code === "Space") && !this.activeModal) {
          e.preventDefault();
          this.startNewGame();
        }
        return;
      }
      if (this.isGameOver) return;
      if (code === "KeyI" || code === "Tab") { e.preventDefault(); this.activeModal === "inventory" ? this.closeModal() : this.openModal("inventory"); }
      else if (code === "KeyK") { this.activeModal === "crafting" ? this.closeModal() : this.openModal("crafting"); }
      else if (code === "KeyJ") { this.activeModal === "missions" ? this.closeModal() : this.openModal("missions"); }
      else if (code === "KeyV") { this.activeModal === "squad" ? this.closeModal() : this.openModal("squad"); }
      else if (code === "KeyE" && !this.activeModal && !this.isPaused) { this.interactNearest(); }
      else if (["Digit1", "Digit2", "Digit3", "Digit4", "Digit5"].includes(code) && !this.activeModal && !this.isPaused) {
        this.useInventorySlot(Number(code.replace("Digit", "")) - 1);
      }
    });
    window.addEventListener("keyup", e => this.keys.delete(e.code));
    window.addEventListener("blur", () => this.keys.clear());
  }

  resize() {
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
    if (this.menuFxCanvas) {
      this.menuFxCanvas.width = window.innerWidth;
      this.menuFxCanvas.height = window.innerHeight;
    }
  }

  updateMenuContinueBtn() {
    const btn = document.getElementById("btn-menu-continue");
    const newBtn = document.getElementById("btn-menu-new");
    if (!btn) return;
    const latest = ["autosave", "slot_1", "slot_2", "slot_3"].find(s => this.saveManager.getInfo(s));
    if (latest) {
      btn.disabled = false;
      btn.classList.add("menu-btn-primary");
      if (newBtn) newBtn.classList.remove("menu-btn-primary");
    } else {
      btn.disabled = true;
      btn.classList.remove("menu-btn-primary");
      if (newBtn) newBtn.classList.add("menu-btn-primary");
    }
  }

  startNewGame() {
    this.inMainMenu = false;
    this.isPaused = false;
    const menuEl = document.getElementById("main-menu");
    if (menuEl) menuEl.classList.add("hidden");
    const hudEl = document.getElementById("hud");
    if (hudEl) hudEl.style.display = "block";
    this.notify("Вас объявили в розыск. Скрывайтесь, ищите припасы и раскройте причину охоты.", "warning");
  }

  continueGame() {
    const latest = ["autosave", "slot_1", "slot_2", "slot_3"].find(s => this.saveManager.getInfo(s));
    if (!latest) return;
    this.saveManager.load(latest, this);
    this.inMainMenu = false;
    this.isPaused = false;
    const menuEl = document.getElementById("main-menu");
    if (menuEl) menuEl.classList.add("hidden");
    const hudEl = document.getElementById("hud");
    if (hudEl) hudEl.style.display = "block";
    this.updateHUD();
    this.renderQuickbar();
  }

  returnToMainMenu() {
    this.closeModal();
    this.inMainMenu = true;
    this.isPaused = true;
    this.updateMenuContinueBtn();
    const menuEl = document.getElementById("main-menu");
    if (menuEl) menuEl.classList.remove("hidden");
    const hudEl = document.getElementById("hud");
    if (hudEl) hudEl.style.display = "none";
  }

  getDistrictAt(x, y) {
    for (const d of this.db.districts) {
      if (x >= d.rect.x && x < d.rect.x + d.rect.w && y >= d.rect.y && y < d.rect.y + d.rect.h) return d;
    }
    return this.db.districts[0];
  }

  getTimeString() {
    const m = Math.floor(this.timeMinutes);
    const hh = String(Math.floor(m / 60) % 24).padStart(2, "0");
    const mm = String(m % 60).padStart(2, "0");
    return `День ${this.day} · ${hh}:${mm}`;
  }

  getDaylight() {
    const h = this.timeMinutes / 60;
    if (h >= 6 && h <= 18) return clamp(0.28 + Math.sin(((h - 6) / 12) * Math.PI) * 0.55, 0.25, 0.85);
    return 0.22;
  }

  getEventDetectionMod() {
    if (!this.activeEvent) return 1;
    if (this.activeEvent.id === "protest") return 0.72;
    if (this.activeEvent.id === "surveillance_upgrade") return 1.32;
    if (this.activeEvent.id === "sweep") return 1.2;
    return 1;
  }

  getEventSpeedMod() {
    if (!this.activeEvent) return 1;
    if (this.activeEvent.id === "transit_failure") return 0.75;
    if (this.activeEvent.id === "sweep") return 1.15;
    return 1;
  }

  hasLineOfSight(x1, y1, x2, y2) {
    for (const b of this.buildings) {
      if (segmentIntersectsRect(x1, y1, x2, y2, b)) return false;
    }
    return true;
  }

  resolveWorldCollision(x, y, r) {
    let cx = clamp(x, r + 4, this.worldW - r - 4);
    let cy = clamp(y, r + 4, this.worldH - r - 4);
    for (const b of this.buildings) {
      const res = circleRectResolve(cx, cy, r, b);
      cx = res.x; cy = res.y;
    }
    for (const v of (this.patrolVans || [])) {
      const res = circleRectResolve(cx, cy, r, v);
      cx = res.x; cy = res.y;
    }
    return { x: cx, y: cy };
  }

  getPlayerVisibility() {
    const p = this.player;
    let vis = 1.0;
    if (p.inShadow) vis *= 0.35;
    if (p.isCrouching) vis *= 0.65;
    else if (p.isSprinting) vis *= 1.45;
    if (p.inventory.isOverencumbered()) vis *= 1.25;
    vis *= p.equipment.getDetectionMultiplier();
    if (p.stats.stress > 60) vis *= 1 + ((p.stats.stress - 60) / 40) * 0.45;
    vis *= clamp(1 - (p.skills.getLevel("Stealth") - 1) * 0.06, 0.5, 1.0);
    vis *= clamp(this.getDaylight() + 0.35, 0.5, 1.15);
    if (this.blackout) vis *= 0.65;
    return clamp(vis, 0.15, 2.2);
  }

  emitNoise(x, y, radius) {
    for (const e of this.enemies) {
      const d = dist(x, y, e.x, e.y);
      const eff = radius * e.brain.faction.hear;
      if (d <= eff) e.brain.registerNoise(x, y, clamp((1 - d / eff) * 70, 15, 70));
    }
  }

  onPlayerSpotted(x, y, spotterName, heatGain) {
    this.wanted.lastKnownPos = { x, y };
    this.wanted.timeSinceSpotted = 0;
    this.wanted.addHeat(heatGain, this, true);
    this.notify(`Обнаружен (${spotterName})! Координаты переданы.`, "warning");
  }

  addMoney(delta) {
    this.player.money += delta;
    this.missions.checkProgress(this);
    if (this.player.money <= -500) {
      this.triggerLose("ПОЛНОЕ БАНКРОТСТВО", "Все счета заблокированы, долги перед подпольем невыплачиваемы. У вас не осталось средств к существованию.");
    }
  }

  damagePlayer(amount, source) {
    const armor = this.player.equipment.getStatSum("armor");
    const dmg = Math.max(2, amount * (1 - clamp(armor / 100, 0, 0.65)));
    this.player.stats.health = clamp(this.player.stats.health - dmg, 0, 100);
    this.player.stats.stress = clamp(this.player.stats.stress + dmg * 0.45, 0, 100);
    this.spawnEvidence("blood", "Следы крови");
    this.notify(`Ранение (${source}): -${Math.round(dmg)} HP!`, "danger");
    if (this.player.stats.health <= 0) {
      this.triggerLose("ГИБЕЛЬ", "Вы не пережили охоту. В сводке напишут: «Ликвидирован при оказании сопротивления».");
    }
  }

  spawnEvidence(type, label) {
    if (this.evidences.length >= 18) return;
    this.evidences.push({
      x: this.player.x + randRange(-10, 10), y: this.player.y + randRange(-10, 10),
      type, label, discovered: false,
      getPrompt() { return `[E] Уничтожить улику: ${this.label}`; }
    });
  }

  spawnWantedHunter(level) {
    if (this.enemies.length >= 34) return;
    const fac = level === 2 ? "RAVEN_DRONE" : level === 3 ? "RAT_INFORMANT" : level === 4 ? "BOAR_ENFORCER" : "WOLF_MERCENARY";
    const ang = Math.random() * Math.PI * 2;
    const sx = clamp(this.player.x + Math.cos(ang) * 560, 80, this.worldW - 80);
    const sy = clamp(this.player.y + Math.sin(ang) * 560, 80, this.worldH - 80);
    const e = new AIController(sx, sy, fac, [{ x: sx, y: sy }, { x: this.player.x, y: this.player.y }]);
    if (level >= 4) e.brain.registerAlert(this.player.x, this.player.y);
    this.enemies.push(e);
  }

  triggerSafehouseRaid() {
    if (!this.safehouses.length) return;
    const sh = this.safehouses[randInt(0, this.safehouses.length - 1)];
    if (sh.isFortified) {
      this.notify(`Рейд на «${sh.name}» провалился: штурмовики не нашли тайник!`, "info");
      return;
    }
    sh.isCompromised = true;
    const lost = Math.min(sh.stash.items.length, Math.max(1, Math.floor(sh.stash.items.length / 2)));
    for (let i = 0; i < lost; i++) sh.stash.items.pop();
    this.notify(`РЕЙД! Кабаны-штурмовики обыскали ${sh.name} (конфисковано: ${lost}).`, "danger");
  }

  useInventorySlot(idx) {
    const sl = this.player.inventory.slots[idx];
    if (!sl || sl.isEmpty()) return;
    const item = sl.item.data;
    if (item.isEquippable()) {
      const rem = this.player.inventory.removeItemAt(idx, 1);
      this.player.equipment.equipItem(rem, this.player.inventory);
      this.notify(`Экипировано: ${item.name}`, "info");
    } else if (item.isConsumable()) {
      if (item.effects.money) {
        this.addMoney(item.effects.money);
        this.notify(`Получено +${item.effects.money}$ наличными.`, "success");
      } else if (item.effects.jam_cameras) {
        let count = 0;
        for (const c of this.cameras) {
          if (dist(this.player.x, this.player.y, c.x, c.y) <= 460) { c.jamTimer = item.effects.jam_cameras; count++; }
        }
        this.notify(`Подавитель активирован! Заглушено камер: ${count}.`, "success");
      } else {
        const st = this.player.stats;
        if (item.effects.health) st.health = clamp(st.health + item.effects.health, 0, 100);
        if (item.effects.energy) st.energy = clamp(st.energy + item.effects.energy, 0, 100);
        if (item.effects.hunger) st.hunger = clamp(st.hunger + item.effects.hunger, 0, 100);
        if (item.effects.thirst) st.thirst = clamp(st.thirst + item.effects.thirst, 0, 100);
        if (item.effects.stress) st.stress = clamp(st.stress + item.effects.stress, 0, 100);
        if (item.category === "Medicine") this.player.skills.addXp("Medicine", 15, (m, s) => this.notify(m, s));
        this.notify(`Использовано: ${item.name}`, "info");
      }
      this.player.inventory.removeItemAt(idx, 1);
    } else {
      this.notify(`${item.name} нельзя использовать напрямую.`, "info");
    }
    this.missions.checkProgress(this);
    this.renderQuickbar();
    if (this.activeModal === "inventory") this.renderModal();
  }

  findNearestInteractable() {
    const p = this.player;
    let best = null, bestD = 64, bestType = "";
    const test = (arr, type) => {
      for (const obj of arr) {
        const d = dist(p.x, p.y, obj.x, obj.y);
        if (d < bestD) { bestD = d; best = obj; bestType = type; }
      }
    };
    test(this.containers, "container");
    test(this.safehouses, "safehouse");
    test(this.vendors, "vendor");
    test(this.cameras, "camera");
    test(this.evidences, "evidence");
    test(this.terminals, "terminal");
    return best ? { obj: best, type: bestType } : null;
  }

  interactNearest() {
    const hit = this.player.nearestInteractable;
    if (!hit) return;
    const { obj, type } = hit;
    const p = this.player;
    const stressFail = p.stats.stress > 50 ? ((p.stats.stress - 50) / 50) * 0.35 : 0;

    if (type === "container") {
      if (obj.isLocked) {
        const hasLP = p.inventory.hasItem("tool_lockpick", 1) || p.equipment.hasEquippedItem("tool_lockpick");
        const hasCB = p.inventory.hasItem("tool_crowbar", 1) || p.equipment.hasEquippedItem("tool_crowbar");
        let chance = 0.45 + p.skills.getLevel("Lockpicking") * 0.12 - obj.lockDifficulty * 0.12 - stressFail;
        if (hasLP) chance += 0.30;
        else if (hasCB) { chance += 0.40; this.emitNoise(obj.x, obj.y, 320); this.notify("Взлом ломиком создал шум!", "warning"); }
        if (Math.random() <= clamp(chance, 0.15, 0.98)) {
          obj.isLocked = false;
          p.skills.addXp("Lockpicking", 25 * obj.lockDifficulty, (m, s) => this.notify(m, s));
          this.notify(`Замок взломан: ${obj.name}`, "success");
        } else {
          p.stats.stress = clamp(p.stats.stress + 6, 0, 100);
          this.emitNoise(obj.x, obj.y, 140);
          this.notify("Неудачный взлом! Попробуйте снова.", "warning");
          return;
        }
      }
      this.openModal("inventory", obj);
    } else if (type === "vendor") {
      this.openModal("blackmarket", obj);
    } else if (type === "safehouse") {
      this.openModal("safehouse", obj);
    } else if (type === "evidence") {
      this.evidences = this.evidences.filter(e => e !== obj);
      p.skills.addXp("Stealth", 18, (m, s) => this.notify(m, s));
      this.wanted.addHeat(-8, this, false);
      this.missions.checkProgress(this, "clean_evidence");
      this.notify(`Улика уничтожена: ${obj.label}`, "info");
    } else if (type === "camera") {
      if (obj.disabled) return;
      const chance = clamp(0.55 + p.skills.getLevel("Hacking") * 0.10 + p.equipment.getStatSum("hacking_bonus") - stressFail, 0.2, 0.98);
      if (Math.random() <= chance) {
        obj.disabled = true;
        this.camerasDisabled++;
        p.skills.addXp("Hacking", 30, (m, s) => this.notify(m, s));
        this.missions.checkProgress(this, "disable_camera");
        this.notify("Камера наблюдения выведена из строя!", "success");
        if (this.camerasDisabled >= 5 && this.terminalsHacked >= 1) {
          this.triggerWin("СИСТЕМА СЛЕЖКИ УНИЧТОЖЕНА", "Вы вывели из строя узлы наблюдения и центральный сервер. Город ослеп, дело против вас стёрто.");
        }
      } else {
        p.stats.stress = clamp(p.stats.stress + 8, 0, 100);
        this.onPlayerSpotted(obj.x, obj.y, "Сбой взлома камеры", 18);
      }
    } else if (type === "terminal") {
      if (obj.mode === "port_escape") {
        const hasDocs = p.inventory.hasItem("doc_fake_docs", 1) || p.equipment.hasEquippedItem("doc_fake_docs");
        if (hasDocs && p.money >= 1000) {
          this.addMoney(-1000);
          this.triggerWin("ПОБЕГ ИЗ СТРАНЫ", "С поддельными документами и взяткой капитану грузового судна вы покидаете страну под покровом тумана.");
        } else this.notify("Для побега нужны Поддельные документы и 1000$.", "warning");
      } else if (obj.mode === "fake_death_clinic") {
        if (p.inventory.hasItem("tool_fake_death_kit", 1)) {
          p.inventory.removeItemById("tool_fake_death_kit", 1);
          this.triggerWin("ИНСЦЕНИРОВКА СМЕРТИ", "В городские архивы внесено свидетельство о вашей гибели. Преследование официально закрыто.");
        } else this.notify("Нужен Комплект инсценировки смерти (крафт или чёрный рынок).", "warning");
      } else {
        if (obj.hacked) {
          if (p.inventory.countCategory("Evidence") >= 3) {
            this.triggerWin("НЕВИНОВНОСТЬ ДОКАЗАНА", "Собранный компромат загружен через городской терминал в открытый доступ. Программа розыска свёрнута.");
          }
          return;
        }
        const chance = clamp(0.50 + p.skills.getLevel("Hacking") * 0.12 + p.equipment.getStatSum("hacking_bonus") - stressFail, 0.2, 0.98);
        if (Math.random() <= chance) {
          obj.hacked = true;
          this.terminalsHacked++;
          this.resistancePoints++;
          p.skills.addXp("Hacking", 45, (m, s) => this.notify(m, s));
          this.missions.checkProgress(this, "hack_terminal");
          this.notify(`Терминал взломан: ${obj.name}!`, "success");
          if (p.inventory.countCategory("Evidence") >= 3) {
            this.triggerWin("НЕВИНОВНОСТЬ ДОКАЗАНА", "Компромат опубликован через городской терминал. Программа розыска отменена.");
          } else if (this.resistancePoints >= 3 && p.skills.getLevel("Persuasion") >= 2) {
            this.triggerWin("ЛИДЕР ПОДПОЛЬНОГО СОПРОТИВЛЕНИЯ", "Взломанные узлы связи и сеть информаторов объединились под вашим руководством.");
          } else if (this.camerasDisabled >= 5) {
            this.triggerWin("СИСТЕМА СЛЕЖКИ УНИЧТОЖЕНА", "Городская сеть наблюдения выведена из строя.");
          }
        } else {
          p.stats.stress = clamp(p.stats.stress + 10, 0, 100);
          this.onPlayerSpotted(obj.x, obj.y, "Защита терминала", 25);
        }
      }
    }
  }

  triggerWin(title, desc) {
    if (this.isGameOver) return;
    this.isGameOver = true;
    this.openModal("end", { won: true, title, desc });
  }

  triggerLose(title, desc) {
    if (this.isGameOver) return;
    this.isGameOver = true;
    this.openModal("end", { won: false, title, desc });
  }

  notify(text, severity = "info") {
    const el = document.getElementById("notif-banner");
    el.textContent = text;
    el.style.color = severity === "danger" ? "#e07053" : severity === "warning" ? "#d4be68" : severity === "success" ? "#77b583" : "#d4d0c5";
    el.style.borderColor = severity === "danger" ? "#9b4e2b" : severity === "warning" ? "#b8a352" : "#595d60";
    el.classList.add("visible");
    this.notifTimer = 4.8;
  }

  // =========================================================
  // UPDATE LOOP
  // =========================================================
  loop(ts) {
    const dt = Math.min(0.05, (ts - this.lastTs) / 1000);
    this.lastTs = ts;
    if (this.inMainMenu) {
      this.renderMenuFx(dt, ts * 0.001);
    } else {
      if (!this.isPaused && !this.isGameOver && !this.activeModal) {
        this.update(dt);
      }
      this.render();
      this.renderMinimap();
    }
    requestAnimationFrame(t => this.loop(t));
  }

  renderMenuFx(dt, t) {
    if (!this.menuFxCtx || !this.menuFxCanvas) return;
    const ctx = this.menuFxCtx;
    const W = this.menuFxCanvas.width, H = this.menuFxCanvas.height;
    ctx.clearRect(0, 0, W, H);

    // Subtle warm pulse on the black van's headlight
    const pulse = 0.13 + Math.sin(t * 3.2) * 0.035;
    const hx = W * 0.715, hy = H * 0.53;
    const hl = ctx.createRadialGradient(hx, hy, 3, hx, hy, 125);
    hl.addColorStop(0, `rgba(255, 228, 155, ${pulse})`);
    hl.addColorStop(1, "rgba(255, 180, 70, 0)");
    ctx.fillStyle = hl;
    ctx.beginPath(); ctx.arc(hx, hy, 125, 0, Math.PI * 2); ctx.fill();

    // Subtle raindrop ripples in the wet asphalt puddle (bottom-left)
    for (let i = 0; i < 4; i++) {
      const prog = (t * 0.65 + i * 0.25) % 1;
      const rx = W * (0.20 + i * 0.045);
      const ry = H * (0.76 + (i % 2) * 0.05);
      ctx.strokeStyle = `rgba(210, 195, 160, ${(1 - prog) * 0.22})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(rx, ry, 4 + prog * 26, 1.5 + prog * 7, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Fine diagonal urban rain streaks
    ctx.strokeStyle = "rgba(195, 205, 215, 0.18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const d of this.menuRain) {
      d.x -= 85 * dt;
      d.y += 490 * dt;
      if (d.y > H + 20) { d.y = -20; d.x = Math.random() * (W + 180); }
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x - 3.5, d.y + d.l);
    }
    ctx.stroke();
  }

  update(dt) {
    // Time
    this.timeMinutes += dt * 2.0;
    while (this.timeMinutes >= 1440) {
      this.timeMinutes -= 1440;
      this.day++;
      this.notify(`Наступил День ${this.day}. Система поиска обновляет ориентировки.`, "info");
    }

    // Weather
    this.weatherTimer -= dt;
    if (this.weatherTimer <= 0) {
      this.weatherTimer = randRange(70, 130);
      const r = Math.random();
      this.weather = r < 0.4 ? "Дождь" : r < 0.7 ? "Туман" : r < 0.9 ? "Пасмурно" : "Редкое солнце";
    }
    if (this.weather === "Дождь") {
      for (const drop of this.rainDrops) {
        drop.x -= 95 * dt; drop.y += 520 * dt;
        if (drop.y > this.canvas.height + 20) { drop.y = -20; drop.x = Math.random() * (this.canvas.width + 200); }
      }
    }

    // World Events
    if (this.activeEvent) {
      this.activeEvent.timer -= dt;
      if (this.activeEvent.timer <= 0) {
        this.activeEvent = null;
        this.blackout = false;
        this.notify("Городское событие завершилось.", "info");
      }
    } else {
      this.eventCooldown -= dt;
      if (this.eventCooldown <= 0) {
        this.eventCooldown = randRange(65, 110);
        const list = [
          { id: "blackout", title: "Отключение электричества", desc: "Фонари и камеры временно отключены!", dur: 45 },
          { id: "sweep", title: "Полицейская облава", desc: "Патрули ускорены и внимательнее.", dur: 40 },
          { id: "protest", title: "Уличные протесты", desc: "Скрываться в городе проще.", dur: 50 },
          { id: "surveillance_upgrade", title: "Усиление слежки", desc: "Дальность камер и врагов повышена.", dur: 45 },
          { id: "crime_spike", title: "Всплеск преступности", desc: "Скидка 15% на чёрном рынке.", dur: 50 },
          { id: "transit_failure", title: "Транспортный сбой", desc: "Патрули движутся медленнее.", dur: 40 }
        ];
        const ev = list[randInt(0, list.length - 1)];
        this.activeEvent = { ...ev, timer: ev.dur };
        this.blackout = ev.id === "blackout";
        this.notify(`СОБЫТИЕ: ${ev.title} — ${ev.desc}`, "warning");
      }
    }

    // Player movement
    const p = this.player;
    let ix = 0, iy = 0;
    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) iy -= 1;
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) iy += 1;
    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) ix -= 1;
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) ix += 1;
    const len = Math.hypot(ix, iy);
    if (len > 0) { ix /= len; iy /= len; }

    p.isCrouching = this.keys.has("KeyC") || this.keys.has("ControlLeft") || this.keys.has("ControlRight");
    p.isSprinting = (this.keys.has("ShiftLeft") || this.keys.has("ShiftRight")) && len > 0 && !p.isCrouching && p.stats.energy > 5;

    let speed = p.isSprinting ? 275 : p.isCrouching ? 105 : 175;
    speed += (p.skills.getLevel("Athletics") - 1) * 10 + p.equipment.getStatSum("speed_bonus");
    if (p.stats.energy < 25) speed *= 0.72;
    else if (p.stats.energy < 50) speed *= 0.88;
    if (p.inventory.isOverencumbered()) speed *= 0.68;

    p.vx = ix * speed; p.vy = iy * speed;
    const res = this.resolveWorldCollision(p.x + p.vx * dt, p.y + p.vy * dt, 11);
    p.x = res.x; p.y = res.y;

    // Shadow check
    p.inShadow = this.shadows.some(s => p.x >= s.x && p.x <= s.x + s.w && p.y >= s.y && p.y <= s.y + s.h);

    // Mouse aim in world coords
    const wx = this.camera.x - this.canvas.width / 2 + this.mouse.x;
    const wy = this.camera.y - this.canvas.height / 2 + this.mouse.y;
    p.angle = Math.atan2(wy - p.y, wx - p.x);

    // Skill XP & Footsteps & Evidence
    if (len > 0) {
      if (p.isSprinting) { p.skills.addXp("Athletics", dt * 4.5, (m, s) => this.notify(m, s)); p.skills.addXp("Endurance", dt * 2.5); }
      else if (p.isCrouching) p.skills.addXp("Stealth", dt * 3.0, (m, s) => this.notify(m, s));

      p.noiseTimer += dt;
      if (p.noiseTimer >= 0.45) {
        p.noiseTimer = 0;
        const nr = (p.isSprinting ? 250 : p.isCrouching ? 35 : 95) * p.equipment.getNoiseMultiplier();
        if (nr > 40) this.emitNoise(p.x, p.y, nr);
      }
    }
    p.evidenceTimer += dt;
    if (p.evidenceTimer >= 14 && (p.isSprinting || p.stats.health < 55)) {
      p.evidenceTimer = 0;
      this.spawnEvidence(p.stats.health < 55 ? "blood" : "footprints", p.stats.health < 55 ? "Следы крови" : "Следы бега");
    }

    // Survival
    const endF = Math.max(0.5, 1 - (p.skills.getLevel("Endurance") - 1) * 0.06);
    p.stats.hunger = clamp(p.stats.hunger + 0.35 * dt * endF, 0, 100);
    p.stats.thirst = clamp(p.stats.thirst + 0.50 * dt * endF, 0, 100);
    let eDelta = p.isSprinting ? -14 * endF * (p.inventory.isOverencumbered() ? 1.65 : 1) : 6.5 * (p.stats.thirst > 65 ? 0.35 : 1) * (p.inventory.isOverencumbered() ? 0.5 : 1);
    if (p.stats.hunger > 70) eDelta -= 4.5;
    p.stats.energy = clamp(p.stats.energy + eDelta * dt, 0, 100);
    if (p.stats.hunger >= 98 || p.stats.thirst >= 98) p.stats.health = clamp(p.stats.health - 1.8 * dt, 0, 100);

    const inDanger = this.wanted.timeSinceSpotted < 8;
    p.stats.stress = clamp(p.stats.stress + (inDanger ? 4.5 : (p.stats.hunger > 80 || p.stats.thirst > 80 ? 0.6 : -0.8)) * dt, 0, 100);
    if (p.stats.health <= 0) this.triggerLose("ГИБЕЛЬ", "Истощение и ранения оказались смертельными.");
    if (p.stats.stress >= 100) this.triggerLose("ПСИХИЧЕСКИЙ СРЫВ", "Постоянная слежка и паранойя сломали вас. Вы сдались патрулю в состоянии паники.");

    // Cameras
    for (const c of this.cameras) {
      if (c.jamTimer > 0) { c.jamTimer = Math.max(0, c.jamTimer - dt); continue; }
      if (c.disabled || this.blackout) continue;
      c.phase += dt * 0.7;
      c.angle = c.baseAngle + Math.sin(c.phase) * (35 * Math.PI / 180);
      const dd = dist(c.x, c.y, p.x, p.y);
      const rng = c.range * (this.activeEvent?.id === "surveillance_upgrade" ? 1.35 : 1);
      if (dd <= rng && Math.abs(wrapAngle(Math.atan2(p.y - c.y, p.x - c.x) - c.angle)) <= (c.fov * Math.PI / 360) && this.hasLineOfSight(c.x, c.y, p.x, p.y)) {
        c.alert += dt * 1.15 * this.getPlayerVisibility() * (this.wanted.wantedLevel >= 2 ? 1 : 0.45);
        if (c.alert >= 1) { c.alert = 0; this.onPlayerSpotted(p.x, p.y, "Камера наблюдения", 28); }
      } else c.alert = Math.max(0, c.alert - dt * 0.5);
    }

    // Enemies & Wanted & Reinforcements
    for (const e of this.enemies) e.tick(dt, this);
    this.wanted.tick(dt, this);
    if (this.wanted.wantedLevel >= 2) {
      this.reinforcementTimer -= dt;
      if (this.reinforcementTimer <= 0) {
        this.reinforcementTimer = Math.max(18, 42 - this.wanted.wantedLevel * 5);
        this.spawnWantedHunter(this.wanted.wantedLevel);
      }
    }

    // Autosave
    this.saveManager.autosaveTimer -= dt;
    if (this.saveManager.autosaveTimer <= 0) {
      this.saveManager.autosaveTimer = 90;
      this.saveManager.save("autosave", this, true);
    }

    // Camera follow + stress shake
    this.camera.x += (p.x - this.camera.x) * clamp(dt * 7, 0, 1);
    this.camera.y += (p.y - this.camera.y) * clamp(dt * 7, 0, 1);
    const shake = p.stats.stress > 55 ? ((p.stats.stress - 55) / 45) * 5.5 : 0;
    this.camera.shakeX = shake ? randRange(-shake, shake) : 0;
    this.camera.shakeY = shake ? randRange(-shake, shake) : 0;

    // Nearest interactable
    p.nearestInteractable = this.findNearestInteractable();

    // Notification fade
    if (this.notifTimer > 0) {
      this.notifTimer -= dt;
      if (this.notifTimer <= 0) document.getElementById("notif-banner").classList.remove("visible");
    }

    this.hudTick += dt;
    if (this.hudTick >= 0.12) { this.hudTick = 0; this.updateHUD(); }
  }

  // =========================================================
  // RENDERING (Dark Urban Realism Top-Down Canvas)
  // =========================================================
  render() {
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;
    ctx.fillStyle = "#121417";
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    const camX = Math.round(this.camera.x - W / 2 + this.camera.shakeX);
    const camY = Math.round(this.camera.y - H / 2 + this.camera.shakeY);
    ctx.translate(-camX, -camY);

    // 1. Districts ground
    for (const d of this.db.districts) {
      ctx.fillStyle = d.ground;
      ctx.fillRect(d.rect.x, d.rect.y, d.rect.w, d.rect.h);
      ctx.strokeStyle = "#16181c";
      ctx.lineWidth = 4;
      ctx.strokeRect(d.rect.x, d.rect.y, d.rect.w, d.rect.h);
    }

    // 2. Asphalt roads & worn dashes
    for (const r of this.roads) {
      ctx.fillStyle = "#1b1e22";
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = "rgba(130, 120, 78, 0.45)";
      ctx.lineWidth = 2;
      ctx.setLineDash([24, 28]);
      ctx.beginPath();
      if (r.w > r.h) { ctx.moveTo(r.x, r.y + r.h / 2); ctx.lineTo(r.x + r.w, r.y + r.h / 2); }
      else { ctx.moveTo(r.x + r.w / 2, r.y); ctx.lineTo(r.x + r.w / 2, r.y + r.h); }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 3. Shadow stealth zones
    for (const s of this.shadows) {
      ctx.fillStyle = "rgba(8, 10, 12, 0.52)";
      ctx.fillRect(s.x, s.y, s.w, s.h);
      ctx.strokeStyle = "rgba(70, 82, 86, 0.35)";
      ctx.lineWidth = 1;
      ctx.strokeRect(s.x, s.y, s.w, s.h);
    }

    // 4. Buildings
    for (const b of this.buildings) {
      if (b.x + b.w < camX - 60 || b.x > camX + W + 60 || b.y + b.h < camY - 60 || b.y > camY + H + 60) continue;
      ctx.fillStyle = "rgba(6, 7, 9, 0.5)";
      ctx.fillRect(b.x + 8, b.y + 8, b.w, b.h);
      ctx.fillStyle = b.color;
      ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.strokeStyle = "#14161a";
      ctx.lineWidth = 3;
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.fillStyle = "rgba(0, 0, 0, 0.16)";
      ctx.fillRect(b.x + 12, b.y + 12, b.w - 24, b.h - 24);
      // Lit apartment/shop windows
      for (let wx = b.x + 18; wx < b.x + b.w - 24; wx += 30) {
        ctx.fillStyle = (!this.blackout && Math.floor(wx) % 3 === 0) ? "rgba(184, 163, 82, 0.55)" : "#181c20";
        ctx.fillRect(wx, b.y + b.h - 9, 13, 5);
      }
    }

    // 5. Containers, Safehouses, Vendors, Terminals, Evidences
    for (const c of this.containers) {
      ctx.fillStyle = c.isLocked ? "#6e432c" : c.items.length ? "#4f483d" : "#323539";
      ctx.fillRect(c.x - 14, c.y - 10, 28, 20);
      ctx.strokeStyle = "#121417"; ctx.lineWidth = 2; ctx.strokeRect(c.x - 14, c.y - 10, 28, 20);
      if (c.isLocked || c.items.length) {
        ctx.fillStyle = "#b8a352"; ctx.fillRect(c.x - 3, c.y - 3, 6, 6);
      }
    }

    for (const sh of this.safehouses) {
      ctx.fillStyle = sh.isCompromised ? "#6e3623" : "#2b3d30";
      ctx.fillRect(sh.x - 22, sh.y - 16, 44, 32);
      ctx.strokeStyle = sh.isFortified ? "#b8a352" : "#74797d"; ctx.lineWidth = 2;
      ctx.strokeRect(sh.x - 22, sh.y - 16, 44, 32);
      ctx.fillStyle = "#b8a352";
      ctx.beginPath(); ctx.moveTo(sh.x - 12, sh.y); ctx.lineTo(sh.x, sh.y - 11); ctx.lineTo(sh.x + 12, sh.y); ctx.closePath(); ctx.fill();
    }

    for (const v of this.vendors) {
      ctx.fillStyle = "#5c3a24";
      ctx.beginPath(); ctx.arc(v.x, v.y, 13, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#b8a352"; ctx.lineWidth = 1.8; ctx.stroke();
      ctx.fillStyle = "#181b1f"; ctx.beginPath(); ctx.arc(v.x, v.y - 2, 5.5, 0, Math.PI * 2); ctx.fill();
    }

    for (const t of this.terminals) {
      ctx.fillStyle = t.mode === "port_escape" ? "#b8a352" : t.mode === "fake_death_clinic" ? "#9b4e2b" : t.hacked ? "#2b3d30" : "#3b5166";
      ctx.fillRect(t.x - 13, t.y - 13, 26, 26);
      ctx.strokeStyle = "#121417"; ctx.lineWidth = 2; ctx.strokeRect(t.x - 13, t.y - 13, 26, 26);
      ctx.fillStyle = "#181b1f"; ctx.fillRect(t.x - 7, t.y - 7, 14, 9);
    }

    for (const ev of this.evidences) {
      ctx.fillStyle = ev.type === "blood" ? "rgba(135, 48, 28, 0.7)" : "rgba(184, 163, 82, 0.65)";
      ctx.beginPath(); ctx.arc(ev.x, ev.y, 5, 0, Math.PI * 2); ctx.fill();
    }

    // 6. Surveillance Cameras & Cones
    for (const c of this.cameras) {
      if (!c.disabled && !this.blackout && c.jamTimer <= 0) {
        const half = (c.fov * Math.PI) / 360;
        ctx.fillStyle = c.alert > 0.25 ? "rgba(155, 78, 43, 0.28)" : "rgba(184, 163, 82, 0.14)";
        ctx.beginPath(); ctx.moveTo(c.x, c.y);
        ctx.arc(c.x, c.y, c.range, c.angle - half, c.angle + half);
        ctx.closePath(); ctx.fill();
      }
      ctx.fillStyle = c.disabled ? "#25272a" : "#44494f";
      ctx.beginPath(); ctx.arc(c.x, c.y, 7, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#121417"; ctx.lineWidth = 1.5; ctx.stroke();
    }

    // 6.5. Parked Black Patrol Vans (like reference photo)
    for (const v of this.patrolVans) {
      if (v.x + v.w < camX - 180 || v.x > camX + W + 180 || v.y + v.h < camY - 180 || v.y > camY + H + 180) continue;
      // Headlight beam
      if (!this.blackout) {
        const hx = v.dir > 0 ? v.x + v.w : v.x;
        const hy = v.y + v.h * 0.5;
        const beam = ctx.createRadialGradient(hx, hy, 4, hx + v.dir * 65, hy, 130);
        beam.addColorStop(0, "rgba(255, 232, 165, 0.48)");
        beam.addColorStop(1, "rgba(255, 200, 100, 0)");
        ctx.fillStyle = beam;
        ctx.beginPath();
        ctx.moveTo(hx, hy - 12);
        ctx.lineTo(hx + v.dir * 145, hy - 48);
        ctx.lineTo(hx + v.dir * 145, hy + 48);
        ctx.lineTo(hx, hy + 12);
        ctx.closePath();
        ctx.fill();
      }
      // Van shadow & black chassis
      ctx.fillStyle = "rgba(0,0,0,0.5)";
      ctx.fillRect(v.x + 4, v.y + 5, v.w, v.h);
      ctx.fillStyle = "#171a1f";
      ctx.beginPath(); ctx.roundRect(v.x, v.y, v.w, v.h, 6); ctx.fill();
      ctx.strokeStyle = "#0b0d10"; ctx.lineWidth = 2; ctx.stroke();
      // Roof & dark tinted windows
      ctx.fillStyle = "#22272e";
      ctx.fillRect(v.x + 12, v.y + 5, v.w - 24, v.h - 10);
      ctx.fillStyle = "#11161c";
      const wx = v.dir > 0 ? v.x + v.w - 18 : v.x + 6;
      ctx.fillRect(wx, v.y + 4, 12, v.h - 8);
      // Warm amber/white headlights
      if (!this.blackout) {
        ctx.fillStyle = "#fff1c2";
        const lx = v.dir > 0 ? v.x + v.w - 3 : v.x + 1;
        ctx.fillRect(lx, v.y + 4, 3, 6);
        ctx.fillRect(lx, v.y + v.h - 10, 3, 6);
      }
    }

    // 7. Enemies (Detailed 3/4 Anthropomorphic Tactical Sprites matching reference)
    for (const e of this.enemies) {
      if (e.x < camX - 380 || e.x > camX + W + 380 || e.y < camY - 380 || e.y > camY + H + 380) continue;
      const f = e.brain.faction;
      const half = (f.fov * Math.PI) / 360;
      const S = EnemyBrain.STATES;
      ctx.fillStyle = (e.brain.state === S.CHASE || e.brain.state === S.COMBAT) ? "rgba(170, 68, 40, 0.24)" :
        [S.SUSPICIOUS, S.INVESTIGATE, S.SEARCH].includes(e.brain.state) ? "rgba(184, 163, 82, 0.18)" : "rgba(130, 140, 145, 0.10)";
      ctx.beginPath(); ctx.moveTo(e.x, e.y);
      ctx.arc(e.x, e.y, f.range, e.angle - half, e.angle + half);
      ctx.closePath(); ctx.fill();

      this.drawEnemySprite(ctx, e);

      if (e.brain.state === S.CHASE || e.brain.state === S.COMBAT) {
        ctx.fillStyle = "#c74e2c"; ctx.beginPath(); ctx.arc(e.x, e.y - 30, 4, 0, Math.PI * 2); ctx.fill();
      } else if ([S.SUSPICIOUS, S.INVESTIGATE, S.SEARCH].includes(e.brain.state)) {
        ctx.fillStyle = "#b8a352"; ctx.beginPath(); ctx.arc(e.x, e.y - 30, 3.5, 0, Math.PI * 2); ctx.fill();
      }
    }

    // 8. Player (Matching 3/4 Urban Survivor Sprite)
    this.drawPlayerSprite(ctx, this.player);

    // 9. Street lamps warm sodium glow
    if (!this.blackout) {
      for (const l of this.lamps) {
        if (l.x < camX - 180 || l.x > camX + W + 180 || l.y < camY - 180 || l.y > camY + H + 180) continue;
        const g = ctx.createRadialGradient(l.x, l.y, 4, l.x, l.y, 145);
        g.addColorStop(0, "rgba(195, 175, 95, 0.22)");
        g.addColorStop(1, "rgba(195, 175, 95, 0)");
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(l.x, l.y, 145, 0, Math.PI * 2); ctx.fill();
      }
    }

    ctx.restore();

    // 10. Day/Night Darkness + Vignette + Weather
    const darkness = clamp(0.68 - this.getDaylight() * 0.62 + (this.blackout ? 0.22 : 0), 0.1, 0.72);
    const vig = ctx.createRadialGradient(W / 2, H / 2, 110, W / 2, H / 2, Math.max(W, H) * 0.68);
    vig.addColorStop(0, `rgba(10, 12, 15, ${darkness * 0.25})`);
    vig.addColorStop(1, `rgba(8, 10, 13, ${darkness})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, W, H);

    if (this.weather === "Дождь") {
      ctx.strokeStyle = "rgba(175, 188, 200, 0.24)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const drop of this.rainDrops) {
        ctx.moveTo(drop.x, drop.y);
        ctx.lineTo(drop.x - 4, drop.y + 18);
      }
      ctx.stroke();
    } else if (this.weather === "Туман") {
      ctx.fillStyle = "rgba(88, 98, 96, 0.20)";
      ctx.fillRect(0, 0, W, H);
    }
  }

  renderMinimap() {
    const ctx = this.miniCtx;
    const W = this.miniCanvas.width, H = this.miniCanvas.height;
    ctx.fillStyle = "#0e1013"; ctx.fillRect(0, 0, W, H);
    const sx = (W - 8) / this.worldW, sy = (H - 8) / this.worldH;
    for (const d of this.db.districts) {
      ctx.fillStyle = d.ground;
      ctx.fillRect(4 + d.rect.x * sx, 4 + d.rect.y * sy, d.rect.w * sx, d.rect.h * sy);
      ctx.strokeStyle = "#3e4246"; ctx.lineWidth = 1;
      ctx.strokeRect(4 + d.rect.x * sx, 4 + d.rect.y * sy, d.rect.w * sx, d.rect.h * sy);
    }
    for (const sh of this.safehouses) { ctx.fillStyle = "#4e7a56"; ctx.fillRect(2 + sh.x * sx, 2 + sh.y * sy, 4, 4); }
    for (const v of this.vendors) { ctx.fillStyle = "#b8a352"; ctx.beginPath(); ctx.arc(4 + v.x * sx, 4 + v.y * sy, 2.5, 0, Math.PI * 2); ctx.fill(); }
    for (const t of this.terminals) { ctx.fillStyle = "#5a82a8"; ctx.fillRect(2 + t.x * sx, 2 + t.y * sy, 4, 4); }

    const radarR = 480 + this.player.equipment.getStatSum("radar_range_bonus");
    for (const e of this.enemies) {
      if (dist(this.player.x, this.player.y, e.x, e.y) <= radarR) {
        ctx.fillStyle = "#c75030"; ctx.beginPath(); ctx.arc(4 + e.x * sx, 4 + e.y * sy, 2.2, 0, Math.PI * 2); ctx.fill();
      }
    }
    if (this.player.inventory.hasItem("elec_scanner", 1)) {
      for (const c of this.cameras) {
        if (!c.disabled) { ctx.fillStyle = "#b8a352"; ctx.fillRect(3 + c.x * sx, 3 + c.y * sy, 2.5, 2.5); }
      }
    }
    ctx.fillStyle = "#ece7da"; ctx.beginPath(); ctx.arc(4 + this.player.x * sx, 4 + this.player.y * sy, 3.2, 0, Math.PI * 2); ctx.fill();
  }

  // =========================================================
  // HUD & MODALS
  // =========================================================
  updateHUD() {
    const p = this.player, st = p.stats;
    const setBar = (id, v) => {
      document.getElementById("bar-" + id).style.width = `${clamp(v, 0, 100)}%`;
      document.getElementById("val-" + id).textContent = Math.round(v);
    };
    setBar("hp", st.health); setBar("en", st.energy); setBar("hu", st.hunger); setBar("th", st.thirst); setBar("st", st.stress);
    document.getElementById("money-val").textContent = `${p.money}$`;

    const badge = document.getElementById("stealth-badge");
    badge.textContent = p.inShadow ? "В ТЕНИ" : p.isCrouching ? "СКРЫТНО" : p.isSprinting ? "ШУМ!" : "ОТКРЫТ";
    badge.style.color = p.inShadow ? "#669c70" : p.isSprinting ? "#c96f44" : "#8a8f94";

    const d = this.getDistrictAt(p.x, p.y);
    document.getElementById("district-name").textContent = `${d.name} (Оп.${d.danger})`;
    document.getElementById("time-weather").textContent = `${this.getTimeString()} · ${this.weather}`;
    document.getElementById("event-status").textContent = this.activeEvent ? `Событие: ${this.activeEvent.title}` : "";

    const w = this.wanted;
    document.getElementById("wanted-stars").textContent = "★".repeat(w.wantedLevel) + "☆".repeat(5 - w.wantedLevel);
    document.getElementById("wanted-desc").textContent = `Ур. ${w.wantedLevel} (${Math.round(w.heat)}) · ${w.getLevelTitle()}`;

    const tr = this.missions.getTracked();
    document.getElementById("mission-tracker").textContent = tr ? `Цель: ${tr.title} (${tr.progress}/${tr.required_count})` : "Нет активной цели.";

    const promptEl = document.getElementById("interact-prompt");
    if (p.nearestInteractable) {
      const { obj, type } = p.nearestInteractable;
      let txt = obj.getPrompt ? obj.getPrompt() : "";
      if (type === "terminal") {
        txt = obj.mode === "port_escape" ? "[E] Порт: Сбежать из страны (Подд.док. + 1000$)" :
          obj.mode === "fake_death_clinic" ? "[E] Клиника: Инсценировать смерть (Комплект)" :
            obj.hacked ? `${obj.name} (взломан)` : `[E] Взломать: ${obj.name}`;
      }
      promptEl.textContent = txt;
      promptEl.style.display = "block";
    } else promptEl.style.display = "none";
  }

  renderQuickbar() {
    const qb = document.getElementById("quickbar");
    qb.innerHTML = "";
    for (let i = 0; i < 5; i++) {
      const sl = this.player.inventory.slots[i];
      const div = document.createElement("div");
      div.className = "qslot";
      div.innerHTML = `<span class="qslot-key">[${i + 1}]</span> <span>${sl && !sl.isEmpty() ? `${sl.item.data.name} x${sl.item.quantity}` : "—"}</span>`;
      div.onclick = () => this.useInventorySlot(i);
      qb.appendChild(div);
    }
  }

  openModal(type, ctx = null) {
    this.activeModal = type;
    this.modalContext = ctx;
    document.getElementById("modal-backdrop").classList.add("open");
    document.getElementById("modal-close-btn").style.display = type === "end" ? "none" : "inline-block";
    this.renderModal();
  }

  closeModal() {
    if (this.isGameOver) return;
    this.activeModal = null;
    this.modalContext = null;
    document.getElementById("modal-backdrop").classList.remove("open");
    this.renderQuickbar();
    this.updateHUD();
  }

  renderModal() {
    const titleEl = document.getElementById("modal-title");
    const body = document.getElementById("modal-body");
    const p = this.player;

    if (this.activeModal === "inventory") {
      const cont = this.modalContext;
      const inv = p.inventory;
      const eq = p.equipment;
      titleEl.textContent = `ИНВЕНТАРЬ И ЭКИПИРОВКА — Вес: ${inv.getCurrentWeight().toFixed(1)}/${inv.getMaxWeight().toFixed(1)} кг${inv.isOverencumbered() ? " [ПЕРЕГРУЗ!]" : ""}`;

      const cats = ["All", "Food", "Drink", "Medicine", "Clothes", "Documents", "Electronics", "Tools", "Valuables", "Evidence"];
      const filtered = inv.getFilteredSlots(this.invFilter, this.invSearch);

      body.innerHTML = `
        <div class="toolbar">
          <input id="inv-search" type="text" placeholder="Поиск предмета..." value="${this.invSearch}" style="flex:1;min-width:150px;" />
          <select id="inv-cat">${cats.map(c => `<option value="${c}" ${c === this.invFilter ? "selected" : ""}>${c}</option>`).join("")}</select>
          <button class="btn" onclick="window.game.sortInv('category')">Сорт: Кат.</button>
          <button class="btn" onclick="window.game.sortInv('name')">Имя</button>
          <button class="btn" onclick="window.game.sortInv('weight')">Вес</button>
          <button class="btn" onclick="window.game.sortInv('price')">Цена</button>
        </div>
        <div class="${cont ? "grid-3" : "grid-2"}">
          <div class="list-box">
            <div class="section-heading">Рюкзак (${inv.slots.filter(s => !s.isEmpty()).length}/${inv.getMaxSlots()})</div>
            ${filtered.length ? filtered.map(sl => `
              <div class="item-row">
                <div class="item-info">
                  <div class="item-name" style="color:${sl.item.data.getRarityColor()}">[${sl.index + 1}] ${sl.item.data.name} x${sl.item.quantity}</div>
                  <div class="item-desc">${sl.item.data.description} (${sl.item.getTotalWeight().toFixed(1)}кг · ${sl.item.data.price}$)</div>
                </div>
                <div class="row-actions">
                  <button class="btn btn-accent" onclick="window.game.useInventorySlot(${sl.index})">${sl.item.data.isEquippable() ? "Надеть" : "Исп."}</button>
                  ${cont ? `<button class="btn" onclick="window.game.transferToContainer(${sl.index})">→</button>` : ""}
                  <button class="btn btn-danger" onclick="window.game.dropSlot(${sl.index})">×</button>
                </div>
              </div>`).join("") : `<div class="item-desc">Нет предметов по фильтру.</div>`}
          </div>
          <div class="list-box">
            <div class="section-heading">Экипировка (Маскировка: ${eq.getActiveDisguise()})</div>
            ${EquipmentComponent.SLOTS.map(sn => {
              const it = eq.equipped[sn];
              return `<div class="item-row">
                <div class="item-info">
                  <div class="item-name">${EquipmentComponent.LABELS[sn]}: <span style="color:${it ? it.data.getRarityColor() : "#6f7479"}">${it ? it.data.name : "—"}</span></div>
                </div>
                ${it ? `<button class="btn" onclick="window.game.unequip('${sn}')">Снять</button>` : ""}
              </div>`;
            }).join("")}
          </div>
          ${cont ? `
          <div class="list-box">
            <div class="section-heading">Контейнер: ${cont.name}</div>
            ${cont.items.length ? cont.items.map((it, idx) => `
              <div class="item-row">
                <div class="item-info">
                  <div class="item-name" style="color:${it.data.getRarityColor()}">${it.data.name} x${it.quantity}</div>
                  <div class="item-desc">${it.data.category}</div>
                </div>
                <button class="btn btn-accent" onclick="window.game.takeFromContainer(${idx})">Взять</button>
              </div>`).join("") : `<div class="item-desc">Пусто.</div>`}
          </div>` : ""}
        </div>`;

      document.getElementById("inv-search").oninput = e => { this.invSearch = e.target.value; this.renderModal(); };
      document.getElementById("inv-cat").onchange = e => { this.invFilter = e.target.value; this.renderModal(); };

    } else if (this.activeModal === "crafting") {
      titleEl.textContent = "КРАФТ И ПОДПОЛЬНАЯ МАСТЕРСКАЯ";
      body.innerHTML = `<div class="list-box">${this.crafting.recipes.map(r => {
        const chk = this.crafting.canCraft(r, p.inventory, p.skills, this.db);
        const ings = r.ingredients.map(i => `${this.db.items.get(i.item_id)?.name || i.item_id} x${i.quantity}`).join(", ");
        return `<div class="item-row">
          <div class="item-info">
            <div class="item-name">${r.name}</div>
            <div class="item-desc">${r.description} · Нужно: ${ings} · <span style="color:${chk.ok ? "#77b583" : "#c96f44"}">${chk.reason}</span></div>
          </div>
          <button class="btn btn-accent" ${chk.ok ? "" : "disabled"} onclick="window.game.craftById('${r.id}')">Создать</button>
        </div>`;
      }).join("")}</div>`;

    } else if (this.activeModal === "blackmarket") {
      const v = this.modalContext;
      const pers = p.skills.getLevel("Persuasion");
      const mult = this.wanted.getBlackMarketMultiplier();
      const crime = this.activeEvent?.id === "crime_spike";
      titleEl.textContent = `ЧЁРНЫЙ РЫНОК — ${v.name} · Наличные: ${p.money}$ (Наценка розыска x${mult.toFixed(2)})`;
      const allBuy = [...v.stockIds, ...v.rareOrderIds];
      body.innerHTML = `<div class="grid-2">
        <div class="list-box">
          <div class="section-heading">Купить / Заказать редкое</div>
          ${allBuy.map(id => {
            const it = this.db.items.get(id);
            const price = v.getBuyPrice(it, mult, pers, crime);
            const rare = v.rareOrderIds.includes(id) ? " [ЗАКАЗ]" : "";
            return `<div class="item-row">
              <div class="item-info">
                <div class="item-name" style="color:${it.getRarityColor()}">${it.name}${rare} — ${price}$</div>
                <div class="item-desc">${it.description}</div>
              </div>
              <button class="btn btn-accent" onclick="window.game.buyItem('${id}')">Купить</button>
            </div>`;
          }).join("")}
        </div>
        <div class="list-box">
          <div class="section-heading">Продать из инвентаря</div>
          ${p.inventory.slots.filter(s => !s.isEmpty()).map(sl => {
            const price = v.getSellPrice(sl.item.data, pers);
            return `<div class="item-row">
              <div class="item-info"><div class="item-name">${sl.item.data.name} x${sl.item.quantity} (+${price}$)</div></div>
              <button class="btn" onclick="window.game.sellSlot(${sl.index})">Продать</button>
            </div>`;
          }).join("")}
        </div>
      </div>`;

    } else if (this.activeModal === "safehouse") {
      const sh = this.modalContext;
      titleEl.textContent = sh.name;
      body.innerHTML = `
        <div class="list-box" style="display:flex;flex-direction:column;gap:8px;">
          <div class="item-desc">${sh.isFortified ? "Убежище защищено скрытым тайником от рейдов." : "Уязвимо для рейдов кабанов-штурмовиков при розыске 4+."} ${sh.isCompromised ? "[БЫЛ РЕЙД]" : ""}</div>
          <div class="item-desc">Предметов в тайнике: ${sh.stash.items.length}</div>
          <button class="btn btn-accent" onclick="window.game.safehouseSleep()">Поспать 6 часов (восстановить энергию, снизить стресс и розыск)</button>
          <button class="btn" onclick="window.game.openModal('inventory', window.game.modalContext.stash)">Открыть тайник убежища</button>
          <button class="btn" onclick="window.game.openModal('crafting')">Верстак (Крафт)</button>
          <button class="btn" onclick="window.game.fortifySafehouse()">Укрепить тайник (нужен Набор тайника)</button>
        </div>`;

    } else if (this.activeModal === "missions") {
      titleEl.textContent = "ЗАДАНИЯ, НАВЫКИ И ПУТИ ПОБЕДЫ";
      body.innerHTML = `
        <div class="toolbar">
          <button class="btn btn-accent" onclick="window.game.missions.generateProcedural(window.game.day); window.game.renderModal();">+ Сгенерировать задание</button>
        </div>
        <div class="grid-2">
          <div class="list-box">
            <div class="section-heading">Активные задания</div>
            ${this.missions.active.map(m => `
              <div class="item-row">
                <div class="item-info">
                  <div class="item-name">[${m.category}] ${m.title} ${m.id === this.missions.trackedId ? "★" : ""} (${m.progress}/${m.required_count})</div>
                  <div class="item-desc">${m.description} · Награда: ${m.reward_money}$</div>
                </div>
                <button class="btn" onclick="window.game.missions.trackedId='${m.id}'; window.game.renderModal(); window.game.updateHUD();">Отсл.</button>
              </div>`).join("")}
          </div>
          <div class="list-box">
            <div class="section-heading">Навыки (прокачка действием)</div>
            ${SkillComponent.NAMES.map(n => `
              <div class="item-row">
                <div class="item-name">${p.skills.getLabel(n)}</div>
                <div class="item-desc">Ур. ${p.skills.getLevel(n)} (${Math.floor(p.skills.xp[n])}/${p.skills.getNextXp(n)} XP)</div>
              </div>`).join("")}
          </div>
        </div>
        <div class="win-guide">
          <strong>5 способов победить:</strong><br/>
          1) <b>Доказать невиновность:</b> соберите 3 улики (офисы/склады) и взломайте терминал.<br/>
          2) <b>Сбежать из страны:</b> Поддельные документы + 1000$ на причале в Порту.<br/>
          3) <b>Уничтожить слежку:</b> отключите 5 камер + взломайте 1 терминал.<br/>
          4) <b>Возглавить сопротивление:</b> взломайте 3 терминала + Убеждение ур. 2.<br/>
          5) <b>Инсценировать смерть:</b> Комплект инсценировки в подпольной клинике Трущоб.
        </div>`;

    } else if (this.activeModal === "pause") {
      titleEl.textContent = this.inMainMenu ? "СОХРАНЕНИЯ" : "ПАУЗА — СОХРАНЕНИЯ";
      const slots = ["autosave", "slot_1", "slot_2", "slot_3"];
      body.innerHTML = `
        <div class="list-box" style="display:flex;flex-direction:column;gap:8px;">
          ${slots.map(s => {
            const meta = this.saveManager.getInfo(s);
            return `<div class="item-row">
              <div class="item-info">
                <div class="item-name">${s.toUpperCase()}</div>
                <div class="item-desc">${meta ? `${meta.time} · Розыск ${meta.wanted} · ${meta.money}$ (${meta.savedAt})` : "Пустой слот"}</div>
              </div>
              <div class="row-actions">
                ${s !== "autosave" && !this.inMainMenu ? `<button class="btn btn-accent" onclick="window.game.saveManager.save('${s}', window.game); window.game.renderModal();">Сохранить</button>` : ""}
                <button class="btn" ${meta ? "" : "disabled"} onclick="if(window.game.saveManager.load('${s}', window.game)) { window.game.closeModal(); if(window.game.inMainMenu) window.game.startNewGame(); }">Загрузить</button>
              </div>
            </div>`;
          }).join("")}
          <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;">
            <button class="btn btn-accent" onclick="window.game.closeModal()">${this.inMainMenu ? "Назад в меню" : "Продолжить"}</button>
            ${!this.inMainMenu ? `<button class="btn" onclick="window.game.returnToMainMenu()">В главное меню</button>` : ""}
            <button class="btn btn-danger" onclick="location.reload()">Начать новую игру</button>
          </div>
        </div>`;

    } else if (this.activeModal === "controls") {
      titleEl.textContent = "УПРАВЛЕНИЕ";
      body.innerHTML = `
        <div class="list-box" style="display:flex;flex-direction:column;gap:6px;">
          <div class="item-row"><div class="item-name">WASD / Стрелки</div><div class="item-desc">Ходьба (работает на RU и EN раскладке)</div></div>
          <div class="item-row"><div class="item-name">Shift</div><div class="item-desc">Бег (расходует энергию, создаёт шум и следы)</div></div>
          <div class="item-row"><div class="item-name">C / Ctrl</div><div class="item-desc">Скрытное передвижение (присед)</div></div>
          <div class="item-row"><div class="item-name">E</div><div class="item-desc">Взаимодействие (обыск, взлом, камеры, терминалы, убежища, чёрный рынок, очистка улик)</div></div>
          <div class="item-row"><div class="item-name">1 – 5</div><div class="item-desc">Быстрый доступ к слотам инвентаря</div></div>
          <div class="item-row"><div class="item-name">I / Tab</div><div class="item-desc">Инвентарь и 9 слотов экипировки</div></div>
          <div class="item-row"><div class="item-name">K</div><div class="item-desc">Крафт предметов и снаряжения</div></div>
          <div class="item-row"><div class="item-name">J</div><div class="item-desc">Задания, навыки и 5 путей победы</div></div>
          <div class="item-row"><div class="item-name">V</div><div class="item-desc">Досье отряда преследования (Canvas арт)</div></div>
          <div class="item-row"><div class="item-name">Esc</div><div class="item-desc">Пауза, сохранения и выход в главное меню</div></div>
        </div>`;

    } else if (this.activeModal === "squad") {
      titleEl.textContent = "ОТРЯД ПРЕСЛЕДОВАНИЯ — CANVAS АРТ И ФРАКЦИИ";
      body.innerHTML = `
        <canvas id="squad-art-canvas" width="840" height="350" style="width:100%;height:auto;border:1px solid #3e4246;display:block;margin-bottom:10px;"></canvas>
        <div class="win-guide" style="margin-top:0;">
          <b>Слева:</b> Кабан-штурмовик (FAST-шлем с креплением ПНВ, клыки, разгрузка, АК-74) ·
          <b>По центру:</b> Собака-полицейский (кепка с кокардой, жилет «ПОЛІЦІЯ», жетон) ·
          <b>Справа:</b> Хряк-наёмник (тактические очки на кепке, камуфляж, штурмовая винтовка) ·
          <b>Фон:</b> Чёрный патрульный бус с галогеновой фарой. Все персонажи и транспорт перенесены на игровой HTML5 Canvas!
        </div>`;
      const sc = document.getElementById("squad-art-canvas");
      if (sc) this.drawSquadCanvasModal(sc);

    } else if (this.activeModal === "end") {
      const { won, title, desc } = this.modalContext;
      titleEl.textContent = won ? "ПОБЕДА" : "ИГРА ОКОНЧЕНА";
      body.innerHTML = `<div class="end-box">
        <div class="end-title" style="color:${won ? "#b8a352" : "#c75030"}">${title}</div>
        <div class="end-desc">${desc}</div>
        <button class="btn btn-accent" onclick="location.reload()">Начать новую попытку</button>
      </div>`;
    }
  }

  // =========================================================
  // DETAILED HTML5 CANVAS SPRITE & PORTRAIT RENDERERS
  // =========================================================
  drawEnemySprite(ctx, e) {
    const f = e.brain.faction;
    const facingLeft = Math.cos(e.angle) < 0;
    const walk = e.isMoving ? Math.sin(e.animPhase) * 2.6 : 0;

    ctx.save();
    ctx.translate(e.x, e.y);

    if (f.id === "RAVEN_DRONE") {
      // Airborne Raven Surveillance Drone
      const flap = Math.sin(performance.now() * 0.012 + e.animPhase) * 3.5;
      ctx.fillStyle = "rgba(0,0,0,0.28)";
      ctx.beginPath(); ctx.ellipse(4, 14, 10, 5, 0, 0, Math.PI * 2); ctx.fill();
      ctx.rotate(e.angle);
      ctx.fillStyle = "#191d22";
      ctx.beginPath();
      ctx.moveTo(-6, 0);
      ctx.lineTo(-3, -16 - flap);
      ctx.lineTo(13, 0);
      ctx.lineTo(-3, 16 + flap);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#0b0d10"; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.fillStyle = "#d4be68";
      ctx.beginPath(); ctx.arc(5, 0, 3, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      return;
    }

    // Ground shadow
    ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
    ctx.beginPath(); ctx.ellipse(0, 13, 13, 5.5, 0, 0, Math.PI * 2); ctx.fill();

    ctx.save();
    if (facingLeft) ctx.scale(-1, 1);

    // Animated boots/legs
    ctx.fillStyle = f.id === "POLICE_DOG" ? "#151a24" : f.id === "WOLF_MERCENARY" ? "#14161a" : "#3d3a2b";
    ctx.beginPath();
    ctx.roundRect(-7 + walk, 5, 5.5, 9, 2);
    ctx.roundRect(1.5 - walk, 5, 5.5, 9, 2);
    ctx.fill();

    if (f.id === "POLICE_DOG") {
      // Dark navy police jacket + black ПОЛІЦІЯ MOLLE vest + silver shield badge
      ctx.fillStyle = "#18202c"; ctx.beginPath(); ctx.roundRect(-10, -8, 20, 15, 5); ctx.fill();
      ctx.strokeStyle = "#0b0e14"; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.fillStyle = "#11141b"; ctx.beginPath(); ctx.roundRect(-8, -6, 16, 11.5, 3); ctx.fill();
      ctx.fillStyle = "#dce0e6"; ctx.fillRect(-5.5, -3, 6.5, 2);
      ctx.fillStyle = "#b8a352"; ctx.beginPath(); ctx.arc(4, -2, 1.9, 0, Math.PI * 2); ctx.fill();
      // Scruffy terrier head + floppy ear + lighter beard muzzle + dark nose + navy police cap with star
      ctx.fillStyle = "#4a3828"; ctx.beginPath(); ctx.ellipse(-6, -13, 3, 5.8, 0.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#7d6247"; ctx.beginPath(); ctx.arc(1, -14, 8.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#9c7e5e"; ctx.beginPath(); ctx.ellipse(6, -12, 4.8, 3.8, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#141619"; ctx.beginPath(); ctx.arc(9.2, -13, 1.9, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#19202b"; ctx.beginPath(); ctx.arc(0, -17.5, 8.2, Math.PI, Math.PI * 2); ctx.fill();
      ctx.fillRect(2, -18.5, 8.5, 2.2);
      ctx.fillStyle = "#d4be68"; ctx.beginPath(); ctx.arc(4, -20.5, 1.6, 0, Math.PI * 2); ctx.fill();
    } else if (f.id === "BOAR_ENFORCER" && e.variant !== "hog_goggles") {
      // Wild Boar Enforcer: Camo jacket + Coyote plate carrier + 3 mag pouches + FAST helmet + white tusks + pink snout
      ctx.fillStyle = "#544e3b"; ctx.beginPath(); ctx.roundRect(-12, -8, 24, 16, 6); ctx.fill();
      ctx.strokeStyle = "#141310"; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = "#323828"; ctx.beginPath(); ctx.arc(-7, -2, 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#66573d"; ctx.beginPath(); ctx.roundRect(-9, -6, 18, 12.5, 3); ctx.fill();
      ctx.fillStyle = "#453a28"; ctx.fillRect(-6, 0.5, 3.4, 5); ctx.fillRect(-1.5, 0.5, 3.4, 5); ctx.fillRect(3, 0.5, 3.4, 5);
      // Dark bristly boar head + tusks + pink snout + olive FAST helmet with NVG mount
      ctx.fillStyle = "#2b211c"; ctx.beginPath(); ctx.arc(1, -14, 9.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#e6decb";
      ctx.beginPath(); ctx.moveTo(7, -10.5); ctx.lineTo(13.5, -15); ctx.lineTo(9, -8.5); ctx.closePath(); ctx.fill();
      ctx.fillStyle = "#b8746a"; ctx.beginPath(); ctx.ellipse(9, -12, 4.4, 3.4, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#484b38"; ctx.beginPath(); ctx.arc(0, -17, 9.8, Math.PI, Math.PI * 2.05); ctx.fill();
      ctx.fillStyle = "#1a1d21"; ctx.fillRect(5, -22.5, 3.8, 3.8);
    } else if (f.id === "BOAR_ENFORCER" && e.variant === "hog_goggles") {
      // Pink Hog Mercenary: Camo jacket + Olive vest + grumpy pink pig head + cap & black tactical goggles
      ctx.fillStyle = "#524e3a"; ctx.beginPath(); ctx.roundRect(-12, -8, 24, 16, 6); ctx.fill();
      ctx.strokeStyle = "#141310"; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = "#5e533b"; ctx.beginPath(); ctx.roundRect(-9, -6, 18, 12.5, 3); ctx.fill();
      ctx.fillStyle = "#a86860"; ctx.beginPath(); ctx.moveTo(-5, -18); ctx.lineTo(-11, -22); ctx.lineTo(-7, -14); ctx.closePath(); ctx.fill();
      ctx.fillStyle = "#b5766d"; ctx.beginPath(); ctx.arc(1, -14, 9.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#cc8a80"; ctx.beginPath(); ctx.ellipse(9, -12, 4.5, 3.5, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#52503a"; ctx.beginPath(); ctx.arc(0, -17.5, 8.8, Math.PI, Math.PI * 2); ctx.fill();
      ctx.fillRect(2, -18.5, 8.8, 2.2);
      ctx.fillStyle = "#14171b"; ctx.fillRect(-3, -21.5, 10.5, 3.4);
    } else if (f.id === "RAT_INFORMANT") {
      // Hunched Rat Informant in dirty trenchcoat + pink ears + long grey snout
      ctx.fillStyle = "#4a4538"; ctx.beginPath(); ctx.roundRect(-9, -7, 18, 14, 5); ctx.fill();
      ctx.fillStyle = "#9c7068"; ctx.beginPath(); ctx.arc(-4, -18, 3.6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#6e7276"; ctx.beginPath(); ctx.arc(1, -13, 7.2, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.moveTo(4, -16); ctx.lineTo(13, -12); ctx.lineTo(4, -9); ctx.closePath(); ctx.fill();
      ctx.fillStyle = "#2b1614"; ctx.beginPath(); ctx.arc(13, -12, 1.5, 0, Math.PI * 2); ctx.fill();
    } else {
      // Wolf Mercenary: Black spec-ops armor + wolf ears + rust-orange tactical visor
      ctx.fillStyle = "#1a1d22"; ctx.beginPath(); ctx.roundRect(-11, -8, 22, 16, 5); ctx.fill();
      ctx.strokeStyle = "#0b0c0e"; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = "#2b3038"; ctx.beginPath(); ctx.roundRect(-8, -6, 16, 11.5, 3); ctx.fill();
      ctx.fillStyle = "#3f444c";
      ctx.beginPath(); ctx.moveTo(-5, -18); ctx.lineTo(-8, -25); ctx.lineTo(-1, -20); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.arc(1, -14, 8.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillRect(4, -14, 7.5, 4.5);
      ctx.fillStyle = "#c95b34"; ctx.fillRect(3, -16.5, 6.5, 2.6);
    }
    ctx.restore();

    // Dynamic weapon aimed along e.angle
    ctx.save();
    ctx.rotate(e.angle);
    ctx.fillStyle = "#15181c";
    if (f.id === "POLICE_DOG") {
      ctx.fillRect(7, -2, 10, 3.4); // Service pistol
    } else if (f.id === "RAT_INFORMANT") {
      ctx.fillStyle = "#2d353d"; ctx.fillRect(6, -1.5, 6, 3); // Radio / burner phone
    } else {
      ctx.fillRect(-2, -2.5, 21, 3.8); // AK / Assault rifle receiver
      ctx.fillRect(19, -1.5, 7.5, 2);  // Barrel
      ctx.fillRect(8, 1.3, 3.4, 5);    // Curved mag
    }
    ctx.restore();

    ctx.restore();
  }

  drawPlayerSprite(ctx, p) {
    const disguiseColors = { courier: "#8f6e32", worker: "#9b4e2b", technician: "#3b5166", guard: "#2f3e4d", police: "#233447", civilian: "#54585c" };
    const bCol = disguiseColors[p.equipment.getActiveDisguise()] || "#54585c";
    const moving = Math.hypot(p.vx, p.vy) > 5;
    const walk = moving ? Math.sin(performance.now() * 0.012) * 2.5 : 0;
    const facingLeft = Math.cos(p.angle) < 0;

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.globalAlpha = p.inShadow ? 0.52 : 1.0;

    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.beginPath(); ctx.ellipse(0, 12, 11, 5, 0, 0, Math.PI * 2); ctx.fill();

    ctx.save();
    if (facingLeft) ctx.scale(-1, 1);
    // Boots
    ctx.fillStyle = "#1d2024";
    ctx.beginPath(); ctx.roundRect(-6 + walk, 5, 5, 8, 2); ctx.roundRect(1.5 - walk, 5, 5, 8, 2); ctx.fill();
    // Backpack if equipped
    if (p.equipment.equipped.Backpack) {
      ctx.fillStyle = "#3b372c"; ctx.beginPath(); ctx.roundRect(-12, -7, 6, 12, 2); ctx.fill();
    }
    // Jacket
    ctx.fillStyle = bCol; ctx.beginPath(); ctx.roundRect(-9.5, -8, 19, 14.5, 5); ctx.fill();
    ctx.strokeStyle = "#101215"; ctx.lineWidth = 1.5; ctx.stroke();
    // Human head
    ctx.fillStyle = "#c4b097"; ctx.beginPath(); ctx.arc(1, -13.5, 7.2, 0, Math.PI * 2); ctx.fill();
    // Mask if equipped
    if (p.equipment.equipped.Face) {
      ctx.fillStyle = "#1a1d21"; ctx.fillRect(1, -13.5, 7, 4.5);
    }
    // Cap if equipped
    if (p.equipment.equipped.Head) {
      ctx.fillStyle = "#23272e"; ctx.beginPath(); ctx.arc(0.5, -16, 7.4, Math.PI, Math.PI * 2); ctx.fill();
      ctx.fillRect(2, -17, 8, 2);
    }
    ctx.restore();

    if (p.isCrouching) {
      ctx.strokeStyle = "rgba(184, 163, 82, 0.55)";
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(0, 0, 17, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
  }

  drawSquadCanvasModal(sc) {
    const c = sc.getContext("2d");
    const W = sc.width, H = sc.height;
    const sky = c.createLinearGradient(0, 0, 0, H * 0.62);
    sky.addColorStop(0, "#1c1a18"); sky.addColorStop(0.55, "#3b2c20"); sky.addColorStop(1, "#7a4c28");
    c.fillStyle = sky; c.fillRect(0, 0, W, H);

    const sun = c.createRadialGradient(W * 0.52, H * 0.48, 10, W * 0.52, H * 0.48, 260);
    sun.addColorStop(0, "rgba(235, 155, 70, 0.45)"); sun.addColorStop(1, "rgba(235, 155, 70, 0)");
    c.fillStyle = sun; c.fillRect(0, 0, W, H);

    c.fillStyle = "#171815";
    c.beginPath(); c.moveTo(0, H * 0.56);
    for (let x = 0; x <= W; x += 28) c.lineTo(x, H * 0.52 - (36 + Math.sin(x * 0.05) * 16));
    c.lineTo(W, H * 0.6); c.closePath(); c.fill();

    const ground = c.createLinearGradient(0, H * 0.55, 0, H);
    ground.addColorStop(0, "#26211c"); ground.addColorStop(1, "#151210");
    c.fillStyle = ground; c.fillRect(0, H * 0.55, W, H * 0.45);

    // Black Patrol Van in center-back
    const vx = 265, vy = 98, vw = 335, vh = 145;
    c.fillStyle = "#181b20"; c.strokeStyle = "#0b0d10"; c.lineWidth = 2.5;
    c.beginPath(); c.moveTo(vx + 10, vy + vh); c.lineTo(vx + 8, vy + 86); c.lineTo(vx + 56, vy + 18); c.lineTo(vx + vw - 18, vy + 14); c.lineTo(vx + vw, vy + 70); c.lineTo(vx + vw, vy + vh - 6); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = "#262e36";
    c.beginPath(); c.moveTo(vx + 24, vy + 80); c.lineTo(vx + 64, vy + 26); c.lineTo(vx + 168, vy + 26); c.lineTo(vx + 152, vy + 80); c.closePath(); c.fill();
    c.fillStyle = "#1e252c"; c.beginPath(); c.roundRect(vx + 178, vy + 26, 72, 50, 4); c.roundRect(vx + 258, vy + 27, 62, 48, 4); c.fill();
    const hlX = vx + 126, hlY = vy + 103;
    const hl = c.createRadialGradient(hlX, hlY, 2, hlX, hlY, 55);
    hl.addColorStop(0, "rgba(255,244,200,0.98)"); hl.addColorStop(0.35, "rgba(245,182,85,0.5)"); hl.addColorStop(1, "rgba(245,182,85,0)");
    c.fillStyle = hl; c.beginPath(); c.arc(hlX, hlY, 55, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#fff6d6"; c.beginPath(); c.roundRect(hlX - 12, hlY - 6, 24, 12, 3); c.fill();

    // Helper for camo torso
    const drawTorso = (cx, cy, vestCol) => {
      c.fillStyle = "#57513d"; c.beginPath(); c.roundRect(cx - 74, cy - 24, 148, 155, 26); c.fill();
      c.strokeStyle = "#141310"; c.lineWidth = 2.5; c.stroke();
      for (let i = 0; i < 14; i++) {
        c.fillStyle = i % 2 ? "#323828" : "#6f6549";
        c.beginPath(); c.ellipse(cx - 52 + (i * 23) % 104, cy - 8 + (i * 31) % 115, 10, 5, i, 0, Math.PI * 2); c.fill();
      }
      c.fillStyle = vestCol; c.beginPath(); c.roundRect(cx - 45, cy - 12, 90, 98, 9); c.fill();
      c.strokeStyle = "#292217"; c.lineWidth = 2; c.stroke();
    };

    // Left: Boar Enforcer
    drawTorso(185, 212, "#63553b");
    for (let i = -1; i <= 1; i++) { c.fillStyle = "#4f432d"; c.fillRect(185 + i * 25 - 10, 246, 20, 36); }
    c.fillStyle = "#2b211c"; c.beginPath(); c.arc(185, 150, 36, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#e6decb";
    c.beginPath(); c.moveTo(164, 170); c.quadraticCurveTo(152, 158, 159, 146); c.lineTo(170, 166); c.fill();
    c.beginPath(); c.moveTo(206, 170); c.quadraticCurveTo(218, 158, 211, 146); c.lineTo(200, 166); c.fill();
    c.fillStyle = "#b8746a"; c.beginPath(); c.ellipse(185, 166, 14, 10, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#24100e"; c.beginPath(); c.arc(180, 166, 3, 0, Math.PI * 2); c.arc(190, 166, 3, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#484b38"; c.beginPath(); c.arc(185, 139, 38, Math.PI, Math.PI * 2); c.fill();
    c.fillStyle = "#1c1f22"; c.fillRect(176, 118, 18, 15);
    c.save(); c.translate(180, 256); c.rotate(0.62); c.fillStyle = "#16181c"; c.fillRect(-68, -7, 112, 13); c.fillRect(44, -3, 52, 5); c.fillRect(6, 6, 13, 28); c.restore();

    // Right: Hog Mercenary
    drawTorso(655, 216, "#5c5139");
    c.fillStyle = "#a86860";
    c.beginPath(); c.moveTo(625, 150); c.lineTo(600, 136); c.lineTo(620, 164); c.fill();
    c.beginPath(); c.moveTo(685, 150); c.lineTo(710, 136); c.lineTo(690, 164); c.fill();
    c.fillStyle = "#b5766d"; c.beginPath(); c.arc(655, 158, 36, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#cc8a80"; c.beginPath(); c.ellipse(655, 166, 15, 11, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#2e1210"; c.beginPath(); c.arc(650, 166, 3, 0, Math.PI * 2); c.arc(660, 166, 3, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#52503a"; c.beginPath(); c.arc(655, 142, 34, Math.PI, Math.PI * 2); c.fill();
    c.fillStyle = "#14171b"; c.beginPath(); c.roundRect(629, 126, 52, 15, 5); c.fill();
    c.fillStyle = "#2d3742"; c.fillRect(633, 129, 19, 9); c.fillRect(658, 129, 19, 9);
    c.save(); c.translate(650, 260); c.rotate(0.68); c.fillStyle = "#16191d"; c.fillRect(-68, -7, 110, 13); c.fillRect(42, -3, 52, 5); c.fillRect(6, 6, 13, 26); c.restore();

    // Center: Police Dog
    c.fillStyle = "#171d28"; c.beginPath(); c.roundRect(425 - 60, 212, 120, 140, 22); c.fill();
    c.strokeStyle = "#0b0e14"; c.lineWidth = 2.5; c.stroke();
    c.fillStyle = "#12151c"; c.beginPath(); c.roundRect(425 - 38, 222, 76, 88, 8); c.fill();
    c.fillStyle = "#dce0e6"; c.font = "bold 8px sans-serif"; c.textAlign = "center"; c.fillText("ПОЛІЦІЯ", 412, 246);
    c.fillStyle = "#adb4bf"; c.beginPath(); c.ellipse(444, 244, 6.5, 8.5, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#4a3828";
    c.beginPath(); c.ellipse(390, 174, 9, 18, 0.3, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.ellipse(460, 174, 9, 18, -0.3, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#7d6247"; c.beginPath(); c.arc(425, 172, 30, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#9c7e5e"; c.beginPath(); c.ellipse(425, 183, 20, 15, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#141619"; c.beginPath(); c.ellipse(425, 179, 7, 5, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#19202b"; c.beginPath(); c.arc(425, 156, 29, Math.PI, Math.PI * 2); c.fill();
    c.fillStyle = "#d4be68"; c.beginPath(); c.arc(425, 146, 5, 0, Math.PI * 2); c.fill();
  }

  // Modal Action Helpers
  sortInv(mode) { this.player.inventory.sort(mode); this.renderModal(); this.renderQuickbar(); }
  dropSlot(idx) { this.player.inventory.removeItemAt(idx, 1); this.renderModal(); this.renderQuickbar(); }
  unequip(slot) { this.player.equipment.unequipSlot(slot, this.player.inventory); this.renderModal(); this.renderQuickbar(); }
  transferToContainer(idx) {
    const taken = this.player.inventory.removeItemAt(idx, 1);
    if (taken && !this.modalContext.addItem(taken)) this.player.inventory.addItem(taken);
    this.renderModal(); this.renderQuickbar();
  }
  takeFromContainer(idx) {
    const it = this.modalContext.takeItem(idx);
    if (it && !this.player.inventory.addItem(it)) { this.modalContext.addItem(it); this.notify("Инвентарь полон!", "warning"); }
    this.missions.checkProgress(this);
    this.renderModal(); this.renderQuickbar();
  }
  craftById(id) {
    const r = this.db.recipes.get(id);
    const res = this.crafting.craft(r, this.player.inventory, this.player.skills, this.db);
    this.notify(res.reason, res.ok ? "success" : "warning");
    this.missions.checkProgress(this);
    this.renderModal(); this.renderQuickbar();
  }
  buyItem(id) {
    const v = this.modalContext, it = this.db.items.get(id);
    const cost = v.getBuyPrice(it, this.wanted.getBlackMarketMultiplier(), this.player.skills.getLevel("Persuasion"), this.activeEvent?.id === "crime_spike");
    if (this.player.money < cost) return this.notify(`Недостаточно средств (${cost}$).`, "warning");
    if (!this.player.inventory.addItemById(this.db, id, 1)) return this.notify("Инвентарь полон!", "warning");
    this.addMoney(-cost);
    this.player.skills.addXp("Persuasion", 12, (m, s) => this.notify(m, s));
    this.notify(`Куплено: ${it.name} за ${cost}$`, "success");
    this.renderModal(); this.renderQuickbar();
  }
  sellSlot(idx) {
    const v = this.modalContext, sl = this.player.inventory.slots[idx];
    if (!sl || sl.isEmpty()) return;
    const price = v.getSellPrice(sl.item.data, this.player.skills.getLevel("Persuasion"));
    const nm = sl.item.data.name;
    this.player.inventory.removeItemAt(idx, 1);
    this.addMoney(price);
    this.player.skills.addXp("Persuasion", 10, (m, s) => this.notify(m, s));
    this.notify(`Продано: ${nm} за ${price}$`, "success");
    this.renderModal(); this.renderQuickbar();
  }
  safehouseSleep() {
    const p = this.player;
    p.stats.energy = clamp(p.stats.energy + 90, 0, 100);
    p.stats.stress = clamp(p.stats.stress - 48, 0, 100);
    p.stats.health = clamp(p.stats.health + 22, 0, 100);
    p.stats.hunger = clamp(p.stats.hunger + 18, 0, 100);
    p.stats.thirst = clamp(p.stats.thirst + 24, 0, 100);
    this.timeMinutes += 360;
    this.wanted.addHeat(-35, this, false);
    this.missions.checkProgress(this, "use_safehouse");
    this.notify("Вы отдохнули 6 ч. в убежище. Энергия восстановлена, розыск снижен.", "success");
    this.renderModal(); this.updateHUD();
  }
  fortifySafehouse() {
    const sh = this.modalContext;
    if (sh.isFortified) return this.notify("Убежище уже укреплено.", "info");
    if (this.player.inventory.removeItemById("tool_stash_kit", 1)) {
      sh.isFortified = true; sh.isCompromised = false;
      this.notify("Тайник укреплён и защищён от рейдов!", "success");
      this.renderModal();
    } else this.notify("Нужен Набор тайника (можно скрафтить).", "warning");
  }
}

window.addEventListener("DOMContentLoaded", () => {
  window.game = new WantedGame();
});
