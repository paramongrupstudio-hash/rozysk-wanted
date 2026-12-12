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

function pointInPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y;
    const xj = pts[j].x, yj = pts[j].y;
    if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-9) + xi)) {
      inside = !inside;
    }
  }
  return inside;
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
      this.effects.money || this.effects.jam_cameras || this.effects.repair_weapon;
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
  static SLOTS = ["Weapon", "Head", "Face", "Body", "Legs", "Shoes", "Backpack", "Tool", "Document", "Phone"];
  static LABELS = { Weapon: "Оружие", Head: "Голова", Face: "Лицо", Body: "Тело", Legs: "Ноги", Shoes: "Обувь", Backpack: "Рюкзак", Tool: "Инструмент", Document: "Документ", Phone: "Связь" };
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
  getActiveMeleeWeapon(inventory = null) {
    let inst = this.equipped.Weapon;
    if (!inst && this.equipped.Tool && this.equipped.Tool.data.modifiers.melee_damage) {
      inst = this.equipped.Tool;
    }
    if (!inst && inventory) {
      for (const sl of inventory.slots) {
        if (!sl.isEmpty() && sl.item.data.id === "tool_crowbar") { inst = sl.item; break; }
      }
    }
    if (inst && inst.data && inst.data.modifiers && inst.data.modifiers.melee_damage) {
      const m = inst.data.modifiers;
      const dur = Math.max(0, Math.round(inst.durability ?? 100));
      if (dur <= 0) {
        return {
          inst, id: "fists", name: `Кулаки (${inst.data.name} СЛОМ.)`, broken: true, durability: 0,
          damage: 16, range: 48, cooldown: 0.38, stamina: 5,
          stealthMult: 1.8, noise: 60, knockback: 12, stun: 0.2, style: "fists"
        };
      }
      const wornMult = dur < 20 ? 0.75 : 1.0;
      return {
        inst,
        id: inst.data.id,
        name: inst.data.name,
        broken: false,
        durability: dur,
        damage: Math.round(Number(m.melee_damage) * wornMult),
        range: Number(m.melee_range || 58),
        cooldown: Number(m.melee_cd || 0.42),
        stamina: Number(m.melee_stamina || 6),
        stealthMult: Number(m.melee_stealth_mult || 2.0),
        noise: Number(m.melee_noise || 80),
        knockback: Number(m.melee_knockback || 14),
        stun: Number(m.melee_stun || 0.25),
        style: m.melee_style || "pipe"
      };
    }
    return {
      inst: null, id: "fists", name: "Кулаки", broken: false, durability: 100,
      damage: 16, range: 48, cooldown: 0.38, stamina: 5,
      stealthMult: 1.8, noise: 60, knockback: 12, stun: 0.2, style: "fists"
    };
  }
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
  craft(recipe, inv, skills, db, notifyFn = null, onLevelUp = null) {
    const chk = this.canCraft(recipe, inv, skills, db);
    if (!chk.ok) return chk;
    for (const ing of recipe.ingredients) inv.removeItemById(ing.item_id, ing.quantity);
    inv.addItemById(db, recipe.result_item_id, recipe.result_quantity);
    if (recipe.required_skill) skills.addXp(recipe.required_skill, 25, notifyFn, onLevelUp);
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
    this.stockIds = ["food_canned", "drink_water", "med_bandage", "med_medkit", "tool_repair_kit", "melee_shiv", "melee_pipe", "melee_baton", "throw_bottle", "throw_brick", "throw_knife", "trap_noise_can", "trap_tripwire", "tool_lockpick", "tool_crowbar", "tool_wirecutters", "cloth_mask", "cloth_backpack", "cloth_courier", "cloth_tech", "elec_phone", "elec_scanner"];
    this.rareOrderIds = ["melee_combat_knife", "melee_machete", "throw_grenade", "trap_bear", "doc_fake_docs", "cloth_police", "elec_jammer", "tool_fake_death_kit"];
  }
  getPrompt() { return `[E] Чёрный рынок: ${this.name}`; }
  getBuyPrice(item, wantedMult, persuasionLvl, crimeSpike, repMult = 1.0) {
    let m = wantedMult * (crimeSpike ? 0.85 : 1.0) * repMult;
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
      game.player.skills.addXp(m.reward_skill, m.reward_xp, (msg, sev) => game.notify(msg, sev), () => game.onSkillLevelUp());
      game.audio?.playInteract("levelup");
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
  buildPayload(game) {
    return {
      version: 2,
      meta: { time: game.getTimeString(), wanted: game.wanted.wantedLevel, money: game.player.money, savedAt: new Date().toLocaleTimeString() },
      game: { day: game.day, timeMinutes: game.timeMinutes, camerasDisabled: game.camerasDisabled, terminalsHacked: game.terminalsHacked, resistancePoints: game.resistancePoints },
      player: {
        x: game.player.x, y: game.player.y, z: game.player.z || 0, money: game.player.money,
        stats: { ...game.player.stats },
        skills: game.player.skills.toDict(),
        inventory: game.player.inventory.toDict(),
        equipment: game.player.equipment.toDict()
      },
      wanted: game.wanted.toDict(),
      missions: game.missions.toDict(),
      skillTree: game.skillTree ? game.skillTree.toDict() : null,
      factions: game.factions ? game.factions.toDict() : null,
      runStats: game.runStats ? game.runStats.toDict() : null,
      traps: (game.traps || []).map(t => ({ x: t.x, y: t.y, z: t.z, kind: t.kind, name: t.name, damage: t.damage, stun: t.stun, noise: t.noise, radius: t.radius })),
      safehouses: game.safehouses.map(sh => ({ id: sh.id, isFortified: sh.isFortified, isCompromised: sh.isCompromised, stash: sh.stash.items.map(i => i.toDict()) }))
    };
  }
  applyPayload(d, game) {
    if (!d || !d.game || !d.player) return false;
    game.day = d.game.day ?? 1; game.timeMinutes = d.game.timeMinutes ?? 18 * 60;
    game.camerasDisabled = d.game.camerasDisabled || 0;
    game.terminalsHacked = d.game.terminalsHacked || 0;
    game.resistancePoints = d.game.resistancePoints || 0;
    game.player.x = d.player.x; game.player.y = d.player.y;
    game.player.z = d.player.z ?? game.getSurfaceElevation(d.player.x, d.player.y);
    game.player.money = d.player.money;
    game.player.navPath = [];
    game.player.alive = true;
    game.player.deathProgress = 0;
    game.player.draggingBody = null;
    game.player.stats = { ...d.player.stats };
    game.player.skills.fromDict(d.player.skills);
    game.player.inventory.fromDict(d.player.inventory, game.db);
    game.player.equipment.fromDict(d.player.equipment, game.db, game.player.inventory);
    game.wanted.fromDict(d.wanted || {});
    game.missions.fromDict(d.missions || {});
    if (game.skillTree && d.skillTree) game.skillTree.fromDict(d.skillTree);
    if (game.factions && d.factions) game.factions.fromDict(d.factions);
    if (game.runStats && d.runStats) game.runStats.fromDict(d.runStats);
    if (Array.isArray(d.traps)) game.traps = d.traps.map(t => ({ ...t, armed: true }));
    (d.safehouses || []).forEach(s => {
      const sh = game.safehouses.find(x => x.id === s.id);
      if (sh) {
        sh.isFortified = s.isFortified; sh.isCompromised = s.isCompromised;
        sh.stash.items = (s.stash || []).map(it => ItemInstance.fromDict(it, game.db)).filter(Boolean);
      }
    });
    if (game.isoCamera) game.isoCamera.snapTo(game.player.x, game.player.y, game.player.z);
    return true;
  }
  save(slot, game, isAuto = false) {
    const payload = this.buildPayload(game);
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
      const ok = this.applyPayload(JSON.parse(raw), game);
      if (ok) game.notify(`Загружен слот ${slot.toUpperCase()}.`, "success");
      return ok;
    } catch { return false; }
  }
  exportJSON(game, download = true) {
    const json = JSON.stringify(this.buildPayload(game), null, 2);
    if (download) {
      try {
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `rozysk_save_day${game.day}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        game.notify("Сохранение экспортировано в JSON-файл!", "success");
      } catch {}
    }
    return json;
  }
  importJSON(rawJson, game) {
    try {
      const parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
      if (!this.applyPayload(parsed, game)) return false;
      try { localStorage.setItem(this.prefix + "slot_1", JSON.stringify(parsed)); } catch {}
      game.notify("Сохранение успешно импортировано из JSON!", "success");
      return true;
    } catch {
      game.notify("Ошибка импорта JSON: неверный формат файла.", "danger");
      return false;
    }
  }
}

// =========================================================
// WORLD-SPACE PROJECTILE (Flies in World 3D Coords, Projected to Iso)
// =========================================================
class Projectile {
  constructor(x, y, z, angle, speed, damage, owner, opts = {}) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.prevX = x;
    this.prevY = y;
    this.prevZ = z;
    this.vx = Math.cos(angle) * speed;
    this.vy = Math.sin(angle) * speed;
    this.vz = opts.vz ?? 0;
    this.gravity = opts.gravity ?? 0;
    this.angle = angle;
    this.damage = damage;
    this.owner = owner; // "player" | "enemy"
    this.sourceName = opts.sourceName || "";
    this.color = opts.color || (owner === "enemy" ? "#d97a42" : "#d4be68");
    this.life = opts.life ?? 1.1;
    this.isDistraction = Boolean(opts.isDistraction);
    this.throwKind = opts.throwKind || null; // "bottle" | "brick" | "knife" | "grenade" | null
    this.stun = opts.stun ?? 0;
    this.noise = opts.noise ?? (this.isDistraction ? 260 : 0);
    this.blastRadius = opts.blastRadius ?? 0;
    this.isSniper = Boolean(opts.isSniper);
    this.alive = true;
  }
}

// =========================================================
// AI SYSTEM (EnemyBrain & AIController)
// =========================================================
class EnemyBrain {
  static STATES = { IDLE: "IDLE", PATROL: "PATROL", SUSPICIOUS: "SUSPICIOUS", INVESTIGATE: "INVESTIGATE", SEARCH: "SEARCH", CHASE: "CHASE", COMBAT: "COMBAT" };
  static FACTIONS = {
    POLICE_DOG: { id: "POLICE_DOG", ru: "Собака-полицейский", range: 265, fov: 80, speed: 105, chase: 180, combatRange: 110, meleeRange: 38, hear: 1.25, maxHp: 75 },
    RAT_INFORMANT: { id: "RAT_INFORMANT", ru: "Крыса-информатор", range: 300, fov: 100, speed: 98, chase: 138, combatRange: 150, meleeRange: 30, hear: 1.15, maxHp: 55 },
    RAVEN_DRONE: { id: "RAVEN_DRONE", ru: "Ворон-дрон", range: 330, fov: 120, speed: 140, chase: 205, combatRange: 120, meleeRange: 0, hear: 0.6, maxHp: 45 },
    BOAR_ENFORCER: { id: "BOAR_ENFORCER", ru: "Кабан-штурмовик", range: 245, fov: 72, speed: 92, chase: 162, combatRange: 168, meleeRange: 44, hear: 0.9, maxHp: 130 },
    WOLF_MERCENARY: { id: "WOLF_MERCENARY", ru: "Волк-наёмник", range: 350, fov: 90, speed: 130, chase: 218, combatRange: 195, meleeRange: 48, hear: 1.4, maxHp: 115 },
    RIOT_SHIELD: { id: "RIOT_SHIELD", ru: "Щитовик ОМОН", range: 235, fov: 68, speed: 82, chase: 135, combatRange: 64, meleeRange: 52, hear: 0.95, maxHp: 145, hasShield: true },
    RUNNER_HOUND: { id: "RUNNER_HOUND", ru: "Бегун-загонщик", range: 270, fov: 95, speed: 142, chase: 248, combatRange: 52, meleeRange: 42, hear: 1.35, maxHp: 62 },
    SNIPER_OWL: { id: "SNIPER_OWL", ru: "Снайпер", range: 470, fov: 56, speed: 70, chase: 115, combatRange: 430, meleeRange: 32, hear: 1.0, maxHp: 68, isSniper: true },
    SQUAD_COMMANDER: { id: "SQUAD_COMMANDER", ru: "Командир отряда", range: 310, fov: 92, speed: 100, chase: 165, combatRange: 205, meleeRange: 42, hear: 1.45, maxHp: 120, isCommander: true }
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
    if (this.faction.id === "WOLF_MERCENARY" || this.faction.id === "RUNNER_HOUND") {
      return { x: this.lastKnownPlayer.x + this.lastKnownPlayer.vx * 0.55, y: this.lastKnownPlayer.y + this.lastKnownPlayer.vy * 0.55 };
    }
    return { x: this.lastKnownPlayer.x, y: this.lastKnownPlayer.y };
  }
}

class AIController {
  constructor(x, y, factionId, patrolPoints, variant = null) {
    this.x = x; this.y = y;
    this.z = factionId === "RAVEN_DRONE" ? 2.1 : 0;
    this.angle = randRange(0, Math.PI * 2);
    this.brain = new EnemyBrain(factionId, patrolPoints);
    this.maxHp = this.brain.faction.maxHp || 80;
    this.hp = this.maxHp;
    this.displayHp = this.maxHp;
    this.alive = true;
    this.deathProgress = 0;
    this.corpseTimer = 0;
    this.corpseHidden = false;
    this.bodySpotted = false;
    this.seesPlayer = false;
    this.evidenceTimer = 0;
    this.animPhase = Math.random() * 12;
    this.animState = "idle";
    this.attackAnimTimer = 0;
    this.hitFlashTimer = 0;
    this.stunTimer = 0;
    this.laserCharge = 0;
    this.reinforceCd = 16;
    this.knockVx = 0;
    this.knockVy = 0;
    this.isMoving = false;
    this.path = [];
    this.pathIdx = 0;
    this.repathTimer = Math.random() * 0.45;
    this.lastGoal = { x: 0, y: 0 };
    this.variant = variant || (Math.random() < 0.5 ? "boar_helmet" : "hog_goggles");
  }

  takeDamage(amount, game, isStealth = false, opts = {}) {
    if (!this.alive) return false;
    const p = game.player;
    const f = this.brain.faction;

    // Riot Shield frontal block check (must hit from behind, stun, grenade, or Shield Breaker perk)
    const atkFromX = opts.fromX ?? p.x;
    const atkFromY = opts.fromY ?? p.y;
    const angFromAttacker = Math.atan2(atkFromY - this.y, atkFromX - this.x);
    const frontDiff = Math.abs(wrapAngle(angFromAttacker - this.angle));
    const shieldBlocks = f.hasShield && this.stunTimer <= 0 && !opts.breaksShield && !isStealth && frontDiff < 1.35;

    let dmg = Math.max(1, Math.round(amount));
    if (shieldBlocks) {
      dmg = Math.max(2, Math.round(dmg * 0.15));
      if (game.audio) game.audio.playMeleeHit(opts.style || "pipe", false, true);
      if (game.particles) game.particles.burst("spark", this.x + Math.cos(this.angle) * 10, this.y + Math.sin(this.angle) * 10, this.z + 0.55, 9, "#e2cb74", 130);
      if (game.spawnFloatingText) game.spawnFloatingText(this.x, this.y, this.z + 2.08, `БЛОК ЩИТОМ -${dmg}`, "#9db2c4");
    } else {
      const flankBack = f.hasShield && frontDiff > 1.75;
      if (flankBack) dmg = Math.round(dmg * 1.65);
      if (game.audio) game.audio.playMeleeHit(opts.style || "shiv", isStealth || Boolean(opts.isCrit), false);
      if (game.particles) {
        game.particles.burst("blood", this.x, this.y, this.z + 0.52, isStealth || opts.isCrit ? 12 : 6, "#a62b1c", 90);
        if (opts.style === "pipe" || opts.style === "crowbar" || opts.isCrit) {
          game.particles.burst("spark", this.x, this.y, this.z + 0.6, 7, "#e2cb74", 115);
        }
      }
      if (game.spawnFloatingText) {
        const lbl = opts.finisher ? `ДОБИВАНИЕ -${dmg}` : isStealth ? `СКРЫТНЫЙ -${dmg}` : flankBack ? `В СПИНУ -${dmg}` : opts.combo3 ? `КОМБО -${dmg}` : `-${dmg}`;
        game.spawnFloatingText(this.x, this.y, this.z + 2.05, lbl, (isStealth || opts.finisher || opts.combo3) ? "#e2cb74" : "#e36847");
      }
    }

    this.hp = Math.max(0, this.hp - dmg);
    this.hitFlashTimer = 0.22;
    this.brain.lastKnownPlayer = { x: p.x, y: p.y, vx: p.vx, vy: p.vy };
    this.brain.suspicion = 100;
    if (!shieldBlocks) this.angle = Math.atan2(p.y - this.y, p.x - this.x);

    // Apply melee knockback & stun stagger in world coordinates
    const kbScale = shieldBlocks ? 0.25 : 1.0;
    if (opts.knockback && f.id !== "RAVEN_DRONE") {
      const ka = Math.atan2(this.y - atkFromY, this.x - atkFromX);
      this.knockVx += Math.cos(ka) * opts.knockback * 8.5 * kbScale;
      this.knockVy += Math.sin(ka) * opts.knockback * 8.5 * kbScale;
    }
    const effStun = shieldBlocks ? 0 : (opts.stun || 0);
    if (effStun > 0 && this.hp > 0) {
      this.stunTimer = Math.max(this.stunTimer, effStun);
      this.laserCharge = 0;
      if (effStun >= 0.4 && game.spawnFloatingText) {
        game.spawnFloatingText(this.x, this.y, this.z + 2.52, "ОГЛУШЁН", "#b8a352");
      }
    }

    if (this.hp <= 0) {
      this.alive = false;
      this.animState = "death";
      this.deathProgress = 0;
      this.stunTimer = 0;
      this.laserCharge = 0;
      this.corpseHidden = false;
      this.bodySpotted = false;
      this.path = [];
      this.seesPlayer = false;
      if (game.runStats) {
        game.runStats.add("kills", 1);
        if (opts.finisher || isStealth) game.runStats.add("stealthFinishers", 1);
      }
      if (game.particles) game.particles.burst("blood", this.x, this.y, this.z + 0.35, 16, "#8f2216", 110);
      game.evidences.push({
        x: this.x, y: this.y, z: this.z,
        type: "blood", label: `Следы схватки (${f.ru})`, discovered: false,
        getPrompt() { return `[E] Уничтожить улику: ${this.label}`; }
      });
      if (!isStealth && !opts.finisher) {
        this.broadcastAlert(p.x, p.y, game);
        game.wanted.addHeat(24, game, true);
      } else {
        p.skills.addXp("Stealth", opts.finisher ? 45 : 28, (m, s) => game.notify(m, s), () => game.onSkillLevelUp());
      }
      const reward = randInt(25, 75);
      game.addMoney(reward);
      game.notify(`Противник нейтрализован (${f.ru}): +${reward}$`, "info");
    } else {
      this.brain.setState(EnemyBrain.STATES.CHASE);
      if (!isStealth) this.broadcastAlert(p.x, p.y, game);
    }
    return !shieldBlocks;
  }

  steerWithPath(targetX, targetY, speed, dt, game) {
    const f = this.brain.faction;
    if (f.id === "RAVEN_DRONE" || !game.pathfinder) {
      const dd = dist(this.x, this.y, targetX, targetY) || 1;
      return { vx: ((targetX - this.x) / dd) * speed, vy: ((targetY - this.y) / dd) * speed };
    }
    this.repathTimer -= dt;
    const goalShifted = dist(targetX, targetY, this.lastGoal.x, this.lastGoal.y) > 48;
    if (this.repathTimer <= 0 || goalShifted || this.path.length === 0) {
      this.repathTimer = 0.48 + Math.random() * 0.16;
      this.lastGoal.x = targetX;
      this.lastGoal.y = targetY;
      this.path = game.pathfinder.findPath(this.x, this.y, targetX, targetY, 260);
      this.pathIdx = 0;
    }
    while (this.pathIdx < this.path.length && dist(this.x, this.y, this.path[this.pathIdx].x, this.path[this.pathIdx].y) < 18) {
      this.pathIdx++;
    }
    const wp = this.pathIdx < this.path.length ? this.path[this.pathIdx] : { x: targetX, y: targetY };
    const dd = dist(this.x, this.y, wp.x, wp.y) || 1;
    return { vx: ((wp.x - this.x) / dd) * speed, vy: ((wp.y - this.y) / dd) * speed };
  }

  tick(dt, game) {
    this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
    this.attackAnimTimer = Math.max(0, this.attackAnimTimer - dt);
    this.displayHp += (this.hp - this.displayHp) * Math.min(1, dt * 7);

    // Apply decaying world-space knockback velocity
    if (Math.hypot(this.knockVx, this.knockVy) > 4) {
      const kr = game.resolveWorldCollision(this.x + this.knockVx * dt, this.y + this.knockVy * dt, 13, this.z);
      this.x = kr.x; this.y = kr.y; this.z = kr.z;
      const damp = Math.max(0, 1 - dt * 11);
      this.knockVx *= damp;
      this.knockVy *= damp;
    } else {
      this.knockVx = 0; this.knockVy = 0;
    }

    if (!this.alive) {
      this.animState = "death";
      this.deathProgress = Math.min(1, this.deathProgress + dt * 2.8);
      if (!this.corpseHidden && game.player.draggingBody !== this) this.corpseTimer += dt;
      return;
    }

    if (this.stunTimer > 0) {
      this.stunTimer = Math.max(0, this.stunTimer - dt);
      this.laserCharge = 0;
      this.isMoving = false;
      this.animState = "idle";
      return;
    }

    const p = game.player;
    const f = this.brain.faction;
    const S = EnemyBrain.STATES;
    const prevState = this.brain.state;

    // 1. Vision check (world coordinates + elevation-aware LOS + Faction Precinct modifier)
    this.seesPlayer = false;
    const d = dist(this.x, this.y, p.x, p.y);
    const effRange = f.range * game.getEventDetectionMod() * (this.z > p.z + 0.4 ? 1.15 : 1.0);
    if (d <= effRange) {
      const angToP = Math.atan2(p.y - this.y, p.x - this.x);
      const diff = Math.abs(wrapAngle(angToP - this.angle));
      if (diff <= (f.fov * Math.PI / 360) || d < 46) {
        const hasLos = f.id === "RAVEN_DRONE" || game.hasLineOfSight(this.x, this.y, p.x, p.y, this.z, p.z);
        if (hasLos) {
          this.seesPlayer = true;
          let vis = game.getPlayerVisibility();
          if (game.factions) vis *= game.factions.getPatrolSuspicionMult();
          if (f.id === "POLICE_DOG" && game.wanted.wantedLevel <= 2 && p.equipment.getStatSum("doc_quality") >= 0.85 && !p.isSprinting) {
            vis *= 0.25;
          }
          const rate = 74 * vis * clamp(1.3 - d / effRange, 0.35, 1.35);
          if (this.brain.registerVisual(p.x, p.y, p.vx, p.vy, rate, dt)) {
            if (game.audio) game.audio.playAlert(2);
            game.onPlayerSpotted(p.x, p.y, f.ru, f.id === "WOLF_MERCENARY" ? 40 : 24);
            this.broadcastAlert(p.x, p.y, game);
          }
        }
      }
    }

    // 2. Evidence & Unhidden Body Detection (Bodies as Evidence!)
    this.evidenceTimer += dt;
    if (this.evidenceTimer >= 1.0) {
      this.evidenceTimer = 0;
      // Any patrol spots unhidden corpses nearby -> raises alarm!
      for (const other of game.enemies) {
        if (other !== this && !other.alive && !other.corpseHidden && !other.bodySpotted && dist(this.x, this.y, other.x, other.y) < 155) {
          if (f.id === "RAVEN_DRONE" || game.hasLineOfSight(this.x, this.y, other.x, other.y, this.z, other.z)) {
            other.bodySpotted = true;
            game.wanted.addHeat(22, game, true);
            if (game.audio) game.audio.playAlert(2);
            game.notify(`ТРЕВОГА! Патруль обнаружил тело (${other.brain.faction.ru})!`, "danger");
            this.brain.investigateTarget = { x: other.x, y: other.y };
            this.brain.setState(S.SEARCH);
            this.broadcastAlert(other.x, other.y, game);
            game.registerSearchZone(other.x, other.y, 130);
            break;
          }
        }
      }
      if (f.id === "POLICE_DOG" || f.id === "WOLF_MERCENARY") {
        for (const ev of game.evidences) {
          if (!ev.discovered && dist(this.x, this.y, ev.x, ev.y) < 125) {
            ev.discovered = true;
            game.wanted.addHeat(18, game, true);
            game.notify(`Патруль нашёл улику (${ev.label})!`, "warning");
            this.brain.investigateTarget = { x: ev.x, y: ev.y };
            this.brain.setState(S.SEARCH);
            game.registerSearchZone(ev.x, ev.y, 110);
            break;
          }
        }
      }
    }

    this.brain.tickMemory(dt, this.seesPlayer);

    // Register pulsing Minimap Search Zone whenever AI transitions into SEARCH
    if (this.brain.state === S.SEARCH && prevState !== S.SEARCH) {
      game.registerSearchZone(this.brain.investigateTarget.x || this.x, this.brain.investigateTarget.y || this.y, 115);
    }

    // Commander calls tactical reinforcements if engaged in CHASE/COMBAT
    if (f.isCommander && (this.brain.state === S.CHASE || this.brain.state === S.COMBAT)) {
      this.reinforceCd -= dt;
      if (this.reinforceCd <= 0) {
        this.reinforceCd = 22;
        if (game.audio) game.audio.playAlert(2);
        game.spawnFloatingText(this.x, this.y, this.z + 2.3, "ВЫЗОВ ПОДКРЕПЛЕНИЯ!", "#e0603c");
        game.notify("Командир отряда вызвал подкрепление!", "danger");
        game.spawnWantedHunter(Math.max(2, game.wanted.wantedLevel));
      }
    }

    // 3. Movement & Actions (World-Space Pathfinding + World-Space Combat)
    let vx = 0, vy = 0;
    const spMod = game.getEventSpeedMod();
    let isRunning = false;

    if (this.brain.state === S.PATROL && this.brain.patrolPoints.length) {
      this.laserCharge = 0;
      const pt = this.brain.patrolPoints[this.brain.patrolIdx % this.brain.patrolPoints.length];
      const dd = dist(this.x, this.y, pt.x, pt.y);
      if (dd < 22) {
        this.brain.patrolIdx = (this.brain.patrolIdx + 1) % this.brain.patrolPoints.length;
        this.path = [];
        this.brain.setState(S.IDLE);
      } else {
        const vel = this.steerWithPath(pt.x, pt.y, f.speed * spMod, dt, game);
        vx = vel.vx; vy = vel.vy;
      }
    } else if (this.brain.state === S.SUSPICIOUS) {
      this.laserCharge = 0;
      const ang = Math.atan2(this.brain.investigateTarget.y - this.y, this.brain.investigateTarget.x - this.x);
      this.angle = lerpAngle(this.angle, ang, dt * 5);
    } else if (this.brain.state === S.INVESTIGATE) {
      this.laserCharge = 0;
      const t = this.brain.investigateTarget;
      const dd = dist(this.x, this.y, t.x, t.y);
      if (dd < 26) { this.path = []; this.brain.setState(S.SEARCH); }
      else {
        isRunning = true;
        const vel = this.steerWithPath(t.x, t.y, f.speed * 1.15 * spMod, dt, game);
        vx = vel.vx; vy = vel.vy;
      }
    } else if (this.brain.state === S.SEARCH) {
      this.laserCharge = 0;
      this.angle += dt * 1.9;
    } else if (this.brain.state === S.CHASE) {
      this.laserCharge = Math.max(0, this.laserCharge - dt * 2);
      isRunning = true;
      const t = this.brain.getChaseTarget();
      const dd = dist(this.x, this.y, t.x, t.y) || 1;
      if (f.id === "RAT_INFORMANT") {
        if (dd < 140) { vx = -((t.x - this.x) / dd) * f.chase; vy = -((t.y - this.y) / dd) * f.chase; }
        else if (dd > 220) { const vel = this.steerWithPath(t.x, t.y, f.chase, dt, game); vx = vel.vx; vy = vel.vy; }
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
        if (d <= f.combatRange && this.seesPlayer) this.brain.setState(S.COMBAT);
        else {
          const vel = this.steerWithPath(t.x, t.y, f.chase * spMod, dt, game);
          vx = vel.vx; vy = vel.vy;
        }
      }
    } else if (this.brain.state === S.COMBAT) {
      const aimAngle = Math.atan2(p.y - this.y, p.x - this.x);
      this.angle = lerpAngle(this.angle, aimAngle, dt * 12);
      if (d > f.combatRange * 1.35 || !this.seesPlayer) {
        this.laserCharge = 0;
        this.brain.setState(S.CHASE);
      } else if (f.isSniper && d > 52) {
        // Sniper laser lock-on telegraph (1.35s) before high-velocity shot
        this.laserCharge = Math.min(1, this.laserCharge + dt / 1.35);
        if (this.laserCharge >= 1 && this.brain.attackCd <= 0) {
          this.laserCharge = 0;
          this.attackAnimTimer = 0.36;
          this.brain.attackCd = 2.1;
          const speed = 780;
          const muzzleX = this.x + Math.cos(aimAngle) * 20;
          const muzzleY = this.y + Math.sin(aimAngle) * 20;
          const muzzleZ = this.z + 0.62;
          const flightTime = Math.max(0.06, d / speed);
          const vz = ((p.z + 0.45) - muzzleZ) / flightTime;
          game.projectiles.push(new Projectile(muzzleX, muzzleY, muzzleZ, aimAngle, speed, 34, "enemy", {
            vz, sourceName: f.ru, color: "#e04832", life: 1.0, isSniper: true
          }));
          if (game.audio) game.audio.playGunshot("sniper");
          game.spawnEffect("muzzle", muzzleX, muzzleY, muzzleZ, { angle: aimAngle, color: "#f5c469" });
        }
      } else if (this.brain.attackCd <= 0) {
        this.attackAnimTimer = 0.34;
        const srcName = (f.id === "BOAR_ENFORCER" && this.variant === "hog_goggles") ? "Хряк-наёмник" : f.ru;

        if (d <= (f.meleeRange || 42) || f.hasShield || f.id === "RUNNER_HOUND") {
          // Close-range melee / shield bash / arrest strike (can be PARRIED!)
          game.spawnEffect("slash", this.x + Math.cos(aimAngle) * 16, this.y + Math.sin(aimAngle) * 16, this.z + 0.45, { angle: aimAngle, color: "#c95b34" });
          if (f.id === "POLICE_DOG") {
            this.brain.attackCd = 1.1;
            if (p.stats.energy < 12 && p.stats.health < 35 && p.blockTimer <= 0) {
              game.triggerLose("АРЕСТ", "Патрульная собака-полицейский задержала вас. Без сил к бегству вы доставлены в спецприёмник.");
            } else game.damagePlayer(16, srcName, { attacker: this, isMelee: true });
          } else if (f.id === "RIOT_SHIELD") {
            this.brain.attackCd = 1.35;
            game.damagePlayer(22, srcName, { attacker: this, isMelee: true });
          } else if (f.id === "RUNNER_HOUND") {
            this.brain.attackCd = 0.72;
            game.damagePlayer(15, srcName, { attacker: this, isMelee: true });
          } else if (f.id === "BOAR_ENFORCER") {
            this.brain.attackCd = 1.25;
            game.damagePlayer(28, srcName, { attacker: this, isMelee: true });
          } else {
            this.brain.attackCd = 0.85;
            game.damagePlayer(24, srcName, { attacker: this, isMelee: true });
          }
        } else {
          // World-space firearm projectile
          const spread = f.id === "WOLF_MERCENARY" ? 0.05 : 0.11;
          const fireAngle = aimAngle + randRange(-spread, spread);
          const speed = f.id === "WOLF_MERCENARY" ? 560 : f.id === "BOAR_ENFORCER" ? 490 : 420;
          const dmg = f.id === "BOAR_ENFORCER" ? 24 : f.id === "WOLF_MERCENARY" ? 21 : 16;
          this.brain.attackCd = f.id === "WOLF_MERCENARY" ? 0.9 : f.id === "BOAR_ENFORCER" ? 1.3 : 1.15;
          const muzzleX = this.x + Math.cos(fireAngle) * 18;
          const muzzleY = this.y + Math.sin(fireAngle) * 18;
          const muzzleZ = this.z + 0.55;
          const flightTime = Math.max(0.08, d / speed);
          const vz = ((p.z + 0.45) - muzzleZ) / flightTime;
          game.projectiles.push(new Projectile(muzzleX, muzzleY, muzzleZ, fireAngle, speed, dmg, "enemy", {
            vz, sourceName: srcName, color: "#e09148", life: 0.95
          }));
          if (game.audio) game.audio.playGunshot(f.id === "POLICE_DOG" ? "pistol" : "rifle");
          game.spawnEffect("muzzle", muzzleX, muzzleY, muzzleZ, { angle: fireAngle, color: "#f0c975" });
        }
      }
    }

    this.isMoving = Math.hypot(vx, vy) > 5;
    if (this.isMoving) {
      this.animPhase += dt * (isRunning ? 13.5 : 8.5);
      this.angle = lerpAngle(this.angle, Math.atan2(vy, vx), dt * 8);
      if (f.id !== "RAVEN_DRONE") {
        const res = game.resolveWorldCollision(this.x + vx * dt, this.y + vy * dt, 13, this.z);
        this.x = res.x; this.y = res.y; this.z = res.z;
      } else {
        this.x = clamp(this.x + vx * dt, 20, game.worldW - 20);
        this.y = clamp(this.y + vy * dt, 20, game.worldH - 20);
        this.z = 2.0 + Math.sin(performance.now() * 0.004 + this.animPhase) * 0.12;
      }
    } else {
      this.animPhase += dt * 2.2;
    }

    if (this.attackAnimTimer > 0) this.animState = "attack";
    else if (this.isMoving) this.animState = isRunning ? "run" : "walk";
    else this.animState = "idle";
  }

  broadcastAlert(tx, ty, game) {
    const rad = this.brain.faction.isCommander ? 740 : 520;
    for (const e of game.enemies) {
      if (e !== this && e.alive && dist(this.x, this.y, e.x, e.y) <= rad) e.brain.registerAlert(tx, ty);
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
  addXp(n, amount, notifyFn = null, onLevelUp = null) {
    if (!(n in this.levels)) return;
    this.xp[n] += amount;
    while (this.xp[n] >= this.getNextXp(n) && this.levels[n] < 10) {
      this.xp[n] -= this.getNextXp(n);
      this.levels[n] += 1;
      if (notifyFn) notifyFn(`Навык повышен: ${this.getLabel(n)} (ур. ${this.levels[n]}) · +1 очко Дерева навыков!`, "success");
      if (onLevelUp) onLevelUp(n, this.levels[n]);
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

    this.settings = new SettingsManager();
    this.audio = new UrbanAudioEngine(this.settings);
    this.skillTree = new SkillTreeManager();
    this.factions = new FactionReputationManager();
    this.runStats = new RunStatsManager();
    this.particles = new ParticlePool(260);
    this.floatingPool = new FloatingTextPool(48);
    this.gamepad = new GamepadInputAdapter();
    this.tutorial = new TutorialManager(this.settings);

    this.lootSpawner = new LootSpawner();
    this.crafting = new CraftingManager(this.db);
    this.wanted = new WantedManager();
    this.missions = new MissionManager();
    this.saveManager = new SaveManager();

    this.keys = new Set();
    this.mouse = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    this.touchMove = { x: 0, y: 0 };
    this.touchCrouch = false;
    this.gamepadCrouch = false;
    this.gamepadSprint = false;
    this.rebindAction = null;
    this.settingsTab = "general";
    this.missionsTab = "quests";

    // Isometric 2:1 Architecture Subsystems (tileWidth=64, tileHeight=32)
    this.iso = new IsoProjection(64, 32, 32, 24);
    this.isoCamera = new IsoCamera(this.iso);
    this.depthSorter = new IsoDepthSorter();
    this.tileBatcher = new IsoTileBatcher(this.iso, this.worldW, this.worldH, 600, 500, 14);
    this.pathfinder = new WorldPathfinder(this.worldW, this.worldH, 32);

    this.projectiles = [];
    this.effects = [];
    this.traps = [];
    this.searchZones = [];
    this.surfacePatches = [];
    this.pendingEventChoice = null;
    this.showAiRoutes = false;
    this.fpsSmoothed = 60;
    this.hoveredWorld = { x: 260, y: 480, z: 0 };
    this.hasStartedRun = false;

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
    this.puddleRippleTimer = 0;
    this.activeEvent = null;
    this.eventCooldown = 48;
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
    this.isoCamera.snapTo(this.player.x, this.player.y, this.player.z);
    this.bindInput();
    this.bindTouchControls();
    this.bindSaveImportInput();
    this.resize();
    this.updateHUD();
    this.renderQuickbar();
    this.updateMenuContinueBtn();
    this.syncTouchVisibility();

    this.lastTs = performance.now();
    requestAnimationFrame(ts => this.loop(ts));
  }

  // Backward-compatible getter so tests/debug inspecting game.floatingTexts still work
  get floatingTexts() {
    return this.floatingPool.getActiveList();
  }

  onSkillLevelUp() {
    this.skillTree.addPoint(1);
    if (this.audio) this.audio.playInteract("levelup");
  }

  toggleMute() {
    this.audio.unlock();
    this.settings.data.muted = !this.settings.data.muted;
    this.settings.save();
    this.audio.applyVolumes();
    const btn = document.getElementById("btn-mute-hud");
    if (btn) btn.textContent = this.settings.data.muted ? "🔇" : "🔊";
    this.notify(this.settings.data.muted ? "Звук выключен" : "Звук включён", "info");
  }

  initPlayer() {
    const inv = new InventoryComponent(18, 20.0);
    inv.addItemById(this.db, "food_bread", 2);
    inv.addItemById(this.db, "drink_water", 2);
    inv.addItemById(this.db, "med_bandage", 2);
    inv.addItemById(this.db, "tool_lockpick", 2);
    inv.addItemById(this.db, "melee_pipe", 1);
    inv.addItemById(this.db, "throw_bottle", 2);
    inv.addItemById(this.db, "throw_brick", 2);
    inv.addItemById(this.db, "trap_noise_can", 1);
    inv.addItemById(this.db, "tool_repair_kit", 1);
    inv.addItemById(this.db, "doc_passport", 1);
    inv.addItemById(this.db, "cloth_mask", 1);
    const eq = new EquipmentComponent();
    const shivData = this.db.items.get("melee_shiv");
    if (shivData) eq.equipItem(new ItemInstance(shivData, 1), inv);
    this.player = {
      x: 260, y: 480, z: 0, vx: 0, vy: 0, angle: 0, money: 180,
      isSprinting: false, isCrouching: false, inShadow: false, indoors: false,
      currentSurface: "asphalt",
      alive: true, deathProgress: 0,
      animState: "idle", animPhase: 0, attackTimer: 0, attackCd: 0,
      comboStep: 0, comboWindow: 0,
      blockTimer: 0, parryWindow: 0, blockCd: 0,
      interactAnimTimer: 0, finisherTimer: 0,
      draggingBody: null,
      navPath: [], navIdx: 0,
      stats: { health: 100, energy: 100, hunger: 15, thirst: 15, stress: 10 },
      inventory: inv,
      equipment: eq,
      skills: new SkillComponent(),
      noiseTimer: 0, stepSoundTimer: 0, evidenceTimer: 0, nearestInteractable: null
    };
  }

  generateCity() {
    this.buildings = [];
    this.roads = [];
    this.lamps = [];
    this.shadows = [];
    this.elevations = [];
    this.platforms = [];
    this.stairs = [];
    this.allElevatedZones = [];
    this.containers = [];
    this.cameras = [];
    this.safehouses = [];
    this.vendors = [];
    this.terminals = [];
    this.evidences = [];
    this.enemies = [];
    this.patrolVans = [];
    this.projectiles = [];
    this.effects = [];
    this.traps = [];
    this.searchZones = [];
    this.surfacePatches = [];
    if (this.particles) this.particles.clear();
    if (this.floatingPool) this.floatingPool.clear();

    for (const d of this.db.districts) {
      const ox = d.rect.x, oy = d.rect.y, sw = d.rect.w, sh = d.rect.h;
      this.roads.push({ x: ox, y: oy + sh * 0.5 - 52, w: sw, h: 104 });
      this.roads.push({ x: ox + sw * 0.5 - 52, y: oy, w: 104, h: sh });

      // Surface Noise Zones: Puddles, Broken Glass, Metal Grates on streets
      this.surfacePatches.push(
        { x: ox + 220, y: oy + sh * 0.5 - 24, w: 68, h: 42, kind: "puddle" },
        { x: ox + sw * 0.5 + 140, y: oy + sh * 0.5 + 8, w: 72, h: 38, kind: "puddle" },
        { x: ox + 350, y: oy + sh * 0.5 + 22, w: 46, h: 28, kind: "glass" },
        { x: ox + sw * 0.5 - 32, y: oy + 260, w: 54, h: 34, kind: "metal" },
        { x: ox + sw * 0.5 - 28, y: oy + sh - 220, w: 56, h: 34, kind: "metal" }
      );

      // Parked Black Patrol Van near district checkpoint (like reference photo)
      if (d.danger >= 2) {
        this.patrolVans.push({
          x: ox + sw * 0.5 - 165,
          y: oy + sh * 0.5 - 38,
          w: 76,
          h: 34,
          z: 0,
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
        const bHeight = 2.4 + ((d.gx + d.gy + i) % 3) * 0.65 + (d.id === "downtown" ? 1.1 : 0);
        // Make block 0 in every district an enterable building with doorway & interior carpet!
        const enterable = (i === 0);
        const door = enterable ? { x: b.x + b.w * 0.5 - 24, y: b.y + b.h, w: 48, h: 16 } : null;
        const bObj = { ...b, color: d.building, accent: d.accent, height: bHeight, occludeAlpha: 1.0, enterable, door, interiorAlpha: 1.0 };
        this.buildings.push(bObj);
        this.shadows.push({ x: b.x + b.w * 0.5 - 60, y: b.y + b.h + 10, w: 120, h: 72 });
        this.lamps.push({ x: b.x - 24, y: b.y - 24, z: 0, color: d.accent, broken: false });

        const ltId = d.loot_tables[i % d.loot_tables.length];
        const lt = this.db.lootTables.get(ltId);
        const locked = (i === 1 || i === 3) && d.danger >= 2;
        const cont = new StorageContainer(b.x + b.w + 26, b.y + b.h * 0.5, `${lt ? lt.name : "Ящик"} (${d.name})`, ltId, locked, clamp(Math.floor(d.danger / 2), 1, 3));
        cont.z = 0;
        this.lootSpawner.populateContainer(cont, ltId, this.db);
        this.containers.push(cont);

        if (enterable) {
          // Bonus indoor stash container inside enterable building (hidden behind roof until player enters!)
          const inCont = new StorageContainer(b.x + b.w - 44, b.y + 42, `Интерьер: ${lt ? lt.name : "Квартира"} (${d.name})`, ltId, false, 1);
          inCont.z = 0;
          inCont.indoorBuilding = bObj;
          this.lootSpawner.populateContainer(inCont, ltId, this.db);
          this.containers.push(inCont);
        }
      });

      // --- MULTI-LEVEL ARCHITECTURE PER DISTRICT ---
      // 1) Raised Concrete Terrace / Loading Dock (Elevation Z = 1.0) + South Staircase
      const terrace = { x: ox + 416, y: oy + 128, w: 112, h: 160, z: 1.0, kind: "elevation", color: d.building };
      this.elevations.push(terrace);
      this.allElevatedZones.push(terrace);
      this.stairs.push({ x: ox + 448, y: oy + 288, w: 64, h: 64, zFrom: 0, zTo: 1.0, dir: "N" });

      // Bonus elevated supply crate on concrete terrace
      const elLtId = d.loot_tables[0];
      const elCont = new StorageContainer(ox + 472, oy + 188, `Ящик на возвышенности (${d.name})`, elLtId, false, 1);
      elCont.z = 1.0;
      this.lootSpawner.populateContainer(elCont, elLtId, this.db);
      this.containers.push(elCont);

      // 2) Elevated Steel Catwalk Platform (SW courtyard, Z = 1.0) + North Staircase
      const swPlat = { x: ox + 416, y: oy + 608, w: 112, h: 144, z: 1.0, kind: "platform", openN: true, openW: false };
      this.platforms.push(swPlat);
      this.allElevatedZones.push(swPlat);
      this.stairs.push({ x: ox + 448, y: oy + 560, w: 64, h: 48, zFrom: 0, zTo: 1.0, dir: "S" });

      // 3) Elevated Steel Overlook Platform (SE courtyard, Z = 1.0) + Twin N/S Staircases
      const sePlat = { x: ox + 992, y: oy + 592, w: 160, h: 176, z: 1.0, kind: "platform", openN: true, openW: false };
      this.platforms.push(sePlat);
      this.allElevatedZones.push(sePlat);
      this.stairs.push({ x: ox + 1024, y: oy + 552, w: 64, h: 40, zFrom: 0, zTo: 1.0, dir: "S" });
      this.stairs.push({ x: ox + 1024, y: oy + 768, w: 64, h: 48, zFrom: 0, zTo: 1.0, dir: "N" });

      for (let c = 0; c < d.cameras; c++) {
        const cx = ox + 180 + (c % 3) * 380;
        const cy = oy + (c < 3 ? sh * 0.5 - 64 : sh * 0.5 + 64);
        this.cameras.push({
          x: cx, y: cy, z: 0, baseAngle: c < 3 ? Math.PI * 0.5 : -Math.PI * 0.5,
          angle: 0, phase: Math.random() * Math.PI * 2, range: 255, fov: 55,
          disabled: false, jamTimer: 0, alert: 0,
          getPrompt() { return this.disabled ? "Камера отключена" : "[E] Отключить камеру (Хакинг / Кусачки)"; }
        });
      }

      if (["residential", "suburbs", "slums", "abandoned"].includes(d.id)) {
        const shObj = new Safehouse("sh_" + d.id, ox + sw - 130, oy + sh - 110, "Убежище: " + d.name, d.id);
        shObj.z = 0;
        this.safehouses.push(shObj);
      }
      if (["slums", "port", "metro"].includes(d.id)) {
        const vName = d.id === "slums" ? "Скупщик «Крот» (Трущобы)" : d.id === "port" ? "Контрабандист «Якорь» (Порт)" : "Информатор «Шепот» (Метро)";
        const vObj = new BlackMarketVendor(ox + 150, oy + sh - 115, vName, d.id);
        vObj.z = 0;
        this.vendors.push(vObj);
      }
      if (d.id === "downtown") {
        this.terminals.push({ id: "term_downtown", x: ox + sw * 0.5, y: oy + sh * 0.5, z: 0, name: "Центральный сервер МВД", mode: "hack", hacked: false });
        this.terminals.push({ id: "precinct_deal", x: ox + sw * 0.5 - 110, y: oy + sh * 0.5 + 88, z: 0, name: "Участок: Сдача / Сделка", mode: "surrender_deal", hacked: false });
      }
      if (d.id === "metro") this.terminals.push({ id: "term_metro", x: ox + sw * 0.5 + 110, y: oy + sh * 0.5, z: 0, name: "Узел связи Метро", mode: "hack", hacked: false });
      if (d.id === "abandoned") this.terminals.push({ id: "term_resistance", x: ox + sw * 0.5, y: oy + sh * 0.5 + 110, z: 0, name: "Ретранслятор Сопротивления", mode: "hack", hacked: false });
      if (d.id === "port") this.terminals.push({ id: "port_escape", x: ox + sw - 120, y: oy + 140, z: 0, name: "Грузовой причал №4", mode: "port_escape", hacked: false });
      if (d.id === "slums") this.terminals.push({ id: "fake_death_clinic", x: ox + sw - 140, y: oy + 150, z: 0, name: "Подпольный морг-клиника", mode: "fake_death_clinic", hacked: false });

      const patrols = clamp(d.patrols, 2, 4);
      for (let p = 0; p < patrols; p++) {
        let fac = "POLICE_DOG";
        let variant = null;
        if (p === 1 && d.danger >= 2) {
          fac = d.id === "downtown" || d.id === "port" ? "RIOT_SHIELD" : "BOAR_ENFORCER";
          variant = d.gx % 2 === 0 ? "boar_helmet" : "hog_goggles";
        } else if (p === 2 && d.danger >= 3) {
          fac = d.id === "industrial" || d.id === "slums" ? "RUNNER_HOUND" : "SQUAD_COMMANDER";
        } else if (d.danger >= 5 && p === 3) {
          fac = "RAVEN_DRONE";
        } else if (d.crime >= 4 && p === 2) {
          fac = "RAT_INFORMANT";
        }
        let px = ox + sw * 0.5 + randRange(-170, 170);
        let py = oy + sh * 0.5 + randRange(-38, 38);
        const safe = this.resolveWorldCollision(px, py, 14, 0);
        px = safe.x; py = safe.y;
        const enemy = new AIController(px, py, fac, [
          { x: ox + sw * 0.5 - 230, y: oy + sh * 0.5 },
          { x: ox + sw * 0.5 + 230, y: oy + sh * 0.5 },
          { x: ox + sw * 0.5, y: oy + sh * 0.5 + 210 },
          { x: ox + sw * 0.5, y: oy + sh * 0.5 - 210 }
        ], variant);
        if (fac !== "RAVEN_DRONE") enemy.z = safe.z;
        this.enemies.push(enemy);
      }

      // Elevated Sniper perched on the SE Overlook Platform in high-danger districts!
      if (d.danger >= 3) {
        const sn = new AIController(sePlat.x + 80, sePlat.y + 88, "SNIPER_OWL", [
          { x: sePlat.x + 56, y: sePlat.y + 62 },
          { x: sePlat.x + 112, y: sePlat.y + 116 }
        ]);
        sn.z = 1.0;
        this.enemies.push(sn);
      }
    }

    // Bake world-space A* navigation grid and clear cached iso tile chunks
    this.pathfinder.bake(this);
    this.tileBatcher.invalidate();
  }

  bindInput() {
    window.addEventListener("resize", () => { this.resize(); this.syncTouchVisibility(); });
    const unlockAudio = () => { if (this.audio) this.audio.unlock(); };
    window.addEventListener("pointerdown", unlockAudio, { passive: true });
    window.addEventListener("keydown", unlockAudio, { passive: true });

    window.addEventListener("mousemove", e => {
      this.mouse.x = e.clientX;
      this.mouse.y = e.clientY;
      if (!this.inMainMenu && !this.activeModal) this.lastMouseMoveTime = performance.now();
      if (this.inMainMenu && this.menuBgLayer) {
        const nx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * -18;
        const ny = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * -10;
        this.menuBgLayer.style.transform = `translate3d(${nx.toFixed(1)}px, ${ny.toFixed(1)}px, 0) scale(1.05)`;
      }
    });

    // Isometric Mouse Interaction: LMB = Melee/Bolt, RMB = Click-to-Navigate (Inverse Projection + A*)
    this.canvas.addEventListener("contextmenu", e => e.preventDefault());
    this.canvas.addEventListener("mousedown", e => {
      if (this.inMainMenu || this.isPaused || this.isGameOver || this.activeModal) return;
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      const worldPt = this.isoCamera.screenToWorldElevated(e.clientX, e.clientY, this.allElevatedZones);
      if (e.button === 0) {
        this.playerAttack(worldPt);
      } else if (e.button === 2) {
        const path = this.pathfinder.findPath(this.player.x, this.player.y, worldPt.x, worldPt.y, 420);
        if (path.length > 0) {
          this.player.navPath = path;
          this.player.navIdx = 0;
          this.spawnEffect("click", worldPt.x, worldPt.y, worldPt.z, { color: "#b8a352" });
          this.tutorial.notifyAction("move");
        }
      }
    });

    // Isometric Camera Zoom (Scroll Wheel with configurable zoom sensitivity)
    this.canvas.addEventListener("wheel", e => {
      if (this.inMainMenu || this.activeModal) return;
      e.preventDefault();
      const sens = this.settings.data.zoomSensitivity || 1.0;
      this.isoCamera.adjustZoom(e.deltaY > 0 ? -0.1 : 0.1, sens);
    }, { passive: false });

    window.addEventListener("keydown", e => {
      if (e.target.tagName === "INPUT" && !this.rebindAction) return;
      const code = e.code;

      // Key rebinding capture mode inside Settings modal
      if (this.rebindAction) {
        e.preventDefault();
        if (code !== "Escape") {
          this.settings.setBind(this.rebindAction, code);
          this.notify(`Клавиша назначена: ${SettingsManager.formatCode(code)}`, "success");
        }
        this.rebindAction = null;
        if (this.activeModal === "settings") this.renderModal();
        return;
      }

      this.keys.add(code);
      if (code === "Escape") {
        e.preventDefault();
        if (this.isGameOver) return;
        if (this.activeModal) this.closeModal();
        else if (!this.inMainMenu) this.openModal("pause");
        return;
      }
      if (this.inMainMenu) {
        if (code === "Enter" && !this.activeModal) {
          e.preventDefault();
          this.startNewGame();
        }
        return;
      }
      if (this.isGameOver) return;

      if (code === "KeyI" || code === "Tab") {
        e.preventDefault();
        this.tutorial.notifyAction("menus");
        this.activeModal === "inventory" ? this.closeModal() : this.openModal("inventory");
        return;
      }
      if (code === "KeyK") { this.tutorial.notifyAction("menus"); this.activeModal === "crafting" ? this.closeModal() : this.openModal("crafting"); return; }
      if (code === "KeyJ") { this.tutorial.notifyAction("menus"); this.activeModal === "missions" ? this.closeModal() : this.openModal("missions"); return; }
      if (code === "KeyV") { this.activeModal === "squad" ? this.closeModal() : this.openModal("squad"); return; }
      if (code === "KeyT" && !this.activeModal) { this.toggleAiRoutes(); return; }
      if ((code === "Equal" || code === "NumpadAdd") && !this.activeModal) { this.isoCamera.adjustZoom(0.12, this.settings.data.zoomSensitivity || 1.0); return; }
      if ((code === "Minus" || code === "NumpadSubtract") && !this.activeModal) { this.isoCamera.adjustZoom(-0.12, this.settings.data.zoomSensitivity || 1.0); return; }

      if (this.activeModal || this.isPaused) return;

      const meleeKey = this.settings.getBind("melee");
      const blockKey = this.settings.getBind("block");
      const throwKey = this.settings.getBind("throwItem");
      const interactKey = this.settings.getBind("interact");
      const trapKey = this.settings.getBind("trap");

      // Shift + Space triggers defensive Block / Parry; plain Space triggers 3-Hit Melee Combo!
      if (code === meleeKey) {
        e.preventDefault();
        if (!e.repeat) {
          if (e.shiftKey) this.triggerBlock();
          else this.playerMeleeAttack();
        }
      } else if (code === blockKey) {
        e.preventDefault();
        if (!e.repeat) this.triggerBlock();
      } else if (code === throwKey) {
        e.preventDefault();
        if (!e.repeat) this.playerThrowActive();
      } else if (code === trapKey) {
        e.preventDefault();
        if (!e.repeat) this.placeActiveTrap();
      } else if (code === interactKey) {
        if (!e.repeat) this.interactNearest();
      } else if (["Digit1", "Digit2", "Digit3", "Digit4", "Digit5"].includes(code)) {
        this.useInventorySlot(Number(code.replace("Digit", "")) - 1);
      }
    });

    window.addEventListener("keyup", e => {
      if ((e.code === "Space" || e.code === this.settings.getBind("melee")) && !this.inMainMenu && !this.activeModal) e.preventDefault();
      this.keys.delete(e.code);
    });
    window.addEventListener("blur", () => this.keys.clear());
  }

  bindTouchControls() {
    const joyZone = document.getElementById("touch-joy-zone");
    const knob = document.getElementById("touch-joy-knob");
    if (joyZone && knob) {
      let activeId = null;
      const updateJoy = (clientX, clientY) => {
        const rect = joyZone.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        let dx = clientX - cx, dy = clientY - cy;
        const maxR = 40;
        const len = Math.hypot(dx, dy);
        if (len > maxR) { dx = (dx / len) * maxR; dy = (dy / len) * maxR; }
        knob.style.left = `${34 + dx}px`;
        knob.style.top = `${34 + dy}px`;
        this.touchMove.x = dx / maxR;
        this.touchMove.y = dy / maxR;
      };
      const resetJoy = () => {
        activeId = null;
        knob.style.left = "34px"; knob.style.top = "34px";
        this.touchMove.x = 0; this.touchMove.y = 0;
      };
      joyZone.addEventListener("pointerdown", e => { activeId = e.pointerId; joyZone.setPointerCapture(e.pointerId); updateJoy(e.clientX, e.clientY); });
      joyZone.addEventListener("pointermove", e => { if (e.pointerId === activeId) updateJoy(e.clientX, e.clientY); });
      joyZone.addEventListener("pointerup", e => { if (e.pointerId === activeId) resetJoy(); });
      joyZone.addEventListener("pointercancel", resetJoy);
    }

    document.querySelectorAll("#touch-actions .touch-btn").forEach(btn => {
      btn.addEventListener("pointerdown", e => {
        e.preventDefault();
        if (this.inMainMenu || this.isPaused || this.activeModal) return;
        const act = btn.dataset.act;
        if (act === "melee") this.playerMeleeAttack();
        else if (act === "block") this.triggerBlock();
        else if (act === "throw") this.playerThrowActive();
        else if (act === "interact") this.interactNearest();
        else if (act === "trap") this.placeActiveTrap();
        else if (act === "crouch") {
          this.touchCrouch = !this.touchCrouch;
          btn.style.borderColor = this.touchCrouch ? "#d4be68" : "#595d60";
        }
      });
    });
  }

  syncTouchVisibility() {
    const el = document.getElementById("touch-controls");
    if (!el) return;
    el.style.display = (!this.inMainMenu && this.settings.shouldShowTouchControls()) ? "block" : "none";
  }

  bindSaveImportInput() {
    const inp = document.getElementById("save-import-input");
    if (!inp) return;
    inp.addEventListener("change", () => {
      const file = inp.files && inp.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (this.saveManager.importJSON(String(reader.result || ""), this)) {
          if (this.inMainMenu) this.loadSlot("slot_1");
          else { this.closeModal(); this.updateHUD(); this.renderQuickbar(); }
        }
      };
      reader.readAsText(file);
      inp.value = "";
    });
  }

  toggleAiRoutes() {
    this.showAiRoutes = !this.showAiRoutes;
    this.notify(this.showAiRoutes ? "Отображение маршрутов ИИ (изометрия): ВКЛ" : "Отображение маршрутов ИИ: ВЫКЛ", "info");
  }

  spawnEffect(type, x, y, z, extra = {}) {
    this.effects.push({
      type, x, y, z,
      angle: extra.angle ?? 0,
      radius: extra.radius ?? 24,
      color: extra.color || "#b8a352",
      life: extra.life ?? (type === "click" ? 0.55 : type === "slash" ? 0.24 : 0.18),
      maxLife: extra.life ?? (type === "click" ? 0.55 : type === "slash" ? 0.24 : 0.18)
    });
  }

  spawnFloatingText(x, y, z, text, color = "#e36847", duration = 0.9) {
    this.floatingPool.spawn(x, y, z, text, color, duration);
  }

  registerSearchZone(x, y, radius = 115) {
    const existing = this.searchZones.find(z => dist(z.x, z.y, x, y) < 80);
    if (existing) { existing.timer = 11; existing.radius = Math.max(existing.radius, radius); return; }
    this.searchZones.push({ x, y, radius, timer: 11, maxTimer: 11 });
    if (this.searchZones.length > 8) this.searchZones.shift();
  }

  breakLamp(lamp) {
    if (!lamp || lamp.broken) return false;
    lamp.broken = true;
    this.runStats.add("lampsSmashed", 1);
    if (this.audio) this.audio.playLampBreak();
    this.particles.burst("glass", lamp.x, lamp.y, 1.9, 14, "#d8e6ee", 125);
    this.particles.burst("spark", lamp.x, lamp.y, 2.0, 8, "#e8d37e", 110);
    this.spawnFloatingText(lamp.x, lamp.y, 2.3, "ФОНАРЬ РАЗБИТ · ТЬМА", "#9db2c4", 1.1);
    this.emitNoise(lamp.x, lamp.y, 210);
    this.notify("Фонарь разбит! Создана тёмная зона для скрытности.", "info");
    return true;
  }

  /**
   * Defensive Block & Timed Parry-Counter (Shift + Space or F)
   */
  triggerBlock() {
    const p = this.player;
    if (!p.alive || p.blockCd > 0) return false;
    if (p.stats.energy < 7) {
      this.spawnFloatingText(p.x, p.y, p.z + 1.9, "НЕТ ЭНЕРГИИ", "#8a8f94");
      return false;
    }
    const wideParry = this.skillTree.has("iron_parry");
    p.blockTimer = wideParry ? 0.68 : 0.55;
    p.parryWindow = wideParry ? 0.40 : 0.28;
    p.blockCd = 0.85;
    p.stats.energy = clamp(p.stats.energy - 7, 0, 100);
    this.spawnFloatingText(p.x, p.y, p.z + 1.95, "БЛОК", "#8fb3d4", 0.55);
    if (this.audio) this.audio.playMeleeSwing("baton", 1);
    this.tutorial.notifyAction("combat");
    return true;
  }

  /**
   * Dedicated 3-Hit Melee Combo Strike (Spacebar or close-range LMB)
   * Supports durability wear, lamp smashing, 3rd-hit heavy finisher, and Skill Tree perks.
   */
  playerMeleeAttack(overrideAngle = null) {
    const p = this.player;
    if (!p.alive || p.attackCd > 0) return false;
    const weapon = p.equipment.getActiveMeleeWeapon(p.inventory);
    if (p.stats.energy < Math.max(3, weapon.stamina * 0.6)) {
      this.spawnFloatingText(p.x, p.y, p.z + 1.9, "НЕТ ЭНЕРГИИ", "#8a8f94");
      return false;
    }

    // Drop dragged body if attacking
    if (p.draggingBody) {
      p.draggingBody = null;
      this.notify("Вы бросили тело перед схваткой.", "info");
    }

    // 3-Hit Combo progression
    if (p.comboWindow > 0 && p.comboStep < 3) p.comboStep += 1;
    else p.comboStep = 1;
    const isCombo3 = p.comboStep === 3;
    p.comboWindow = isCombo3 ? 0 : 0.92;

    const athBonus = (p.skills.getLevel("Athletics") - 1) * 2.5;
    const heavyBonus = this.skillTree.has("heavy_blow") ? 1.2 : 1.0;
    const shieldBreaker = isCombo3 && this.skillTree.has("shield_breaker");
    const comboMult = isCombo3 ? 1.45 : p.comboStep === 2 ? 1.12 : 1.0;
    const coneHalf = shieldBreaker ? Math.PI : (weapon.style === "machete" || weapon.style === "pipe" || isCombo3) ? 1.42 : 1.15;
    const reach = weapon.range + (isCombo3 ? 20 : 14);

    let aimAngle = overrideAngle !== null ? overrideAngle : p.angle;
    if (overrideAngle === null) {
      let hasInCone = false, nearest = null, nearestD = reach;
      for (const e of this.enemies) {
        if (!e.alive || e.brain.faction.id === "RAVEN_DRONE" || Math.abs(e.z - p.z) >= 0.85) continue;
        const d = dist(p.x, p.y, e.x, e.y);
        if (d <= reach) {
          const a = Math.atan2(e.y - p.y, e.x - p.x);
          if (Math.abs(wrapAngle(a - aimAngle)) <= coneHalf) hasInCone = true;
          if (d < nearestD) { nearestD = d; nearest = e; }
        }
      }
      if (!hasInCone && nearest) aimAngle = Math.atan2(nearest.y - p.y, nearest.x - p.x);
    }

    p.angle = aimAngle;
    p.attackTimer = isCombo3 ? 0.34 : 0.28;
    p.attackCd = weapon.cooldown * (isCombo3 ? 1.15 : 0.92);
    p.stats.energy = clamp(p.stats.energy - weapon.stamina * (isCombo3 ? 1.2 : 1.0), 0, 100);
    if (this.audio) this.audio.playMeleeSwing(weapon.style, p.comboStep);
    this.tutorial.notifyAction("combat");

    // Allow breaking nearby street lamps with melee strike!
    for (const l of this.lamps) {
      if (!l.broken && dist(p.x, p.y, l.x, l.y) <= reach + 6 && p.z < 0.45) {
        const angToL = Math.atan2(l.y - p.y, l.x - p.x);
        if (Math.abs(wrapAngle(angToL - aimAngle)) <= coneHalf) {
          this.breakLamp(l);
        }
      }
    }

    let hitCount = 0;
    const stealthTreeMult = this.skillTree.has("finisher_master") ? 1.4 : 1.0;
    const extraStun = (this.skillTree.has("heavy_blow") ? 0.25 : 0) + (isCombo3 ? 0.45 : 0);

    for (const e of this.enemies) {
      if (!e.alive || e.brain.faction.id === "RAVEN_DRONE") continue;
      const d = dist(p.x, p.y, e.x, e.y);
      if (d <= reach && Math.abs(e.z - p.z) < 0.85) {
        const angToE = Math.atan2(e.y - p.y, e.x - p.x);
        if (Math.abs(wrapAngle(angToE - aimAngle)) <= coneHalf || d < 28) {
          const silentBackstab = !e.seesPlayer && (p.inShadow || p.isCrouching);
          const dmg = (weapon.damage + athBonus) * heavyBonus * comboMult * (silentBackstab ? weapon.stealthMult * stealthTreeMult : 1.0);
          e.takeDamage(dmg, this, silentBackstab, {
            knockback: weapon.knockback * (isCombo3 ? 1.45 : 1.0),
            stun: weapon.stun + extraStun,
            style: weapon.style,
            combo3: isCombo3,
            isCrit: isCombo3 || silentBackstab,
            breaksShield: shieldBreaker
          });
          this.spawnEffect("spark", e.x, e.y, e.z + 0.55, { color: (silentBackstab || isCombo3) ? "#e2cb74" : "#c95b34" });
          hitCount++;
        }
      }
    }

    const slashColor = isCombo3 ? "#e8c866"
      : weapon.style === "machete" || weapon.style === "knife" ? "#d4d0c5"
      : weapon.style === "crowbar" || weapon.style === "pipe" ? "#d4be68"
      : weapon.style === "baton" ? "#7ea0bd" : "#b8a352";

    this.spawnEffect("slash", p.x + Math.cos(aimAngle) * (weapon.range * 0.42), p.y + Math.sin(aimAngle) * (weapon.range * 0.42), p.z + 0.45, {
      angle: aimAngle,
      radius: Math.max(20, weapon.range * (isCombo3 ? 0.60 : 0.45)),
      color: slashColor,
      life: isCombo3 ? 0.30 : 0.24
    });

    if (hitCount > 0) {
      if (isCombo3) {
        this.runStats.add("comboFinishers", 1);
        this.isoCamera.triggerShake(7.5, 0.22);
      } else {
        this.isoCamera.triggerShake(3.2, 0.12);
      }
      p.skills.addXp("Athletics", 8 * hitCount, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());

      // Weapon durability wear (reduced by Repair skill + Craftsman perk)
      if (weapon.inst && !weapon.broken) {
        const wearBase = 4.2 * (1 - clamp((p.skills.getLevel("Repair") - 1) * 0.06, 0, 0.45)) * (this.skillTree.has("craftsman") ? 0.55 : 1.0);
        const prev = weapon.inst.durability;
        weapon.inst.durability = Math.max(0, +(prev - wearBase).toFixed(1));
        if (weapon.inst.durability <= 0 && prev > 0) {
          this.spawnFloatingText(p.x, p.y, p.z + 2.2, "ОРУЖИЕ СЛОМАНО!", "#e0603c", 1.3);
          this.notify(`Оружие сломано: ${weapon.inst.data.name}! Почините его в Инвентаре [I].`, "danger");
          if (this.audio) this.audio.playInteract("fail");
        } else if (weapon.inst.durability < 20 && prev >= 20) {
          this.notify(`${weapon.inst.data.name} сильно изношено (<20%) — нужен ремонт!`, "warning");
        }
      }
    }

    const effNoise = weapon.noise * (p.isCrouching ? 0.55 : 1.0);
    if (effNoise > 35) this.emitNoise(p.x, p.y, effNoise);
    return hitCount > 0;
  }

  /**
   * Silent / Stunned Finisher on [E]
   */
  executeFinisher(enemy) {
    const p = this.player;
    if (!enemy || !enemy.alive) return false;
    const weapon = p.equipment.getActiveMeleeWeapon(p.inventory);
    const a = Math.atan2(enemy.y - p.y, enemy.x - p.x);
    p.angle = a;
    p.attackTimer = 0.36;
    p.finisherTimer = 0.40;
    p.attackCd = 0.45;
    if (this.audio) this.audio.playFinisher();
    this.isoCamera.triggerShake(8.0, 0.25);
    this.spawnEffect("slash", enemy.x, enemy.y, enemy.z + 0.5, { angle: a, radius: 30, color: "#e8d37e", life: 0.30 });
    enemy.takeDamage(Math.max(enemy.hp + 20, weapon.damage * 4), this, true, {
      finisher: true, breaksShield: true, style: weapon.style, isCrit: true
    });
    if (this.skillTree.has("finisher_master")) {
      p.stats.health = clamp(p.stats.health + 10, 0, 100);
      p.stats.stress = clamp(p.stats.stress - 12, 0, 100);
    }
    this.tutorial.notifyAction("stealth");
    this.notify(`Тихое добивание (${enemy.brain.faction.ru})! Спрячьте тело [E], чтобы патрули не подняли тревогу.`, "success");
    return true;
  }

  getActiveThrowableSlot() {
    const slots = this.player.inventory.slots;
    for (let i = 0; i < slots.length; i++) {
      if (!slots[i].isEmpty() && slots[i].item.data.category === "Throwable") return slots[i];
    }
    return null;
  }

  getActiveTrapSlot() {
    const slots = this.player.inventory.slots;
    for (let i = 0; i < slots.length; i++) {
      if (!slots[i].isEmpty() && slots[i].item.data.category === "Trap") return slots[i];
    }
    return null;
  }

  /**
   * Throw Bottle / Brick / Throwing Knife / Grenade on [Q]
   */
  playerThrowActive(targetWorld = null) {
    const p = this.player;
    if (!p.alive || p.attackCd > 0) return false;
    const sl = this.getActiveThrowableSlot();
    if (!sl) {
      this.spawnFloatingText(p.x, p.y, p.z + 1.9, "НЕТ МЕТАТЕЛЬНОГО", "#8a8f94");
      return false;
    }
    const item = sl.item.data;
    const m = item.modifiers || {};
    const kind = m.throw_kind || "brick";
    const deadeye = this.skillTree.has("deadeye_throw") ? 1.35 : 1.0;
    const sapper = (kind === "grenade" && this.skillTree.has("sapper")) ? 1.5 : 1.0;

    const mouseActive = (performance.now() - (this.lastMouseMoveTime || 0)) < 1400;
    const dest = targetWorld || (mouseActive ? this.hoveredWorld : {
      x: p.x + Math.cos(p.angle) * (m.throw_range || 240) * 0.72,
      y: p.y + Math.sin(p.angle) * (m.throw_range || 240) * 0.72,
      z: p.z
    });

    const aimAngle = Math.atan2(dest.y - p.y, dest.x - p.x);
    const maxR = (m.throw_range || 300) * deadeye;
    const d = clamp(dist(p.x, p.y, dest.x, dest.y), 45, maxR);
    const speed = (m.throw_speed || 460) * (kind === "knife" ? 1.08 : 1.0);
    const flightT = clamp(d / speed, 0.14, 0.78);
    const gravity = kind === "knife" ? 1.4 : 4.2;

    p.angle = aimAngle;
    p.attackTimer = 0.24;
    p.attackCd = 0.48;
    p.stats.energy = clamp(p.stats.energy - 4, 0, 100);
    p.inventory.removeItemAt(sl.index, 1);

    const mx = p.x + Math.cos(aimAngle) * 16;
    const my = p.y + Math.sin(aimAngle) * 16;
    const mz = p.z + 0.58;
    const vz = (((dest.z || 0) + 0.25 - mz) + 0.5 * gravity * flightT * flightT) / flightT;
    const col = kind === "bottle" ? "#89b498" : kind === "knife" ? "#d8dee4" : kind === "grenade" ? "#d95b38" : "#b56a45";

    this.projectiles.push(new Projectile(mx, my, mz, aimAngle, speed, Math.round((m.throw_damage || 20) * deadeye * sapper), "player", {
      vz, gravity, color: col, life: flightT + 0.28,
      isDistraction: kind === "bottle" || kind === "brick",
      throwKind: kind,
      stun: Number(m.throw_stun || 0.5),
      noise: Number(m.throw_noise || 260),
      blastRadius: Number(m.blast_radius || 0) * sapper
    }));
    if (this.audio) this.audio.playThrow(kind);
    this.tutorial.notifyAction("stealth");
    this.renderQuickbar();
    this.updateHUD();
    return true;
  }

  /**
   * Place Tripwire / Noise Can / Bear Trap on [G]
   */
  placeActiveTrap(specificSlotIdx = -1) {
    const p = this.player;
    if (!p.alive) return false;
    const sl = specificSlotIdx >= 0 ? p.inventory.slots[specificSlotIdx] : this.getActiveTrapSlot();
    if (!sl || sl.isEmpty() || sl.item.data.category !== "Trap") {
      this.spawnFloatingText(p.x, p.y, p.z + 1.9, "НЕТ ЛОВУШЕК", "#8a8f94");
      return false;
    }
    const maxTraps = this.skillTree.has("craftsman") ? 6 : 4;
    if (this.traps.length >= maxTraps) this.traps.shift();
    const item = sl.item.data;
    const m = item.modifiers || {};
    const sapper = this.skillTree.has("sapper") ? 1.5 : 1.0;
    const tx = p.x + Math.cos(p.angle) * 20;
    const ty = p.y + Math.sin(p.angle) * 20;
    this.traps.push({
      x: tx, y: ty, z: p.z || 0,
      kind: m.trap_kind || "noise_can",
      name: item.name,
      damage: Math.round((m.trap_damage || 20) * sapper),
      stun: Number(m.trap_stun || 1.4),
      noise: Number(m.trap_noise || 300),
      radius: Math.round((m.trap_radius || 36) * (sapper > 1 ? 1.25 : 1)),
      armed: true
    });
    p.inventory.removeItemAt(sl.index, 1);
    p.interactAnimTimer = 0.35;
    if (this.audio) this.audio.playTrap("arm");
    this.spawnFloatingText(tx, ty, (p.z || 0) + 1.4, `УСТАНОВЛЕНО: ${item.name}`, "#b8a352", 1.0);
    this.renderQuickbar();
    this.updateHUD();
    return true;
  }

  repairEquippedWeapon(freeFromKit = false, kitSlotIdx = -1) {
    const eq = this.player.equipment;
    const inst = eq.equipped.Weapon || (eq.equipped.Tool && eq.equipped.Tool.data.modifiers.melee_damage ? eq.equipped.Tool : null);
    if (!inst) {
      this.notify("Нет экипированного оружия для ремонта.", "warning");
      return false;
    }
    if ((inst.durability ?? 100) >= 100) {
      this.notify(`${inst.data.name} уже в идеальном состоянии (100%).`, "info");
      return false;
    }
    let usedKit = freeFromKit;
    if (!usedKit) {
      if (kitSlotIdx >= 0) {
        this.player.inventory.removeItemAt(kitSlotIdx, 1);
        usedKit = true;
      } else if (this.player.inventory.removeItemById("tool_repair_kit", 1)) {
        usedKit = true;
      } else if (this.player.money >= 40) {
        this.addMoney(-40);
      } else {
        this.notify("Нужен Ремкомплект (крафт/лут) или 40$ для полевого ремонта.", "warning");
        return false;
      }
    }
    const gain = this.skillTree.has("craftsman") ? 100 : (usedKit ? 60 : 45);
    inst.durability = clamp((inst.durability ?? 0) + gain, 0, 100);
    this.player.skills.addXp("Repair", 18, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());
    if (this.audio) this.audio.playInteract("repair");
    this.notify(`Оружие починено: ${inst.data.name} (${Math.round(inst.durability)}%).`, "success");
    this.updateHUD();
    this.renderQuickbar();
    if (this.activeModal === "inventory") this.renderModal();
    return true;
  }

  playerAttack(targetWorld) {
    const p = this.player;
    if (!p.alive || p.attackCd > 0) return;
    const aimAngle = Math.atan2(targetWorld.y - p.y, targetWorld.x - p.x);
    const weapon = p.equipment.getActiveMeleeWeapon(p.inventory);
    const targetDist = dist(p.x, p.y, targetWorld.x, targetWorld.y);

    // If clicking within melee reach or enemy is right in front, perform melee strike
    const enemyInReach = this.enemies.some(e => e.alive && e.brain.faction.id !== "RAVEN_DRONE" && dist(p.x, p.y, e.x, e.y) <= weapon.range + 12 && Math.abs(e.z - p.z) < 0.85);
    if (targetDist <= weapon.range + 22 || enemyInReach) {
      this.playerMeleeAttack(aimAngle);
      return;
    }

    // If player has a throwable item, throw it accurately toward target; otherwise throw improvised bolt
    if (this.getActiveThrowableSlot()) {
      this.playerThrowActive(targetWorld);
      return;
    }

    p.angle = aimAngle;
    p.attackTimer = 0.25;
    p.attackCd = 0.58;
    p.stats.energy = clamp(p.stats.energy - 4, 0, 100);
    const speed = 470;
    const muzzleX = p.x + Math.cos(aimAngle) * 16;
    const muzzleY = p.y + Math.sin(aimAngle) * 16;
    const muzzleZ = p.z + 0.55;
    const flightT = clamp(targetDist / speed, 0.14, 0.75);
    const gravity = 3.8;
    const vz = ((targetWorld.z + 0.35 - muzzleZ) + 0.5 * gravity * flightT * flightT) / flightT;
    this.projectiles.push(new Projectile(muzzleX, muzzleY, muzzleZ, aimAngle, speed, 24, "player", {
      vz, gravity, color: "#d4be68", life: 0.95, isDistraction: true, throwKind: "brick", noise: 240, stun: 0.35
    }));
    if (this.audio) this.audio.playThrow("brick");
    this.spawnEffect("muzzle", muzzleX, muzzleY, muzzleZ, { angle: aimAngle, color: "#d4be68", life: 0.14 });
  }

  resize() {
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
    this.isoCamera.setViewport(this.canvas.width, this.canvas.height);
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
    if (this.audio) this.audio.unlock();
    if (this.hasStartedRun || this.isGameOver) {
      this.day = 1;
      this.timeMinutes = 18 * 60;
      this.isGameOver = false;
      this.activeEvent = null;
      this.pendingEventChoice = null;
      this.hideEventChoiceBar();
      this.blackout = false;
      this.camerasDisabled = 0;
      this.terminalsHacked = 0;
      this.resistancePoints = 0;
      this.wanted = new WantedManager();
      this.missions = new MissionManager();
      this.skillTree = new SkillTreeManager();
      this.factions = new FactionReputationManager();
      this.runStats.reset();
      this.initPlayer();
      this.generateCity();
    }
    this.hasStartedRun = true;
    this.inMainMenu = false;
    this.isPaused = false;
    this.activeModal = null;
    this.modalContext = null;
    const backdrop = document.getElementById("modal-backdrop");
    if (backdrop) backdrop.classList.remove("open");
    const menuEl = document.getElementById("main-menu");
    if (menuEl) menuEl.classList.add("hidden");
    const hudEl = document.getElementById("hud");
    if (hudEl) hudEl.style.display = "block";
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    this.resize();
    this.syncTouchVisibility();
    this.isoCamera.snapTo(this.player.x, this.player.y, this.player.z);
    this.updateHUD();
    this.renderQuickbar();
    this.tutorial.start(false);
    this.notify("Вас объявили в розыск. Space — комбо, Shift+Space — блок, Q — бросок, E — добивание.", "warning");
  }

  loadSlot(slot) {
    if (this.audio) this.audio.unlock();
    if (!this.saveManager.load(slot, this)) return false;
    this.hasStartedRun = true;
    this.inMainMenu = false;
    this.isPaused = false;
    this.isGameOver = false;
    this.activeModal = null;
    this.modalContext = null;
    const backdrop = document.getElementById("modal-backdrop");
    if (backdrop) backdrop.classList.remove("open");
    const menuEl = document.getElementById("main-menu");
    if (menuEl) menuEl.classList.add("hidden");
    const hudEl = document.getElementById("hud");
    if (hudEl) hudEl.style.display = "block";
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    this.resize();
    this.syncTouchVisibility();
    this.isoCamera.snapTo(this.player.x, this.player.y, this.player.z);
    this.updateHUD();
    this.renderQuickbar();
    return true;
  }

  continueGame() {
    const latest = ["autosave", "slot_1", "slot_2", "slot_3"].find(s => this.saveManager.getInfo(s));
    if (!latest) return;
    this.loadSlot(latest);
  }

  returnToMainMenu() {
    this.closeModal();
    this.hideEventChoiceBar();
    this.inMainMenu = true;
    this.isPaused = true;
    this.updateMenuContinueBtn();
    this.resize();
    this.syncTouchVisibility();
    const menuEl = document.getElementById("main-menu");
    if (menuEl) menuEl.classList.remove("hidden");
    const hudEl = document.getElementById("hud");
    if (hudEl) hudEl.style.display = "none";
  }

  showEventChoiceBar(ev) {
    this.pendingEventChoice = ev;
    const bar = document.getElementById("event-choice-bar");
    if (!bar || !ev || !ev.choices) return;
    bar.style.display = "block";
    bar.innerHTML = `
      <div class="ev-title">⚡ СОБЫТИЕ: ${ev.title}</div>
      <div class="ev-desc">${ev.desc}</div>
      <div class="ev-btns">
        ${ev.choices.map((ch, idx) => `<button class="btn ${idx === 0 ? "btn-accent" : ""}" onclick="window.game.resolveEventChoice(${idx})">${ch.label}</button>`).join("")}
        <button class="btn" onclick="window.game.hideEventChoiceBar()">Игнорировать</button>
      </div>`;
  }

  hideEventChoiceBar() {
    this.pendingEventChoice = null;
    const bar = document.getElementById("event-choice-bar");
    if (bar) bar.style.display = "none";
  }

  resolveEventChoice(idx) {
    const ev = this.pendingEventChoice;
    if (!ev || !ev.choices || !ev.choices[idx]) { this.hideEventChoiceBar(); return; }
    const ch = ev.choices[idx];
    if (ch.rep) {
      for (const [fid, delta] of Object.entries(ch.rep)) this.factions.add(fid, delta, (m, s) => this.notify(m, s));
    }
    if (ch.money) this.addMoney(ch.money);
    if (ch.heat) this.wanted.addHeat(ch.heat, this, true);
    if (ch.stress) this.player.stats.stress = clamp(this.player.stats.stress + ch.stress, 0, 100);
    if (ch.item) this.player.inventory.addItemById(this.db, ch.item, ch.qty || 1);
    if (this.audio) this.audio.playInteract("success");
    this.notify(ch.result, "success");
    this.hideEventChoiceBar();
    this.renderQuickbar();
    this.updateHUD();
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

  // --- MULTI-LEVEL ELEVATION, SURFACE NOISE & ENTERABLE BUILDINGS ---
  getStairAt(x, y, pad = 0) {
    for (let i = 0; i < this.stairs.length; i++) {
      const s = this.stairs[i];
      if (x >= s.x - pad && x <= s.x + s.w + pad && y >= s.y - pad && y <= s.y + s.h + pad) return s;
    }
    return null;
  }

  sampleStairZ(st, x, y) {
    let t = 0;
    if (st.dir === "N") t = clamp((st.y + st.h - y) / st.h, 0, 1);
    else if (st.dir === "S") t = clamp((y - st.y) / st.h, 0, 1);
    else if (st.dir === "W") t = clamp((st.x + st.w - x) / st.w, 0, 1);
    else t = clamp((x - st.x) / st.w, 0, 1);
    return st.zFrom + (st.zTo - st.zFrom) * t;
  }

  getElevatedZoneAt(x, y) {
    for (let i = 0; i < this.allElevatedZones.length; i++) {
      const el = this.allElevatedZones[i];
      if (x >= el.x && x <= el.x + el.w && y >= el.y && y <= el.y + el.h) return el;
    }
    return null;
  }

  getSurfaceElevation(x, y) {
    const st = this.getStairAt(x, y);
    if (st) return this.sampleStairZ(st, x, y);
    const el = this.getElevatedZoneAt(x, y);
    return el ? el.z : 0;
  }

  getEnterableBuildingAt(x, y) {
    for (let i = 0; i < this.buildings.length; i++) {
      const b = this.buildings[i];
      if (b.enterable && x >= b.x + 4 && x <= b.x + b.w - 4 && y >= b.y + 4 && y <= b.y + b.h - 2) return b;
    }
    return null;
  }

  getSurfaceAt(x, y, indoors = false) {
    if (indoors) return { kind: "carpet", noiseMult: 0.55 };
    for (let i = 0; i < this.surfacePatches.length; i++) {
      const s = this.surfacePatches[i];
      if (x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h) {
        if (s.kind === "glass") return { kind: "glass", noiseMult: 1.80 };
        if (s.kind === "puddle") return { kind: "puddle", noiseMult: 1.55 };
        if (s.kind === "metal") return { kind: "metal", noiseMult: 1.45 };
      }
    }
    return { kind: "asphalt", noiseMult: 1.0 };
  }

  hasLineOfSight(x1, y1, x2, y2, z1 = 0, z2 = 0) {
    for (let i = 0; i < this.buildings.length; i++) {
      const b = this.buildings[i];
      if (b.enterable) {
        // Both inside the same enterable building can see each other
        const in1 = x1 >= b.x && x1 <= b.x + b.w && y1 >= b.y && y1 <= b.y + b.h;
        const in2 = x2 >= b.x && x2 <= b.x + b.w && y2 >= b.y && y2 <= b.y + b.h;
        if (in1 && in2) continue;
      }
      if (segmentIntersectsRect(x1, y1, x2, y2, b)) return false;
    }
    if (z1 < 0.65 && z2 < 0.65) {
      for (let i = 0; i < this.elevations.length; i++) {
        if (segmentIntersectsRect(x1, y1, x2, y2, this.elevations[i])) return false;
      }
    }
    return true;
  }

  resolveWorldCollision(x, y, r, currentZ = 0) {
    let cx = clamp(x, r + 4, this.worldW - r - 4);
    let cy = clamp(y, r + 4, this.worldH - r - 4);

    // 1. Buildings (Enterable buildings have solid perimeter walls with an open doorway on the south face!)
    for (let i = 0; i < this.buildings.length; i++) {
      const b = this.buildings[i];
      if (b.enterable && b.door) {
        const wall = 8;
        const walls = [
          { x: b.x, y: b.y, w: b.w, h: wall }, // North wall
          { x: b.x, y: b.y, w: wall, h: b.h }, // West wall
          { x: b.x + b.w - wall, y: b.y, w: wall, h: b.h }, // East wall
          { x: b.x, y: b.y + b.h - wall, w: Math.max(0, b.door.x - b.x), h: wall }, // South-left wall
          { x: b.door.x + b.door.w, y: b.y + b.h - wall, w: Math.max(0, (b.x + b.w) - (b.door.x + b.door.w)), h: wall } // South-right wall
        ];
        for (let wi = 0; wi < walls.length; wi++) {
          const res = circleRectResolve(cx, cy, r, walls[wi]);
          cx = res.x; cy = res.y;
        }
      } else {
        const res = circleRectResolve(cx, cy, r, b);
        cx = res.x; cy = res.y;
      }
    }

    // 2. Solid ground-level patrol vans
    if (currentZ < 0.85) {
      for (let i = 0; i < this.patrolVans.length; i++) {
        const res = circleRectResolve(cx, cy, r, this.patrolVans[i]);
        cx = res.x; cy = res.y;
      }
    }

    // 3. Multi-level ledges & staircases (physics strictly in world coordinates)
    const onStair = this.getStairAt(cx, cy, 4);
    if (currentZ < 0.55) {
      if (!onStair) {
        for (let i = 0; i < this.allElevatedZones.length; i++) {
          const res = circleRectResolve(cx, cy, r, this.allElevatedZones[i]);
          cx = res.x; cy = res.y;
        }
      }
    } else {
      if (!onStair) {
        let onZone = this.getElevatedZoneAt(cx, cy);
        if (!onZone) {
          let bestZone = null, bestD = 72;
          for (let i = 0; i < this.allElevatedZones.length; i++) {
            const el = this.allElevatedZones[i];
            const px = clamp(cx, el.x + r, el.x + el.w - r);
            const py = clamp(cy, el.y + r, el.y + el.h - r);
            const d = dist(cx, cy, px, py);
            if (d < bestD) { bestD = d; bestZone = el; }
          }
          if (bestZone) {
            cx = clamp(cx, bestZone.x + r * 0.6, bestZone.x + bestZone.w - r * 0.6);
            cy = clamp(cy, bestZone.y + r * 0.6, bestZone.y + bestZone.h - r * 0.6);
          }
        }
      }
    }

    // Compute final smooth elevation z
    const finalStair = this.getStairAt(cx, cy);
    let newZ = 0;
    if (finalStair) {
      newZ = this.sampleStairZ(finalStair, cx, cy);
    } else {
      const zone = this.getElevatedZoneAt(cx, cy);
      if (zone && currentZ >= 0.35) newZ = zone.z;
    }
    return { x: cx, y: cy, z: newZ };
  }

  getPlayerVisibility() {
    const p = this.player;
    let vis = 1.0;
    if (p.inShadow) vis *= this.skillTree.has("ghost_walker") ? 0.22 : 0.35;
    if (p.indoors) vis *= 0.65;
    if (p.isCrouching) vis *= 0.65;
    else if (p.isSprinting) vis *= 1.45;
    if (p.inventory.isOverencumbered()) vis *= 1.25;
    vis *= p.equipment.getDetectionMultiplier();
    if (p.stats.stress > 60) vis *= 1 + ((p.stats.stress - 60) / 40) * 0.45;
    vis *= clamp(1 - (p.skills.getLevel("Stealth") - 1) * 0.06, 0.5, 1.0);
    vis *= clamp(this.getDaylight() + 0.35, 0.5, 1.15);
    if (this.blackout) vis *= 0.65;
    return clamp(vis, 0.12, 2.2);
  }

  emitNoise(x, y, radius) {
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const d = dist(x, y, e.x, e.y);
      const eff = radius * e.brain.faction.hear;
      if (d <= eff) e.brain.registerNoise(x, y, clamp((1 - d / eff) * 70, 15, 70));
    }
  }

  onPlayerSpotted(x, y, spotterName, heatGain) {
    this.wanted.lastKnownPos = { x, y };
    this.wanted.timeSinceSpotted = 0;
    this.wanted.addHeat(heatGain, this, true);
    this.runStats.updatePeakWanted(this.wanted.wantedLevel);
    this.notify(`Обнаружен (${spotterName})! Координаты переданы.`, "warning");
  }

  addMoney(delta) {
    this.player.money += delta;
    this.missions.checkProgress(this);
    if (this.player.money <= -500) {
      this.triggerLose("ПОЛНОЕ БАНКРОТСТВО", "Все счета заблокированы, долги перед подпольем невыплачиваемы. У вас не осталось средств к существованию.");
    }
  }

  damagePlayer(amount, source, opts = {}) {
    const p = this.player;
    // Timed PARRY-COUNTER on Shift+Space / F!
    if (p.parryWindow > 0 && opts.isMelee && opts.attacker && opts.attacker.alive) {
      p.parryWindow = 0;
      p.blockTimer = 0;
      this.runStats.add("parries", 1);
      if (this.audio) this.audio.playParry();
      this.isoCamera.triggerShake(6.5, 0.22);
      this.particles.burst("spark", p.x, p.y, p.z + 0.65, 16, "#f0d878", 160);
      this.spawnFloatingText(p.x, p.y, p.z + 2.1, "КОНТРУДАР!", "#e8d37e", 1.1);
      const w = p.equipment.getActiveMeleeWeapon(p.inventory);
      const counterDmg = Math.round((w.damage + 16) * (this.skillTree.has("iron_parry") ? 1.55 : 1.15));
      opts.attacker.takeDamage(counterDmg, this, false, {
        knockback: 26, stun: 1.55, style: w.style, isCrit: true, breaksShield: true
      });
      p.skills.addXp("Athletics", 20, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());
      this.notify(`Парирование (${source})! Враг оглушён — нажмите [E] для добивания!`, "success");
      return;
    }

    // Standard active BLOCK reduces damage by 70%
    let blockMult = 1.0;
    if (p.blockTimer > 0) {
      blockMult = 0.30;
      if (this.audio) this.audio.playMeleeHit("pipe", false, true);
      this.particles.burst("spark", p.x, p.y, p.z + 0.58, 8, "#8fb3d4", 110);
      this.spawnFloatingText(p.x, p.y, p.z + 1.95, "ЗАБЛОКИРОВАНО", "#8fb3d4", 0.75);
    }

    const armor = p.equipment.getStatSum("armor");
    const dmg = Math.max(2, amount * blockMult * (1 - clamp(armor / 100, 0, 0.65)));
    p.stats.health = clamp(p.stats.health - dmg, 0, 100);
    p.stats.stress = clamp(p.stats.stress + dmg * 0.42, 0, 100);
    this.isoCamera.triggerShake(blockMult < 1 ? 2.5 : 6.0, 0.18);
    if (blockMult >= 1) {
      this.particles.burst("blood", p.x, p.y, p.z + 0.45, 7, "#a62b1c", 85);
      if (this.audio) this.audio.playMeleeHit("fists", false, false);
      this.spawnEvidence("blood", "Следы крови");
      this.notify(`Ранение (${source}): -${Math.round(dmg)} HP!`, "danger");
    }
    if (p.stats.health <= 0) {
      p.alive = false;
      p.animState = "death";
      p.deathProgress = 1;
      this.triggerLose("ГИБЕЛЬ", "Вы не пережили охоту. В сводке напишут: «Ликвидирован при оказании сопротивления».");
    }
  }

  spawnEvidence(type, label) {
    if (this.evidences.length >= 18) return;
    const ex = this.player.x + randRange(-10, 10);
    const ey = this.player.y + randRange(-10, 10);
    this.evidences.push({
      x: ex, y: ey, z: this.player.z || 0,
      type, label, discovered: false,
      getPrompt() { return `[E] Уничтожить улику: ${this.label}`; }
    });
  }

  spawnWantedHunter(level) {
    if (this.enemies.filter(e => e.alive).length >= 36) return;
    const pool = level <= 2 ? ["RAVEN_DRONE", "RUNNER_HOUND"]
      : level === 3 ? ["RAT_INFORMANT", "RIOT_SHIELD", "RUNNER_HOUND"]
      : level === 4 ? ["BOAR_ENFORCER", "RIOT_SHIELD", "SQUAD_COMMANDER"]
      : ["WOLF_MERCENARY", "SQUAD_COMMANDER", "RIOT_SHIELD"];
    const fac = pool[randInt(0, pool.length - 1)];
    const ang = Math.random() * Math.PI * 2;
    const rawX = clamp(this.player.x + Math.cos(ang) * 560, 80, this.worldW - 80);
    const rawY = clamp(this.player.y + Math.sin(ang) * 560, 80, this.worldH - 80);
    const safe = fac === "RAVEN_DRONE" ? { x: rawX, y: rawY, z: 2.0 } : this.resolveWorldCollision(rawX, rawY, 14, 0);
    const e = new AIController(safe.x, safe.y, fac, [{ x: safe.x, y: safe.y }, { x: this.player.x, y: this.player.y }]);
    e.z = safe.z;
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
    if (item.category === "Throwable") {
      if (this.activeModal === "inventory") this.closeModal();
      this.playerThrowActive();
      return;
    }
    if (item.category === "Trap") {
      if (this.activeModal === "inventory") this.closeModal();
      this.placeActiveTrap(idx);
      return;
    }
    if (item.isEquippable()) {
      const rem = this.player.inventory.removeItemAt(idx, 1);
      this.player.equipment.equipItem(rem, this.player.inventory);
      if (this.audio) this.audio.playInteract("ui");
      this.notify(`Экипировано: ${item.name}`, "info");
    } else if (item.isConsumable()) {
      if (item.effects.repair_weapon) {
        this.repairEquippedWeapon(false, idx);
        return;
      } else if (item.effects.money) {
        this.addMoney(item.effects.money);
        if (this.audio) this.audio.playInteract("success");
        this.notify(`Получено +${item.effects.money}$ наличными.`, "success");
      } else if (item.effects.jam_cameras) {
        let count = 0;
        for (const c of this.cameras) {
          if (dist(this.player.x, this.player.y, c.x, c.y) <= 460) { c.jamTimer = item.effects.jam_cameras; count++; }
        }
        if (this.audio) this.audio.playInteract("hack");
        this.notify(`Подавитель активирован! Заглушено камер: ${count}.`, "success");
      } else {
        const st = this.player.stats;
        if (item.effects.health) st.health = clamp(st.health + item.effects.health, 0, 100);
        if (item.effects.energy) st.energy = clamp(st.energy + item.effects.energy, 0, 100);
        if (item.effects.hunger) st.hunger = clamp(st.hunger + item.effects.hunger, 0, 100);
        if (item.effects.thirst) st.thirst = clamp(st.thirst + item.effects.thirst, 0, 100);
        if (item.effects.stress) st.stress = clamp(st.stress + item.effects.stress, 0, 100);
        if (item.category === "Medicine") this.player.skills.addXp("Medicine", 15, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());
        if (this.audio) this.audio.playInteract("ui");
        this.notify(`Использовано: ${item.name}`, "info");
      }
      this.player.inventory.removeItemAt(idx, 1);
    } else {
      this.notify(`${item.name} нельзя использовать напрямую.`, "info");
    }
    this.missions.checkProgress(this);
    this.renderQuickbar();
    this.updateHUD();
    if (this.activeModal === "inventory") this.renderModal();
  }

  findNearestInteractable() {
    const p = this.player;

    // Priority 1: Stunned OR Unaware Crouched Enemy -> Silent Finisher [E]!
    if (!p.draggingBody) {
      let bestFin = null, bestFinD = 62;
      for (const e of this.enemies) {
        if (!e.alive || e.brain.faction.id === "RAVEN_DRONE") continue;
        if (Math.abs((e.z || 0) - (p.z || 0)) > 0.72) continue;
        const d = dist(p.x, p.y, e.x, e.y);
        const canFin = e.stunTimer > 0 || (!e.seesPlayer && (p.isCrouching || p.inShadow));
        if (canFin && d < bestFinD) { bestFinD = d; bestFin = e; }
      }
      if (bestFin) return { obj: bestFin, type: "finisher" };
    }

    // Priority 2: Dragging a corpse near any container -> Hide Body!
    if (p.draggingBody) {
      for (const c of this.containers) {
        if (Math.abs((c.z || 0) - (p.z || 0)) <= 0.72 && dist(p.x, p.y, c.x, c.y) < 72) {
          return { obj: c, type: "hide_body" };
        }
      }
      return { obj: p.draggingBody, type: "drop_body" };
    }

    let best = null, bestD = 64, bestType = "";
    const test = (arr, type) => {
      for (const obj of arr) {
        if (Math.abs((obj.z || 0) - (p.z || 0)) > 0.72) continue;
        const d = dist(p.x, p.y, obj.x, obj.y);
        if (d < bestD) { bestD = d; best = obj; bestType = type; }
      }
    };
    test(this.containers, "container");
    test(this.safehouses, "safehouse");
    test(this.vendors, "vendor");
    test(this.cameras, "camera");
    test(this.terminals, "terminal");

    // Unhidden corpses can be dragged & hidden in containers (checked before blood evidence at same spot!)
    for (const e of this.enemies) {
      if (!e.alive && !e.corpseHidden && Math.abs((e.z || 0) - (p.z || 0)) <= 0.72) {
        const d = dist(p.x, p.y, e.x, e.y);
        if (d < bestD) { bestD = d; best = e; bestType = "body"; }
      }
    }
    test(this.evidences, "evidence");
    return best ? { obj: best, type: bestType } : null;
  }

  interactNearest() {
    this.player.nearestInteractable = this.findNearestInteractable();
    const hit = this.player.nearestInteractable;
    if (!hit) return;
    const { obj, type } = hit;
    const p = this.player;
    const stressFail = p.stats.stress > 50 ? ((p.stats.stress - 50) / 50) * 0.35 : 0;

    if (type === "finisher") {
      this.executeFinisher(obj);
      return;
    }
    if (type === "hide_body") {
      const body = p.draggingBody;
      if (body) {
        body.corpseHidden = true;
        body.corpseTimer = 999;
        p.draggingBody = null;
        this.runStats.add("bodiesHidden", 1);
        p.skills.addXp("Stealth", 35, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());
        this.wanted.addHeat(-10, this, false);
        if (this.audio) this.audio.playInteract("door");
        this.spawnFloatingText(obj.x, obj.y, (obj.z || 0) + 1.5, "ТЕЛО СПРЯТАНО +35 XP", "#669c70", 1.1);
        this.notify("Тело спрятано в контейнер! Патрули его не обнаружат.", "success");
      }
      return;
    }
    if (type === "drop_body") {
      p.draggingBody = null;
      this.notify("Вы опустили тело.", "info");
      return;
    }
    if (type === "body") {
      p.draggingBody = obj;
      if (this.audio) this.audio.playInteract("ui");
      this.notify("Вы тащите тело. Отнесите к ближайшему ящику/контейнеру и нажмите [E], чтобы спрятать.", "info");
      return;
    }

    p.interactAnimTimer = 0.42;

    if (type === "container") {
      if (obj.isLocked) {
        const hasLP = p.inventory.hasItem("tool_lockpick", 1) || p.equipment.hasEquippedItem("tool_lockpick");
        const hasCB = p.inventory.hasItem("tool_crowbar", 1) || p.equipment.hasEquippedItem("tool_crowbar");
        let chance = 0.45 + p.skills.getLevel("Lockpicking") * 0.12 - obj.lockDifficulty * 0.12 - stressFail;
        if (hasLP) chance += 0.30;
        else if (hasCB) { chance += 0.40; this.emitNoise(obj.x, obj.y, 320); this.notify("Взлом ломиком создал шум!", "warning"); }
        if (Math.random() <= clamp(chance, 0.15, 0.98)) {
          obj.isLocked = false;
          if (this.audio) this.audio.playInteract("lockpick");
          p.skills.addXp("Lockpicking", 25 * obj.lockDifficulty, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());
          this.notify(`Замок взломан: ${obj.name}`, "success");
        } else {
          if (this.audio) this.audio.playInteract("fail");
          p.stats.stress = clamp(p.stats.stress + 6, 0, 100);
          this.emitNoise(obj.x, obj.y, 140);
          this.notify("Неудачный взлом! Попробуйте снова.", "warning");
          return;
        }
      } else if (this.audio) this.audio.playInteract("door");
      this.openModal("inventory", obj);
    } else if (type === "vendor") {
      if (this.audio) this.audio.playInteract("ui");
      this.openModal("blackmarket", obj);
    } else if (type === "safehouse") {
      if (this.audio) this.audio.playInteract("door");
      this.openModal("safehouse", obj);
    } else if (type === "evidence") {
      this.evidences = this.evidences.filter(e => e !== obj);
      if (this.audio) this.audio.playInteract("ui");
      p.skills.addXp("Stealth", 18, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());
      this.wanted.addHeat(-8, this, false);
      this.missions.checkProgress(this, "clean_evidence");
      this.notify(`Улика уничтожена: ${obj.label}`, "info");
    } else if (type === "camera") {
      if (obj.disabled) return;
      const chance = clamp(0.55 + p.skills.getLevel("Hacking") * 0.10 + p.equipment.getStatSum("hacking_bonus") + this.factions.getHackBonus() - stressFail, 0.2, 0.98);
      if (Math.random() <= chance) {
        obj.disabled = true;
        this.camerasDisabled++;
        if (this.audio) this.audio.playInteract("hack");
        p.skills.addXp("Hacking", 30, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());
        this.factions.add("underground", 5);
        this.missions.checkProgress(this, "disable_camera");
        this.notify("Камера наблюдения выведена из строя!", "success");
        if (this.camerasDisabled >= 5 && this.terminalsHacked >= 1) {
          this.triggerWin("СИСТЕМА СЛЕЖКИ УНИЧТОЖЕНА", "Вы вывели из строя узлы наблюдения и центральный сервер. Город ослеп, дело против вас стёрто.");
        }
      } else {
        if (this.audio) this.audio.playInteract("fail");
        p.stats.stress = clamp(p.stats.stress + 8, 0, 100);
        this.onPlayerSpotted(obj.x, obj.y, "Сбой взлома камеры", 18);
      }
    } else if (type === "terminal") {
      if (obj.mode === "port_escape") {
        const hasDocs = p.inventory.hasItem("doc_fake_docs", 1) || p.equipment.hasEquippedItem("doc_fake_docs");
        const reqMoney = this.factions.get("smugglers") >= 40 ? 500 : 1000;
        if (hasDocs && p.money >= reqMoney) {
          this.addMoney(-reqMoney);
          this.triggerWin("ПОБЕГ ИЗ СТРАНЫ", "С поддельными документами и помощью контрабандистов вы покидаете страну на грузовом судне под покровом тумана.");
        } else this.notify(`Для побега нужны Поддельные документы и ${reqMoney}$ (союз с Контрабандистами снижает цену вдвое).`, "warning");
      } else if (obj.mode === "fake_death_clinic") {
        if (p.inventory.hasItem("tool_fake_death_kit", 1)) {
          p.inventory.removeItemById("tool_fake_death_kit", 1);
          this.triggerWin("ИНСЦЕНИРОВКА СМЕРТИ", "В городские архивы внесено свидетельство о вашей гибели. Преследование официально закрыто.");
        } else this.notify("Нужен Комплект инсценировки смерти (крафт или чёрный рынок).", "warning");
      } else if (obj.mode === "surrender_deal") {
        const hasEv = p.inventory.countCategory("Evidence") >= 1;
        const canDeal = this.factions.get("precinct") >= 25 || hasEv;
        if (canDeal) {
          this.triggerWin("СДЕЛКА СО СЛЕДСТВИЕМ", "Вы сдали компромат на организаторов программы продажному отделу. Обвинения сняты в обмен на молчание — новая жизнь под надзором.");
        } else {
          this.triggerLose("ДОБРОВОЛЬНАЯ СДАЧА", "Вы сдались без компромата и связей в отделе. Суд вынес суровый приговор, дело №404-Р закрыто.");
        }
      } else {
        if (obj.hacked) {
          if (p.inventory.countCategory("Evidence") >= 3) {
            this.triggerWin("НЕВИНОВНОСТЬ ДОКАЗАНА", "Собранный компромат загружен через городской терминал в открытый доступ. Программа розыска свёрнута.");
          }
          return;
        }
        const chance = clamp(0.50 + p.skills.getLevel("Hacking") * 0.12 + p.equipment.getStatSum("hacking_bonus") + this.factions.getHackBonus() - stressFail, 0.2, 0.98);
        if (Math.random() <= chance) {
          obj.hacked = true;
          this.terminalsHacked++;
          this.resistancePoints++;
          if (this.audio) this.audio.playInteract("hack");
          p.skills.addXp("Hacking", 45, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());
          this.factions.add("underground", 15, (m, s) => this.notify(m, s));
          this.missions.checkProgress(this, "hack_terminal");
          this.notify(`Терминал взломан: ${obj.name}!`, "success");
          if (p.inventory.countCategory("Evidence") >= 3) {
            this.triggerWin("НЕВИНОВНОСТЬ ДОКАЗАНА", "Компромат опубликован через городской терминал. Программа розыска отменена.");
          } else if ((this.resistancePoints >= 3 && p.skills.getLevel("Persuasion") >= 2) || (this.resistancePoints >= 2 && this.factions.get("underground") >= 50)) {
            this.triggerWin("ЛИДЕР ПОДПОЛЬНОГО СОПРОТИВЛЕНИЯ", "Взломанные узлы связи и сеть подполья объединились под вашим руководством. Охотники сами стали добычей.");
          } else if (this.camerasDisabled >= 5) {
            this.triggerWin("СИСТЕМА СЛЕЖКИ УНИЧТОЖЕНА", "Городская сеть наблюдения выведена из строя.");
          }
        } else {
          if (this.audio) this.audio.playInteract("fail");
          p.stats.stress = clamp(p.stats.stress + 10, 0, 100);
          this.onPlayerSpotted(obj.x, obj.y, "Защита терминала", 25);
        }
      }
    }
  }

  triggerWin(title, desc) {
    if (this.isGameOver) return;
    this.isGameOver = true;
    this.hideEventChoiceBar();
    if (this.audio) this.audio.playInteract("levelup");
    const rec = this.runStats.saveRunRecord({ won: true, title, day: this.day, money: this.player.money });
    this.openModal("end", { won: true, title, desc, rec });
  }

  triggerLose(title, desc) {
    if (this.isGameOver) return;
    this.isGameOver = true;
    this.hideEventChoiceBar();
    if (this.audio) this.audio.playInteract("fail");
    const rec = this.runStats.saveRunRecord({ won: false, title, day: this.day, money: this.player.money });
    this.openModal("end", { won: false, title, desc, rec });
  }

  notify(text, severity = "info") {
    const el = document.getElementById("notif-banner");
    if (!text) { el.textContent = ""; el.classList.remove("visible"); return; }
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
    const rawDt = Math.max(0.001, (ts - this.lastTs) / 1000);
    const dt = Math.min(0.05, rawDt);
    this.lastTs = ts;
    this.fpsSmoothed = this.fpsSmoothed * 0.92 + Math.min(120, 1 / rawDt) * 0.08;

    this.gamepad.poll(this);

    if (this.inMainMenu) {
      this.renderMenuFx(dt, ts * 0.001);
      if (this.audio) this.audio.updateAmbient(dt, { weather: "Дождь", inMenu: true });
    } else {
      if (!this.isPaused && !this.isGameOver && !this.activeModal) {
        this.update(dt);
      }
      if (this.audio) {
        const inCombat = this.enemies.some(e => e.alive && (e.brain.state === EnemyBrain.STATES.CHASE || e.brain.state === EnemyBrain.STATES.COMBAT));
        this.audio.updateAmbient(dt, {
          weather: this.weather,
          wantedLevel: this.wanted.wantedLevel,
          inCombat,
          indoors: Boolean(this.player.indoors),
          inMenu: false
        });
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
    this.runStats.add("elapsedSec", dt);

    // Time
    this.timeMinutes += dt * 2.0;
    while (this.timeMinutes >= 1440) {
      this.timeMinutes -= 1440;
      this.day++;
      this.notify(`Наступил День ${this.day}. Система поиска обновляет ориентировки.`, "info");
    }

    // Weather & Rain Puddle Ripples
    this.weatherTimer -= dt;
    if (this.weatherTimer <= 0) {
      this.weatherTimer = randRange(70, 130);
      const r = Math.random();
      this.weather = r < 0.45 ? "Дождь" : r < 0.72 ? "Туман" : r < 0.9 ? "Пасмурно" : "Редкое солнце";
    }
    if (this.weather === "Дождь") {
      for (const drop of this.rainDrops) {
        drop.x -= 95 * dt; drop.y += 520 * dt;
        if (drop.y > this.canvas.height + 20) { drop.y = -20; drop.x = Math.random() * (this.canvas.width + 200); }
      }
      if (this.settings.data.rainReflections) {
        this.puddleRippleTimer -= dt;
        if (this.puddleRippleTimer <= 0) {
          this.puddleRippleTimer = 0.22;
          const rx = this.player.x + randRange(-260, 260);
          const ry = this.player.y + randRange(-220, 220);
          this.particles.spawn("ripple", rx, ry, this.getSurfaceElevation(rx, ry) + 0.03, 0, 0, 0, "rgba(182, 198, 212, 0.35)", 0.55, 4.5, 0);
        }
      }
    }

    // Dynamic World Events with Interactive Player Choices
    if (this.activeEvent) {
      this.activeEvent.timer -= dt;
      if (this.activeEvent.timer <= 0) {
        this.activeEvent = null;
        this.blackout = false;
        this.hideEventChoiceBar();
        this.notify("Городское событие завершилось.", "info");
      }
    } else {
      this.eventCooldown -= dt;
      if (this.eventCooldown <= 0) {
        this.eventCooldown = randRange(65, 110);
        const list = [
          {
            id: "blackout", title: "Отключение электричества", desc: "Фонари и камеры погасли. Квартал погрузился во тьму.", dur: 45,
            choices: [
              { label: "Помочь подполью (+Реп. Подполья, +Риск)", rep: { underground: 15 }, heat: 12, result: "Подполье перехватило трафик во время блэкаута!" },
              { label: "Вскрыть склад в темноте (+120$, +Бутылка)", money: 120, item: "throw_bottle", qty: 2, result: "Вы обчистили незапертый фургон под покровом тьмы." }
            ]
          },
          {
            id: "sweep", title: "Зачистка квартала", desc: "ОМОН прочёсывает улицы и задерживает местных жителей.", dur: 40,
            choices: [
              { label: "Отвлечь патруль (+Реп. Подполья, -Стресс)", rep: { underground: 18, precinct: -10 }, stress: -10, result: "Местные успели уйти дворами — Подполье запомнит помощь." },
              { label: "Использовать суматоху (-Розыск, +Ремкомплект)", heat: -22, item: "tool_repair_kit", qty: 1, result: "Пока отряд занят облавой, вы скрылись и нашли инструменты." }
            ]
          },
          {
            id: "protest", title: "Уличные протесты", desc: "В городе беспорядки — патрулям сложнее следить за вами.", dur: 50,
            choices: [
              { label: "Передать листовки (+Реп. Подполья)", rep: { underground: 14 }, heat: 8, result: "Сигнал протеста усилился!" },
              { label: "Затеряться в толпе (-Розыск, -Стресс)", heat: -20, stress: -15, result: "Вы спокойно переждали патруль среди демонстрантов." }
            ]
          },
          {
            id: "crime_spike", title: "Конвой контрабанды", desc: "Контрабандисты провозят груз. Скидка 15% на чёрном рынке.", dur: 50,
            choices: [
              { label: "Прикрыть сделку (+Реп. Контрабандистов, +90$)", rep: { smugglers: 16 }, money: 90, result: "Скупщики отблагодарили вас скидками и наличными!" },
              { label: "Сдать маршрут отделу (+Реп. Отдела, -Розыск)", rep: { precinct: 18, smugglers: -15 }, heat: -25, result: "Продажные копы придержали ориентировку на вас." }
            ]
          },
          { id: "surveillance_upgrade", title: "Усиление слежки", desc: "Дальность камер и врагов повышена.", dur: 45 },
          { id: "transit_failure", title: "Транспортный сбой", desc: "Патрули движутся медленнее.", dur: 40 }
        ];
        const ev = list[randInt(0, list.length - 1)];
        this.activeEvent = { ...ev, timer: ev.dur };
        this.blackout = ev.id === "blackout";
        this.notify(`СОБЫТИЕ: ${ev.title} — ${ev.desc}`, "warning");
        if (ev.choices) this.showEventChoiceBar(ev);
      }
    }

    // Player Timers & 8-Dir Isometric Movement (Keyboard + Touch Joystick + Gamepad)
    const p = this.player;
    const prevX = p.x, prevY = p.y;
    p.attackTimer = Math.max(0, p.attackTimer - dt);
    p.attackCd = Math.max(0, p.attackCd - dt);
    p.comboWindow = Math.max(0, p.comboWindow - dt);
    if (p.comboWindow <= 0 && p.attackTimer <= 0) p.comboStep = 0;
    p.blockTimer = Math.max(0, p.blockTimer - dt);
    p.parryWindow = Math.max(0, p.parryWindow - dt);
    p.blockCd = Math.max(0, p.blockCd - dt);
    p.interactAnimTimer = Math.max(0, p.interactAnimTimer - dt);
    p.finisherTimer = Math.max(0, p.finisherTimer - dt);

    let sx = 0, sy = 0;
    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) sy -= 1;
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) sy += 1;
    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) sx -= 1;
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) sx += 1;
    if (Math.hypot(this.touchMove.x, this.touchMove.y) > 0.12) { sx = this.touchMove.x; sy = this.touchMove.y; }
    else if (Math.hypot(this.gamepad.moveX, this.gamepad.moveY) > 0.12) { sx = this.gamepad.moveX; sy = this.gamepad.moveY; }

    let moveX = 0, moveY = 0;
    if (sx !== 0 || sy !== 0) {
      p.navPath = [];
      const wDir = this.iso.screenInputToWorldDir(sx, sy);
      moveX = wDir.x;
      moveY = wDir.y;
      this.tutorial.notifyAction("move");
    } else if (p.navPath && p.navPath.length > 0) {
      while (p.navIdx < p.navPath.length && dist(p.x, p.y, p.navPath[p.navIdx].x, p.navPath[p.navIdx].y) < 16) {
        p.navIdx++;
      }
      if (p.navIdx < p.navPath.length) {
        const wp = p.navPath[p.navIdx];
        const dd = dist(p.x, p.y, wp.x, wp.y) || 1;
        moveX = (wp.x - p.x) / dd;
        moveY = (wp.y - p.y) / dd;
      } else {
        p.navPath = [];
      }
    }

    const isMoving = Math.hypot(moveX, moveY) > 0.05;
    const crouchBind = this.settings.getBind("crouch");
    const sprintBind = this.settings.getBind("sprint");
    p.isCrouching = this.keys.has(crouchBind) || this.keys.has("KeyC") || this.keys.has("ControlLeft") || this.keys.has("ControlRight") || this.touchCrouch || this.gamepadCrouch;
    p.isSprinting = (this.keys.has(sprintBind) || this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") || this.gamepadSprint) && isMoving && !p.isCrouching && !p.draggingBody && p.stats.energy > 5;

    let speed = p.isSprinting ? 275 : p.isCrouching ? (this.skillTree.has("ghost_walker") ? 134 : 105) : 175;
    speed += (p.skills.getLevel("Athletics") - 1) * 10 + p.equipment.getStatSum("speed_bonus");
    if (p.draggingBody) speed *= 0.62;
    if (p.blockTimer > 0) speed *= 0.55;
    if (p.stats.energy < 25) speed *= 0.72;
    else if (p.stats.energy < 50) speed *= 0.88;
    if (p.inventory.isOverencumbered()) speed *= 0.68;

    p.vx = moveX * speed;
    p.vy = moveY * speed;
    const res = this.resolveWorldCollision(p.x + p.vx * dt, p.y + p.vy * dt, 11, p.z);
    p.x = res.x; p.y = res.y; p.z = res.z;
    const stepDist = dist(prevX, prevY, p.x, p.y);
    if (stepDist > 0.05) this.runStats.add("distanceM", stepDist / 32);

    // Pull dragged corpse smoothly behind player
    if (p.draggingBody) {
      if (p.draggingBody.corpseHidden || p.draggingBody.alive) {
        p.draggingBody = null;
      } else {
        const bx = p.x - Math.cos(p.angle) * 20;
        const by = p.y - Math.sin(p.angle) * 20;
        p.draggingBody.x += (bx - p.draggingBody.x) * Math.min(1, dt * 10);
        p.draggingBody.y += (by - p.draggingBody.y) * Math.min(1, dt * 10);
        p.draggingBody.z = p.z;
      }
    }

    // Enterable building indoor detection & surface type
    const insideBldg = this.getEnterableBuildingAt(p.x, p.y);
    p.indoors = Boolean(insideBldg);
    const surf = this.getSurfaceAt(p.x, p.y, p.indoors);
    p.currentSurface = surf.kind;

    // Player Animation State Machine (idle / walk / run / attack / block / interact / climb / death)
    const onStairNow = Boolean(this.getStairAt(p.x, p.y));
    if (!p.alive) {
      p.animState = "death";
      p.deathProgress = Math.min(1, p.deathProgress + dt * 2.5);
    } else if (p.attackTimer > 0) {
      p.animState = "attack";
      p.animPhase += dt * 10;
    } else if (p.blockTimer > 0) {
      p.animState = "block";
      p.animPhase += dt * 4;
    } else if (p.interactAnimTimer > 0) {
      p.animState = "interact";
      p.animPhase += dt * 9;
    } else if (isMoving) {
      p.animState = onStairNow ? "climb" : p.isSprinting ? "run" : "walk";
      p.animPhase += dt * (p.isSprinting ? 14.5 : p.isCrouching ? 6.5 : 9.8);
    } else {
      p.animState = "idle";
      p.animPhase += dt * 2.4;
    }

    // Shadow check (static shadows + broken street lamp dark pools + enterable building interiors)
    const nearBrokenLamp = this.lamps.some(l => l.broken && dist(p.x, p.y, l.x, l.y) < 135);
    p.inShadow = p.indoors || nearBrokenLamp || (p.z < 0.4 && this.shadows.some(s => p.x >= s.x && p.x <= s.x + s.w && p.y >= s.y && p.y <= s.y + s.h));

    // Aiming (gamepad right stick, active mouse cursor, or WASD travel direction)
    this.hoveredWorld = this.isoCamera.screenToWorldElevated(this.mouse.x, this.mouse.y, this.allElevatedZones);
    const mouseActive = (performance.now() - (this.lastMouseMoveTime || 0)) < 1100;
    if (p.attackTimer <= 0) {
      if (Math.hypot(this.gamepad.aimX, this.gamepad.aimY) > 0.25) {
        const gDir = this.iso.screenInputToWorldDir(this.gamepad.aimX, this.gamepad.aimY);
        p.angle = Math.atan2(gDir.y, gDir.x);
      } else if (mouseActive) {
        p.angle = Math.atan2(this.hoveredWorld.y - p.y, this.hoveredWorld.x - p.x);
      } else if (isMoving) {
        p.angle = lerpAngle(p.angle, Math.atan2(p.vy, p.vx), Math.min(1, dt * 16));
      }
    }

    // Skill XP, Surface-Aware Footstep Audio & Surface Noise Propagation
    if (isMoving) {
      if (p.isSprinting) { p.skills.addXp("Athletics", dt * 4.5, (m, s) => this.notify(m, s), () => this.onSkillLevelUp()); p.skills.addXp("Endurance", dt * 2.5, null, () => this.onSkillLevelUp()); }
      else if (p.isCrouching) p.skills.addXp("Stealth", dt * 3.0, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());

      p.stepSoundTimer += dt;
      const stepPeriod = p.isSprinting ? 0.27 : p.isCrouching ? 0.56 : 0.39;
      if (p.stepSoundTimer >= stepPeriod) {
        p.stepSoundTimer = 0;
        if (this.audio) this.audio.playFootstep(surf.kind, p.isSprinting, p.isCrouching);
        if (surf.kind === "puddle") {
          this.particles.spawn("ripple", p.x, p.y, p.z + 0.03, 0, 0, 0, "rgba(186, 206, 224, 0.52)", 0.45, 5.5, 0);
        }
      }

      p.noiseTimer += dt;
      if (p.noiseTimer >= 0.45) {
        p.noiseTimer = 0;
        const treeQuiet = this.skillTree.has("shadow_step") ? 0.75 : 1.0;
        const nr = (p.isSprinting ? 245 : p.isCrouching ? 34 : 95) * surf.noiseMult * treeQuiet * p.equipment.getNoiseMultiplier();
        if (nr > 42) this.emitNoise(p.x, p.y, nr);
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
    if (p.stats.health <= 0) {
      p.alive = false; p.animState = "death"; p.deathProgress = 1;
      this.triggerLose("ГИБЕЛЬ", "Истощение и ранения оказались смертельными.");
    }
    if (p.stats.stress >= 100) this.triggerLose("ПСИХИЧЕСКИЙ СРЫВ", "Постоянная слежка и паранойя сломали вас. Вы сдались патрулю в состоянии паники.");

    // Helper for Throwable / Grenade impact
    const detonateProjectile = (pr) => {
      const kind = pr.throwKind;
      if (kind === "grenade" || pr.blastRadius > 0) {
        const rad = pr.blastRadius || 120;
        if (this.audio) this.audio.playImpact("grenade");
        this.isoCamera.triggerShake(11, 0.36);
        this.particles.burst("spark", pr.x, pr.y, Math.max(0.2, pr.z), 22, "#f0b85c", 180);
        this.particles.burst("smoke", pr.x, pr.y, Math.max(0.2, pr.z), 14, "#4b4e52", 90);
        this.emitNoise(pr.x, pr.y, pr.noise || 520);
        for (const e of this.enemies) {
          if (!e.alive) continue;
          const dd = dist(pr.x, pr.y, e.x, e.y);
          if (dd <= rad) {
            const falloff = clamp(1 - dd / (rad * 1.25), 0.35, 1.0);
            e.takeDamage(pr.damage * falloff, this, false, {
              knockback: 38, stun: pr.stun || 2.0, breaksShield: true, fromX: pr.x, fromY: pr.y, isCrit: true
            });
          }
        }
        for (const l of this.lamps) {
          if (!l.broken && dist(pr.x, pr.y, l.x, l.y) <= rad * 0.9) this.breakLamp(l);
        }
      } else if (kind === "bottle") {
        if (this.audio) this.audio.playImpact("bottle");
        this.particles.burst("glass", pr.x, pr.y, Math.max(0.15, pr.z), 14, "#a8d2b8", 115);
        this.emitNoise(pr.x, pr.y, pr.noise || 360);
        this.spawnFloatingText(pr.x, pr.y, Math.max(0.4, pr.z) + 0.8, "ЗВОН СТЕКЛА!", "#9eb8a8", 0.85);
      } else if (kind === "brick") {
        if (this.audio) this.audio.playImpact("brick");
        this.particles.burst("smoke", pr.x, pr.y, Math.max(0.1, pr.z), 6, "#8c6e58", 65);
        if (pr.noise > 0) this.emitNoise(pr.x, pr.y, pr.noise);
      } else if (kind === "knife") {
        if (this.audio) this.audio.playImpact("knife");
        this.particles.burst("spark", pr.x, pr.y, Math.max(0.1, pr.z), 6, "#cfd5db", 90);
      } else {
        this.spawnEffect("spark", pr.x, pr.y, Math.max(0.05, pr.z), { color: "#b8a352" });
        if (pr.isDistraction && pr.noise > 0) this.emitNoise(pr.x, pr.y, pr.noise);
      }
    };

    // World-Space Projectiles Update (including Street Lamp smashing & Throwables)
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const pr = this.projectiles[i];
      pr.prevX = pr.x; pr.prevY = pr.y; pr.prevZ = pr.z;
      pr.x += pr.vx * dt;
      pr.y += pr.vy * dt;
      pr.vz -= pr.gravity * dt;
      pr.z += pr.vz * dt;
      pr.life -= dt;

      if (pr.life <= 0 || pr.x < 0 || pr.x > this.worldW || pr.y < 0 || pr.y > this.worldH) {
        if (pr.throwKind === "grenade") detonateProjectile(pr);
        this.projectiles.splice(i, 1);
        continue;
      }

      // Player throwables can smash street lamps in mid-air!
      if (pr.owner === "player") {
        let hitLamp = false;
        for (let li = 0; li < this.lamps.length; li++) {
          const l = this.lamps[li];
          if (!l.broken && dist(pr.x, pr.y, l.x, l.y) <= 24 && pr.z >= 0.15) {
            this.breakLamp(l);
            hitLamp = true;
            break;
          }
        }
        if (hitLamp) {
          this.projectiles.splice(i, 1);
          continue;
        }
      }

      // World-space building collision
      let hitWall = false;
      for (let bi = 0; bi < this.buildings.length; bi++) {
        const b = this.buildings[bi];
        if (b.enterable && p.indoors && pr.x >= b.x + 8 && pr.x <= b.x + b.w - 8 && pr.y >= b.y + 8 && pr.y <= b.y + b.h - 8) continue;
        if (pr.x >= b.x && pr.x <= b.x + b.w && pr.y >= b.y && pr.y <= b.y + b.h && pr.z <= b.height) {
          hitWall = true; break;
        }
      }
      if (!hitWall && pr.z <= this.getSurfaceElevation(pr.x, pr.y)) hitWall = true;

      if (hitWall) {
        detonateProjectile(pr);
        this.projectiles.splice(i, 1);
        continue;
      }

      // World-space actor hit checks
      if (pr.owner === "enemy") {
        if (dist(pr.x, pr.y, p.x, p.y) <= 15 && Math.abs(pr.z - (p.z + 0.45)) < 0.9) {
          this.damagePlayer(pr.damage, pr.sourceName || (pr.isSniper ? "Снайпер" : "Огнестрел"), { isMelee: false });
          this.spawnEffect("spark", pr.x, pr.y, pr.z, { color: "#c95b34" });
          this.projectiles.splice(i, 1);
          continue;
        }
      } else if (pr.owner === "player") {
        let hitEnemy = false;
        for (let ei = 0; ei < this.enemies.length; ei++) {
          const e = this.enemies[ei];
          if (!e.alive) continue;
          if (dist(pr.x, pr.y, e.x, e.y) <= 20 && Math.abs(pr.z - (e.z + 0.45)) < 1.15) {
            this.runStats.add("thrownHits", 1);
            if (pr.throwKind === "grenade") {
              detonateProjectile(pr);
            } else {
              const silent = !e.seesPlayer && (p.inShadow || p.isCrouching || pr.throwKind === "knife");
              const mult = (pr.throwKind === "knife" && silent) ? 2.0 : (silent ? 1.5 : 1.0);
              e.takeDamage(pr.damage * mult, this, silent, {
                stun: pr.stun || 0.4,
                knockback: pr.throwKind === "brick" ? 22 : 10,
                fromX: pr.prevX, fromY: pr.prevY,
                style: pr.throwKind === "knife" ? "knife" : "pipe"
              });
              detonateProjectile(pr);
            }
            hitEnemy = true;
            break;
          }
        }
        if (hitEnemy) {
          this.projectiles.splice(i, 1);
          continue;
        }
      }
    }

    // Placeable Traps Update (Noise Can, Tripwire, Bear Trap)
    for (let ti = this.traps.length - 1; ti >= 0; ti--) {
      const tr = this.traps[ti];
      if (!tr.armed) { this.traps.splice(ti, 1); continue; }
      let tripped = false;
      for (const e of this.enemies) {
        if (!e.alive || e.brain.faction.id === "RAVEN_DRONE") continue;
        if (Math.abs((e.z || 0) - (tr.z || 0)) < 0.7 && dist(tr.x, tr.y, e.x, e.y) <= tr.radius) {
          tripped = true;
          this.runStats.add("trapsTriggered", 1);
          if (this.audio) this.audio.playTrap(tr.kind);
          this.isoCamera.triggerShake(tr.kind === "noise_can" ? 3.5 : 7.5, 0.22);
          this.particles.burst("spark", tr.x, tr.y, tr.z + 0.25, 14, "#e2cb74", 130);
          if (tr.kind === "tripwire") this.particles.burst("smoke", tr.x, tr.y, tr.z + 0.2, 8, "#585c60", 75);
          this.spawnFloatingText(tr.x, tr.y, tr.z + 1.9, `ЛОВУШКА: ${tr.name.toUpperCase()}!`, "#e2cb74", 1.1);
          this.emitNoise(tr.x, tr.y, tr.noise || 300);
          for (const victim of this.enemies) {
            if (!victim.alive || victim.brain.faction.id === "RAVEN_DRONE") continue;
            if (dist(tr.x, tr.y, victim.x, victim.y) <= tr.radius + 26) {
              victim.takeDamage(tr.damage, this, false, { stun: tr.stun, breaksShield: true, fromX: tr.x, fromY: tr.y, isCrit: true });
            }
          }
          break;
        }
      }
      if (tripped) this.traps.splice(ti, 1);
    }

    // Search Zones Decay (Minimap AI memory zones)
    for (let i = this.searchZones.length - 1; i >= 0; i--) {
      this.searchZones[i].timer -= dt;
      if (this.searchZones[i].timer <= 0) this.searchZones.splice(i, 1);
    }

    // Pooled FX, Particles & Floating Damage Numbers Update
    for (let i = this.effects.length - 1; i >= 0; i--) {
      this.effects[i].life -= dt;
      if (this.effects[i].life <= 0) this.effects.splice(i, 1);
    }
    this.particles.update(dt);
    this.floatingPool.update(dt);

    // Cameras
    for (const c of this.cameras) {
      if (c.jamTimer > 0) { c.jamTimer = Math.max(0, c.jamTimer - dt); continue; }
      if (c.disabled || this.blackout) continue;
      c.phase += dt * 0.7;
      c.angle = c.baseAngle + Math.sin(c.phase) * (35 * Math.PI / 180);
      const dd = dist(c.x, c.y, p.x, p.y);
      const rng = c.range * (this.activeEvent?.id === "surveillance_upgrade" ? 1.35 : 1);
      if (dd <= rng && Math.abs(wrapAngle(Math.atan2(p.y - c.y, p.x - c.x) - c.angle)) <= (c.fov * Math.PI / 360) && this.hasLineOfSight(c.x, c.y, p.x, p.y, 1.4, p.z)) {
        c.alert += dt * 1.15 * this.getPlayerVisibility() * (this.wanted.wantedLevel >= 2 ? 1 : 0.45);
        if (c.alert >= 1) { c.alert = 0; if (this.audio) this.audio.playAlert(2); this.onPlayerSpotted(p.x, p.y, "Камера наблюдения", 28); }
      } else c.alert = Math.max(0, c.alert - dt * 0.5);
    }

    // Enemies & Wanted & Reinforcements
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      e.tick(dt, this);
      if (!e.alive && (e.corpseHidden || e.corpseTimer > 65) && p.draggingBody !== e) this.enemies.splice(i, 1);
    }
    this.wanted.tick(dt, this);
    this.runStats.updatePeakWanted(this.wanted.wantedLevel);
    if (this.wanted.wantedLevel >= 2) {
      this.reinforcementTimer -= dt;
      if (this.reinforcementTimer <= 0) {
        this.reinforcementTimer = Math.max(18, 42 - this.wanted.wantedLevel * 5);
        this.spawnWantedHunter(this.wanted.wantedLevel);
      }
    }

    // Exact 6-Vertex Isometric Building Occlusion Cutaway + Smooth Roof Transparency when Inside Enterable Buildings
    const pTorso = this.iso.worldToIso(p.x, p.y, p.z + 0.45);
    this.playerOccluded = false;
    for (let i = 0; i < this.buildings.length; i++) {
      const b = this.buildings[i];
      const insideThis = b.enterable && insideBldg === b;
      const behind = !insideThis && ((p.x < b.x + 2 && p.y < b.y + b.h) || (p.y < b.y + 2 && p.x < b.x + b.w));
      let occluding = false;
      if (behind) {
        const hex = [
          this.iso.worldToIso(b.x, b.y, b.height),
          this.iso.worldToIso(b.x + b.w, b.y, b.height),
          this.iso.worldToIso(b.x + b.w, b.y, 0),
          this.iso.worldToIso(b.x + b.w, b.y + b.h, 0),
          this.iso.worldToIso(b.x, b.y + b.h, 0),
          this.iso.worldToIso(b.x, b.y + b.h, b.height)
        ];
        if (pointInPoly(pTorso.x, pTorso.y, hex)) {
          occluding = true;
          this.playerOccluded = true;
        }
      }
      const targetAlpha = insideThis ? 0.08 : occluding ? 0.30 : 1.0;
      b.occludeAlpha += (targetAlpha - b.occludeAlpha) * Math.min(1, dt * 10);
    }

    // Autosave
    this.saveManager.autosaveTimer -= dt;
    if (this.saveManager.autosaveTimer <= 0) {
      this.saveManager.autosaveTimer = 90;
      this.saveManager.save("autosave", this, true);
    }

    // Smooth Isometric Camera Follow + subtle cursor look-ahead + stress/impact shake
    const lookX = mouseActive ? clamp((this.hoveredWorld.x - p.x) * 0.06, -28, 28) : 0;
    const lookY = mouseActive ? clamp((this.hoveredWorld.y - p.y) * 0.06, -28, 28) : 0;
    this.isoCamera.update(dt, p.x, p.y, p.z, p.stats.stress, lookX, lookY, Boolean(this.settings.data.screenShake));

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
  // RENDERING (Isometric 2:1, Batched Tile Chunks, Topological Z-Sorting)
  // =========================================================
  render() {
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;
    const proj = this.iso;
    const bounds = this.isoCamera.getIsoBounds(180);
    const pal = this.settings.getPalette();

    ctx.fillStyle = "#0e1013";
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    this.isoCamera.applyTransform(ctx);

    // 1. Batched Ground Terrain Chunks (2-4 offscreen blits/frame)
    this.tileBatcher.renderVisible(ctx, this.isoCamera, this);

    // 1b. Dynamic Time-of-Day Cast Shadows from Buildings
    if (this.settings.data.dynamicShadows) {
      const hour = (this.timeMinutes / 60) % 24;
      const sunAngle = ((hour - 6) / 12) * Math.PI;
      const sunDx = Math.cos(sunAngle) * 1.15;
      const sunDy = 0.55 + Math.sin(sunAngle) * 0.45;
      const shAlpha = clamp(0.14 + this.getDaylight() * 0.24, 0.14, 0.34);
      for (let i = 0; i < this.buildings.length; i++) {
        const b = this.buildings[i];
        const bp = proj.worldToIso(b.x + b.w * 0.5, b.y + b.h * 0.5, 0);
        if (bp.x < bounds.minX - 380 || bp.x > bounds.maxX + 380 || bp.y < bounds.minY - 300 || bp.y > bounds.maxY + 300) continue;
        IsoGeom.drawDynamicBuildingShadow(ctx, proj, b, sunDx, sunDy, shAlpha * b.occludeAlpha);
      }
    }

    // 1c. Surface Noise Zones (Reflective Wet Puddles, Broken Glass, Metal Grates)
    const tSec = performance.now() * 0.001;
    for (let i = 0; i < this.surfacePatches.length; i++) {
      const sp = this.surfacePatches[i];
      const cp = proj.worldToIso(sp.x + sp.w * 0.5, sp.y + sp.h * 0.5, 0.02);
      if (cp.x < bounds.minX - 100 || cp.x > bounds.maxX + 100 || cp.y < bounds.minY - 80 || cp.y > bounds.maxY + 80) continue;
      const n = proj.worldToIso(sp.x, sp.y, 0.02);
      const e = proj.worldToIso(sp.x + sp.w, sp.y, 0.02);
      const s = proj.worldToIso(sp.x + sp.w, sp.y + sp.h, 0.02);
      const w = proj.worldToIso(sp.x, sp.y + sp.h, 0.02);
      if (sp.kind === "puddle") {
        ctx.fillStyle = "rgba(32, 46, 58, 0.52)";
        ctx.beginPath();
        ctx.ellipse(cp.x, cp.y, sp.w * 0.55, sp.h * 0.32, 0, 0, Math.PI * 2);
        ctx.fill();
        if (this.settings.data.rainReflections && !this.blackout) {
          // Warm sodium lamp shimmer reflected in wet asphalt puddle
          const shim = 0.14 + Math.sin(tSec * 2.6 + i) * 0.05;
          ctx.fillStyle = `rgba(206, 184, 108, ${shim.toFixed(2)})`;
          ctx.beginPath();
          ctx.ellipse(cp.x - 4, cp.y - 1, sp.w * 0.24, sp.h * 0.10, -0.2, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (sp.kind === "glass") {
        ctx.fillStyle = "rgba(182, 206, 214, 0.42)";
        for (let g = 0; g < 6; g++) {
          const gx = cp.x + Math.sin(i * 7 + g * 2.1) * 16;
          const gy = cp.y + Math.cos(i * 5 + g * 1.9) * 7;
          ctx.fillRect(gx, gy, 3, 2);
        }
      } else if (sp.kind === "metal") {
        ctx.fillStyle = "rgba(56, 62, 68, 0.65)";
        ctx.beginPath();
        ctx.moveTo(n.x, n.y); ctx.lineTo(e.x, e.y); ctx.lineTo(s.x, s.y); ctx.lineTo(w.x, w.y);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "rgba(18, 20, 24, 0.7)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // 1d. Enterable Building Interiors & Doorway Thresholds (revealed under faded roofs)
    for (let i = 0; i < this.buildings.length; i++) {
      const b = this.buildings[i];
      if (!b.enterable) continue;
      const bp = proj.worldToIso(b.x + b.w * 0.5, b.y + b.h * 0.5, 0);
      if (bp.x < bounds.minX - 260 || bp.x > bounds.maxX + 260 || bp.y < bounds.minY - 220 || bp.y > bounds.maxY + 220) continue;
      IsoGeom.drawEnterableInterior(ctx, proj, b);
    }

    // 2. Ground-Layer Overlays: Hovered Isometric Tile Diamond
    if (!this.activeModal && this.hoveredWorld) {
      const ts = proj.tileWorldSize;
      const hx = Math.floor(this.hoveredWorld.x / ts) * ts;
      const hy = Math.floor(this.hoveredWorld.y / ts) * ts;
      const hz = this.hoveredWorld.z || 0;
      if (hx >= 0 && hy >= 0 && hx < this.worldW && hy < this.worldH) {
        const n = proj.worldToIso(hx, hy, hz + 0.03);
        const e = proj.worldToIso(hx + ts, hy, hz + 0.03);
        const s = proj.worldToIso(hx + ts, hy + ts, hz + 0.03);
        const w = proj.worldToIso(hx, hy + ts, hz + 0.03);
        ctx.fillStyle = "rgba(184, 163, 82, 0.10)";
        ctx.strokeStyle = "rgba(184, 163, 82, 0.42)";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(n.x, n.y); ctx.lineTo(e.x, e.y); ctx.lineTo(s.x, s.y); ctx.lineTo(w.x, w.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }

    // 3. Isometric Pathfinding Route Visualization (Player RMB Route + AI Routes)
    const drawIsoRoute = (startX, startY, startZ, path, startIdx, color, dashed = true) => {
      if (!path || startIdx >= path.length) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      if (dashed) ctx.setLineDash([8, 6]);
      ctx.beginPath();
      const s0 = proj.worldToIso(startX, startY, startZ + 0.06);
      ctx.moveTo(s0.x, s0.y);
      for (let i = startIdx; i < path.length; i++) {
        const wp = path[i];
        const pt = proj.worldToIso(wp.x, wp.y, (wp.z || 0) + 0.06);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      const last = path[path.length - 1];
      const lp = proj.worldToIso(last.x, last.y, (last.z || 0) + 0.08);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(lp.x, lp.y - 5); ctx.lineTo(lp.x + 9, lp.y); ctx.lineTo(lp.x, lp.y + 5); ctx.lineTo(lp.x - 9, lp.y);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    if (this.player.navPath && this.player.navPath.length > 0) {
      drawIsoRoute(this.player.x, this.player.y, this.player.z, this.player.navPath, this.player.navIdx, "rgba(184, 163, 82, 0.78)", true);
    }

    const hasRadio = this.player.equipment.hasEquippedItem("elec_radio") || this.player.inventory.hasItem("elec_radio", 1);
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive || !e.path || e.path.length === 0) continue;
      const showThis = this.showAiRoutes || (hasRadio && e.brain.state !== EnemyBrain.STATES.PATROL);
      if (!showThis) continue;
      const eIso = proj.worldToIso(e.x, e.y, e.z);
      if (eIso.x < bounds.minX - 240 || eIso.x > bounds.maxX + 240 || eIso.y < bounds.minY - 240 || eIso.y > bounds.maxY + 240) continue;
      const col = (e.brain.state === EnemyBrain.STATES.CHASE || e.brain.state === EnemyBrain.STATES.COMBAT)
        ? "rgba(199, 78, 44, 0.58)" : "rgba(184, 163, 82, 0.42)";
      drawIsoRoute(e.x, e.y, e.z, e.path, e.pathIdx, col, true);
    }

    // 4. Projected 2:1 Isometric Vision Cones (Cameras & Alive Enemies)
    for (let i = 0; i < this.cameras.length; i++) {
      const c = this.cameras[i];
      if (c.disabled || this.blackout || c.jamTimer > 0) continue;
      const ci = proj.worldToIso(c.x, c.y, c.z || 0);
      if (ci.x < bounds.minX - 320 || ci.x > bounds.maxX + 320 || ci.y < bounds.minY - 260 || ci.y > bounds.maxY + 260) continue;
      IsoGeom.drawIsoVisionCone(
        ctx, proj, c.x, c.y, c.z || 0, c.angle, c.fov, c.range,
        c.alert > 0.25 ? "rgba(155, 78, 43, 0.28)" : "rgba(184, 163, 82, 0.14)"
      );
    }

    const S = EnemyBrain.STATES;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;
      const ei = proj.worldToIso(e.x, e.y, e.z);
      if (ei.x < bounds.minX - 420 || ei.x > bounds.maxX + 420 || ei.y < bounds.minY - 320 || ei.y > bounds.maxY + 320) continue;
      const f = e.brain.faction;
      const coneCol = (e.brain.state === S.CHASE || e.brain.state === S.COMBAT) ? "rgba(170, 68, 40, 0.22)" :
        [S.SUSPICIOUS, S.INVESTIGATE, S.SEARCH].includes(e.brain.state) ? "rgba(184, 163, 82, 0.17)" : "rgba(130, 140, 145, 0.09)";
      IsoGeom.drawIsoVisionCone(ctx, proj, e.x, e.y, f.id === "RAVEN_DRONE" ? 0 : e.z, e.angle, f.fov, f.range, coneCol);
    }

    // 5. Ground-Level Evidence Decals & Armed Traps
    for (let i = 0; i < this.evidences.length; i++) {
      const ev = this.evidences[i];
      if ((ev.z || 0) >= 0.25) continue;
      const ep = proj.worldToIso(ev.x, ev.y, 0.03);
      if (ep.x < bounds.minX || ep.x > bounds.maxX || ep.y < bounds.minY || ep.y > bounds.maxY) continue;
      ctx.fillStyle = ev.type === "blood" ? "rgba(135, 44, 26, 0.72)" : "rgba(184, 163, 82, 0.65)";
      ctx.beginPath(); ctx.ellipse(ep.x, ep.y, 8, 4, 0, 0, Math.PI * 2); ctx.fill();
    }

    for (let i = 0; i < this.traps.length; i++) {
      const tr = this.traps[i];
      const tp = proj.worldToIso(tr.x, tr.y, (tr.z || 0) + 0.04);
      if (tp.x < bounds.minX - 60 || tp.x > bounds.maxX + 60 || tp.y < bounds.minY - 60 || tp.y > bounds.maxY + 60) continue;
      ctx.save();
      ctx.strokeStyle = "rgba(184, 163, 82, 0.35)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.ellipse(tp.x, tp.y, tr.radius * 0.72, tr.radius * 0.36, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      if (tr.kind === "bear") {
        ctx.fillStyle = "#52585e";
        ctx.beginPath(); ctx.ellipse(tp.x, tp.y, 8, 4.2, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = "#d4be68"; ctx.lineWidth = 1.4; ctx.stroke();
      } else if (tr.kind === "tripwire") {
        ctx.strokeStyle = "#c95b34"; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(tp.x - 14, tp.y - 4); ctx.lineTo(tp.x + 14, tp.y + 4); ctx.stroke();
        ctx.fillStyle = "#e0603c"; ctx.beginPath(); ctx.arc(tp.x, tp.y, 3, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = "#8a9298"; ctx.fillRect(tp.x - 4, tp.y - 4, 8, 6);
        ctx.fillStyle = "#d4be68"; ctx.fillRect(tp.x - 2, tp.y - 2, 4, 2);
      }
      ctx.restore();
    }

    // 6. COLLECT FRUSTUM-CULLED 3D OBJECTS FOR TOPOLOGICAL Z-SORTING
    const sorter = this.depthSorter;
    sorter.clear();

    const inView = (sMinX, sMaxX, sMinY, sMaxY) =>
      !(sMaxX < bounds.minX || sMinX > bounds.maxX || sMaxY < bounds.minY || sMinY > bounds.maxY);

    const pushBoxItem = (x, y, w, h, z0, z1, extra, drawFn) => {
      const pN = proj.worldToIso(x, y, z1);
      const pE = proj.worldToIso(x + w, y, z0);
      const pS = proj.worldToIso(x + w, y + h, z0);
      const pW = proj.worldToIso(x, y + h, z0);
      const sMinX = pW.x - 16, sMaxX = pE.x + 28, sMinY = pN.y - 16, sMaxY = pS.y + 18;
      if (!inView(sMinX, sMaxX, sMinY, sMaxY)) return;
      sorter.push({
        minX: x, maxX: x + w, minY: y, maxY: y + h, minZ: z0, maxZ: z1,
        cx: x + w * 0.5, cy: y + h * 0.5,
        sMinX, sMaxX, sMinY, sMaxY,
        layer: extra.layer ?? 0,
        isStair: Boolean(extra.isStair),
        isActor: Boolean(extra.isActor),
        depthKey: (x + w * 0.5) + (y + h * 0.5) + z0 * 64,
        draw: drawFn
      });
    };

    const pushPointItem = (x, y, z, radius, heightZ, extra, drawFn) => {
      const p = proj.worldToIso(x, y, z);
      const sMinX = p.x - radius * 2.2 - 18, sMaxX = p.x + radius * 2.2 + 18;
      const sMinY = p.y - heightZ * proj.elevationPx - 36, sMaxY = p.y + 18;
      if (!inView(sMinX, sMaxX, sMinY, sMaxY)) return;
      sorter.push({
        minX: x - radius, maxX: x + radius, minY: y - radius, maxY: y + radius,
        minZ: z, maxZ: z + heightZ,
        cx: x, cy: y,
        sMinX, sMaxX, sMinY, sMaxY,
        layer: extra.layer ?? 0,
        isStair: false,
        isActor: Boolean(extra.isActor),
        depthKey: x + y + z * 64 + (extra.depthBias || 0),
        draw: drawFn
      });
    };

    // 6a. Raised Concrete Terraces (Elevations Z = 1.0)
    for (let i = 0; i < this.elevations.length; i++) {
      const el = this.elevations[i];
      pushBoxItem(el.x, el.y, el.w, el.h, 0, el.z, {}, (c) => {
        IsoGeom.drawIsoBox(c, proj, el.x, el.y, el.w, el.h, 0, el.z, el.color || "#4b4f52", {
          topColor: "#464b4f", leftColor: "#33373b", rightColor: "#24272b",
          castShadow: true, shadowAlpha: 0.34, hazardLip: true
        });
      });
    }

    // 6b. Elevated Steel Catwalk Platforms (Z = 1.0)
    for (let i = 0; i < this.platforms.length; i++) {
      const pl = this.platforms[i];
      pushBoxItem(pl.x, pl.y, pl.w, pl.h, 0, pl.z, {}, (c) => {
        IsoGeom.drawIsoPlatform(c, proj, pl);
      });
    }

    // 6c. Stepped Isometric Staircases (Z: 0 <-> 1.0)
    for (let i = 0; i < this.stairs.length; i++) {
      const st = this.stairs[i];
      pushBoxItem(st.x, st.y, st.w, st.h, 0, st.zTo, { isStair: true }, (c) => {
        IsoGeom.drawIsoStairs(c, proj, st);
      });
    }

    // 6d. Extruded Dark Urban Buildings (with Cutaway Occlusion & Enterable Roof Fade)
    for (let i = 0; i < this.buildings.length; i++) {
      const b = this.buildings[i];
      if (b.enterable && b.occludeAlpha < 0.14) continue; // Inside enterable building -> roof fully transparent!
      pushBoxItem(b.x, b.y, b.w, b.h, 0, b.height, {}, (c) => {
        IsoGeom.drawIsoBox(c, proj, b.x, b.y, b.w, b.h, 0, b.height, b.color, {
          windows: true, roofDetail: true, blackout: this.blackout,
          castShadow: !this.settings.data.dynamicShadows, shadowAlpha: 0.34, alpha: b.occludeAlpha
        });
        if (b.enterable && b.door) {
          // Visible doorway arch on south face of enterable buildings
          const dl = proj.worldToIso(b.door.x + 6, b.y + b.h, 0);
          const dr = proj.worldToIso(b.door.x + b.door.w - 6, b.y + b.h, 0);
          const dlt = proj.worldToIso(b.door.x + 6, b.y + b.h, 0.95);
          const drt = proj.worldToIso(b.door.x + b.door.w - 6, b.y + b.h, 0.95);
          c.save();
          c.globalAlpha = b.occludeAlpha;
          c.fillStyle = "#0e1115";
          c.beginPath();
          c.moveTo(dl.x, dl.y); c.lineTo(dr.x, dr.y); c.lineTo(drt.x, drt.y); c.lineTo(dlt.x, dlt.y);
          c.closePath();
          c.fill();
          c.strokeStyle = "#b8a352";
          c.lineWidth = 1.4;
          c.stroke();
          c.restore();
        }
      });
    }

    // 6e. Parked Black Patrol Vans
    for (let i = 0; i < this.patrolVans.length; i++) {
      const v = this.patrolVans[i];
      pushBoxItem(v.x, v.y, v.w, v.h, 0, 1.15, {}, (c) => {
        IsoGeom.drawIsoVan(c, proj, v, this.blackout);
      });
    }

    // 6f. Containers (3D Isometric Supply Crates)
    for (let i = 0; i < this.containers.length; i++) {
      const ct = this.containers[i];
      if (ct.indoorBuilding && ct.indoorBuilding.occludeAlpha > 0.55) continue;
      const cz = ct.z || 0;
      pushBoxItem(ct.x - 14, ct.y - 11, 28, 22, cz, cz + 0.62, {}, (c) => {
        const col = ct.isLocked ? "#6e432c" : ct.items.length ? "#524a3e" : "#32363a";
        IsoGeom.drawIsoBox(c, proj, ct.x - 14, ct.y - 11, 28, 22, cz, cz + 0.62, col, { castShadow: true, shadowAlpha: 0.35, lineWidth: 1.2 });
        if (ct.isLocked || ct.items.length) {
          const top = proj.worldToIso(ct.x, ct.y, cz + 0.64);
          c.fillStyle = ct.isLocked ? "#c75030" : "#b8a352";
          c.fillRect(top.x - 3, top.y - 2, 6, 4);
        }
      });
    }

    // 6g. Safehouses (3D Isometric Reinforced Entrance Booths)
    for (let i = 0; i < this.safehouses.length; i++) {
      const sh = this.safehouses[i];
      pushBoxItem(sh.x - 24, sh.y - 18, 48, 36, 0, 1.45, {}, (c) => {
        const col = sh.isCompromised ? "#6e3623" : "#2b3d30";
        IsoGeom.drawIsoBox(c, proj, sh.x - 24, sh.y - 18, 48, 36, 0, 1.45, col, {
          castShadow: true, hazardLip: sh.isFortified, lineWidth: 1.6
        });
        const roof = proj.worldToIso(sh.x, sh.y, 1.48);
        c.fillStyle = "#b8a352";
        c.beginPath(); c.moveTo(roof.x - 10, roof.y + 3); c.lineTo(roof.x, roof.y - 6); c.lineTo(roof.x + 10, roof.y + 3); c.closePath(); c.fill();
      });
    }

    // 6h. Black Market Vendors (Isometric Hooded Dealer)
    for (let i = 0; i < this.vendors.length; i++) {
      const v = this.vendors[i];
      pushPointItem(v.x, v.y, v.z || 0, 14, 1.15, { isActor: true }, (c) => {
        const pt = proj.worldToIso(v.x, v.y, v.z || 0);
        IsoGeom.drawIsoShadow(c, proj, v.x, v.y, v.z || 0, v.z || 0, 13, 6.5);
        c.save();
        c.translate(pt.x, pt.y);
        c.fillStyle = "#4d3221";
        c.beginPath(); c.roundRect(-10, -24, 20, 18, 5); c.fill();
        c.strokeStyle = "#b8a352"; c.lineWidth = 1.4; c.stroke();
        c.fillStyle = "#1a1d22";
        c.beginPath(); c.arc(0, -29, 7, 0, Math.PI * 2); c.fill();
        c.fillStyle = "#d4be68";
        c.fillRect(-3, -29, 6, 2);
        c.restore();
      });
    }

    // 6i. Hacking Terminals / Escape & Surrender Kiosks
    for (let i = 0; i < this.terminals.length; i++) {
      const t = this.terminals[i];
      pushBoxItem(t.x - 12, t.y - 12, 24, 24, 0, 1.2, {}, (c) => {
        const col = t.mode === "port_escape" ? "#b8a352" : t.mode === "fake_death_clinic" ? "#9b4e2b" : t.mode === "surrender_deal" ? "#5a4d66" : t.hacked ? "#2b3d30" : "#3b5166";
        IsoGeom.drawIsoBox(c, proj, t.x - 12, t.y - 12, 24, 24, 0, 1.2, col, { castShadow: true, lineWidth: 1.4 });
        const scr = proj.worldToIso(t.x + 2, t.y + 12, 0.78);
        c.fillStyle = t.hacked ? "#669c70" : "#8fb3d4";
        c.fillRect(scr.x - 5, scr.y - 4, 10, 6);
      });
    }

    // 6j. Surveillance Camera Poles
    for (let i = 0; i < this.cameras.length; i++) {
      const cam = this.cameras[i];
      pushPointItem(cam.x, cam.y, cam.z || 0, 8, 1.8, {}, (c) => {
        const base = proj.worldToIso(cam.x, cam.y, cam.z || 0);
        const top = proj.worldToIso(cam.x, cam.y, (cam.z || 0) + 1.65);
        IsoGeom.drawIsoShadow(c, proj, cam.x, cam.y, cam.z || 0, cam.z || 0, 7, 3.5);
        c.strokeStyle = "#2b3036"; c.lineWidth = 3;
        c.beginPath(); c.moveTo(base.x, base.y); c.lineTo(top.x, top.y); c.stroke();
        c.fillStyle = cam.disabled ? "#232528" : "#4a5057";
        c.beginPath(); c.arc(top.x, top.y, 5.5, 0, Math.PI * 2); c.fill();
        c.strokeStyle = "#101215"; c.lineWidth = 1.2; c.stroke();
        if (!cam.disabled && !this.blackout && cam.jamTimer <= 0) {
          c.fillStyle = cam.alert > 0.25 ? pal.alert : "#b8a352";
          c.beginPath(); c.arc(top.x, top.y, 2.2, 0, Math.PI * 2); c.fill();
        }
      });
    }

    // 6k. Breakable Street Lamp Poles
    for (let i = 0; i < this.lamps.length; i++) {
      const l = this.lamps[i];
      pushPointItem(l.x, l.y, 0, 6, 2.2, {}, (c) => {
        const base = proj.worldToIso(l.x, l.y, 0);
        const top = proj.worldToIso(l.x, l.y, 2.05);
        c.strokeStyle = l.broken ? "#1f2226" : "#262a2f"; c.lineWidth = 2.6;
        c.beginPath(); c.moveTo(base.x, base.y); c.lineTo(top.x, top.y); c.stroke();
        c.fillStyle = (this.blackout || l.broken) ? "#16181c" : "#d8c47a";
        c.beginPath(); c.arc(top.x, top.y, l.broken ? 2.4 : 3.5, 0, Math.PI * 2); c.fill();
      });
    }

    // 6l. Elevated Evidences (sitting on terraces/platforms)
    for (let i = 0; i < this.evidences.length; i++) {
      const ev = this.evidences[i];
      if ((ev.z || 0) < 0.25) continue;
      pushPointItem(ev.x, ev.y, ev.z, 6, 0.1, {}, (c) => {
        const ep = proj.worldToIso(ev.x, ev.y, ev.z + 0.03);
        c.fillStyle = ev.type === "blood" ? "rgba(135, 44, 26, 0.78)" : "rgba(184, 163, 82, 0.72)";
        c.beginPath(); c.ellipse(ep.x, ep.y, 7, 3.5, 0, 0, Math.PI * 2); c.fill();
      });
    }

    // 6m. Enemies (Isometric 8-Dir Sprites + Depth-Sorted Hitbars; skips hidden bodies)
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive && e.corpseHidden) continue;
      const isDrone = e.brain.faction.id === "RAVEN_DRONE";
      pushPointItem(e.x, e.y, e.z, 13, isDrone ? 0.6 : (e.alive ? 1.15 : 0.2), {
        layer: isDrone && e.alive ? 1 : 0,
        isActor: true
      }, (c) => {
        this.drawEnemySprite(c, e);
        if (e.alive) this.drawOverheadBar(c, e);
      });
    }

    // 6n. Player (Isometric 8-Dir Urban Survivor Sprite + Block Shield + Overhead Status)
    const p = this.player;
    pushPointItem(p.x, p.y, p.z, 11, p.alive ? 1.15 : 0.2, { isActor: true }, (c) => {
      this.drawPlayerSprite(c, p);
      if (p.alive && p.stats.health < 99) this.drawPlayerOverheadBar(c, p);
    });

    // 6o. World-Space Projectiles (with Ground Drop Shadow & Throwable Shapes)
    for (let i = 0; i < this.projectiles.length; i++) {
      const pr = this.projectiles[i];
      pushPointItem(pr.x, pr.y, pr.z, 5, 0.3, { layer: pr.z > 1.4 ? 1 : 0 }, (c) => {
        const groundZ = this.getSurfaceElevation(pr.x, pr.y);
        IsoGeom.drawIsoShadow(c, proj, pr.x, pr.y, groundZ, pr.z, 4.5, 2.2);
        const cur = proj.worldToIso(pr.x, pr.y, pr.z);
        const tail = proj.worldToIso(pr.x - pr.vx * 0.032, pr.y - pr.vy * 0.032, Math.max(0, pr.z - pr.vz * 0.032));
        c.strokeStyle = pr.color;
        c.lineWidth = pr.isSniper ? 3.0 : 2.4;
        c.beginPath(); c.moveTo(tail.x, tail.y); c.lineTo(cur.x, cur.y); c.stroke();
        c.fillStyle = pr.throwKind === "bottle" ? "#a6d6b8" : pr.throwKind === "grenade" ? "#e0603c" : "#fff5d6";
        c.beginPath(); c.arc(cur.x, cur.y, pr.throwKind ? 3.2 : 2.3, 0, Math.PI * 2); c.fill();
      });
    }

    // 6p. Combat & Click Visual Effects (Isometric Slash Arcs, Muzzle Flashes, Sparks)
    for (let i = 0; i < this.effects.length; i++) {
      const fx = this.effects[i];
      pushPointItem(fx.x, fx.y, fx.z, 10, 0.6, { depthBias: 12 }, (c) => {
        const ratio = clamp(fx.life / fx.maxLife, 0, 1);
        const pt = proj.worldToIso(fx.x, fx.y, fx.z);
        c.save();
        c.globalAlpha = ratio;
        if (fx.type === "slash") {
          const isoAng = proj.worldAngleToIsoAngle(fx.angle);
          const rad = (fx.radius || 24) + (1 - ratio) * 10;
          c.translate(pt.x, pt.y);
          c.rotate(isoAng);
          c.scale(1, 0.62);
          c.strokeStyle = fx.color;
          c.lineWidth = 4;
          c.beginPath();
          c.arc(0, 0, rad, -1.05, 1.05);
          c.stroke();
          c.strokeStyle = "rgba(255, 248, 224, 0.55)";
          c.lineWidth = 1.6;
          c.beginPath();
          c.arc(0, 0, rad - 3, -0.85, 0.85);
          c.stroke();
        } else if (fx.type === "muzzle") {
          c.fillStyle = fx.color;
          c.beginPath(); c.arc(pt.x, pt.y, 5 + ratio * 5, 0, Math.PI * 2); c.fill();
        } else if (fx.type === "spark") {
          c.strokeStyle = fx.color; c.lineWidth = 1.8;
          for (let k = 0; k < 5; k++) {
            const a = k * 1.25 + ratio * 2;
            const r1 = (1 - ratio) * 14;
            c.beginPath();
            c.moveTo(pt.x + Math.cos(a) * r1 * 0.4, pt.y + Math.sin(a) * r1 * 0.25);
            c.lineTo(pt.x + Math.cos(a) * r1, pt.y + Math.sin(a) * r1 * 0.6);
            c.stroke();
          }
        } else if (fx.type === "click") {
          const rad = 6 + (1 - ratio) * 20;
          c.strokeStyle = fx.color; c.lineWidth = 1.6;
          c.beginPath();
          c.moveTo(pt.x, pt.y - rad * 0.5); c.lineTo(pt.x + rad, pt.y);
          c.lineTo(pt.x, pt.y + rad * 0.5); c.lineTo(pt.x - rad, pt.y);
          c.closePath(); c.stroke();
        }
        c.restore();
      });
    }

    // 7. RUN TOPOLOGICAL Z-SORT & DRAW ALL 3D OBJECTS IN EXACT OCCLUSION ORDER
    const sorted = sorter.sort();
    for (let i = 0; i < sorted.length; i++) {
      sorted[i].draw(ctx);
    }

    // 7a. Sniper Laser Sight Beams (projected 2:1 iso telegraph)
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive || !e.brain.faction.isSniper || e.laserCharge <= 0.05) continue;
      const src = proj.worldToIso(e.x, e.y, e.z + 0.65);
      const dst = proj.worldToIso(p.x, p.y, p.z + 0.5);
      ctx.save();
      ctx.strokeStyle = pal.laser;
      ctx.lineWidth = 1.2 + e.laserCharge * 1.8;
      ctx.setLineDash(e.laserCharge > 0.72 ? [] : [6, 4]);
      ctx.beginPath();
      ctx.moveTo(src.x, src.y);
      ctx.lineTo(dst.x, dst.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = pal.laser;
      ctx.beginPath(); ctx.arc(dst.x, dst.y, 2.5 + e.laserCharge * 2, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    // 7b. Pooled Particles (Blood, Sparks, Glass Shards, Smoke, Puddle Ripples) & Floating Texts
    this.particles.render(ctx, proj, bounds);
    this.floatingPool.render(ctx, proj, bounds);

    // 8. Occluded Player Rim Readability Outline (when behind tall faded buildings)
    if (this.playerOccluded && p.alive && !p.indoors) {
      const pi = proj.worldToIso(p.x, p.y, p.z);
      ctx.save();
      ctx.strokeStyle = "rgba(184, 163, 82, 0.55)";
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.ellipse(pi.x, pi.y - 16, 12, 18, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 9. Warm Sodium Street Lamp Glow Pools (skips broken lamps -> dark cover!)
    if (!this.blackout) {
      for (let i = 0; i < this.lamps.length; i++) {
        const l = this.lamps[i];
        if (l.broken) continue;
        const lp = proj.worldToIso(l.x, l.y, 0.05);
        if (lp.x < bounds.minX - 160 || lp.x > bounds.maxX + 160 || lp.y < bounds.minY - 120 || lp.y > bounds.maxY + 120) continue;
        ctx.save();
        ctx.translate(lp.x, lp.y);
        ctx.scale(1, 0.52);
        const g = ctx.createRadialGradient(0, 0, 6, 0, 0, 145);
        g.addColorStop(0, "rgba(198, 174, 92, 0.20)");
        g.addColorStop(1, "rgba(198, 174, 92, 0)");
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(0, 0, 145, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
    }

    ctx.restore();

    // 10. Screen-Space Day/Night Darkness + Vignette + Batched Rain/Ground Mist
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
      if (this.settings.data.rainReflections) {
        const mistY = H * 0.78;
        const mist = ctx.createLinearGradient(0, mistY, 0, H);
        mist.addColorStop(0, "rgba(52, 62, 68, 0)");
        mist.addColorStop(1, "rgba(42, 50, 56, 0.18)");
        ctx.fillStyle = mist;
        ctx.fillRect(0, mistY, W, H - mistY);
      }
    } else if (this.weather === "Туман") {
      ctx.fillStyle = "rgba(88, 98, 96, 0.20)";
      ctx.fillRect(0, 0, W, H);
    }
  }

  // Depth-Sorted Always-Visible Enemy Hitbar (Colorblind-Aware + Damage Trail + Stun Finisher Hint)
  drawOverheadBar(ctx, e) {
    const p = this.iso.worldToIso(e.x, e.y, e.z);
    const S = EnemyBrain.STATES;
    const pal = this.settings.getPalette();
    const isAlert = e.brain.state === S.CHASE || e.brain.state === S.COMBAT;
    const isSusp = [S.SUSPICIOUS, S.INVESTIGATE, S.SEARCH].includes(e.brain.state);
    const barY = p.y - (e.brain.faction.id === "RAVEN_DRONE" ? 26 : 45);

    const bw = 38, bh = 5;
    const bx = p.x - bw * 0.5;
    const ratio = clamp(e.hp / e.maxHp, 0, 1);
    const trailRatio = clamp((e.displayHp ?? e.hp) / e.maxHp, ratio, 1);

    ctx.fillStyle = "rgba(10, 12, 15, 0.90)";
    ctx.fillRect(bx - 1, barY - 1, bw + 2, bh + 2);
    ctx.strokeStyle = isAlert ? pal.alert : "rgba(74, 80, 86, 0.85)";
    ctx.lineWidth = 1;
    ctx.strokeRect(bx - 1, barY - 1, bw + 2, bh + 2);

    if (trailRatio > ratio + 0.005) {
      ctx.fillStyle = pal.hpTrail;
      ctx.fillRect(bx, barY, bw * trailRatio, bh);
    }

    ctx.fillStyle = ratio > 0.55 ? pal.hpHigh : ratio > 0.28 ? pal.hpMid : pal.hpLow;
    ctx.fillRect(bx, barY, bw * ratio, bh);

    const hpText = `${Math.ceil(e.hp)}/${e.maxHp}`;
    ctx.font = "bold 9px sans-serif";
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(8, 10, 13, 0.9)";
    ctx.fillText(hpText, p.x + 1, barY - 3);
    ctx.fillStyle = "#d4d0c5";
    ctx.fillText(hpText, p.x, barY - 4);

    if (e.stunTimer > 0) {
      const closeFin = dist(this.player.x, this.player.y, e.x, e.y) < 70;
      ctx.fillStyle = "#e2cb74";
      ctx.font = "bold 10px sans-serif";
      ctx.fillText(closeFin ? "★ [E] ДОБИТЬ" : "★", p.x, barY - 14);
    } else if (isAlert) {
      ctx.fillStyle = pal.alert;
      ctx.font = "bold 12px sans-serif";
      ctx.fillText("!", p.x, barY - 14);
    } else if (isSusp) {
      ctx.fillStyle = pal.susp;
      ctx.font = "bold 11px sans-serif";
      ctx.fillText("?", p.x, barY - 14);
    }
  }

  drawPlayerOverheadBar(ctx, p) {
    const pos = this.iso.worldToIso(p.x, p.y, p.z);
    const bw = 34, bh = 4;
    const ratio = clamp(p.stats.health / 100, 0, 1);
    const y = pos.y - 44;
    const pal = this.settings.getPalette();
    ctx.fillStyle = "rgba(10, 12, 15, 0.86)";
    ctx.fillRect(pos.x - bw * 0.5 - 1, y - 1, bw + 2, bh + 2);
    ctx.fillStyle = ratio > 0.45 ? pal.stealth : pal.alert;
    ctx.fillRect(pos.x - bw * 0.5, y, bw * ratio, bh);
  }

  // Isometric Diamond Minimap (with Pulsing AI Search Zones & Colorblind Palette)
  renderMinimap() {
    const ctx = this.miniCtx;
    const W = this.miniCanvas.width, H = this.miniCanvas.height;
    const pal = this.settings.getPalette();
    ctx.fillStyle = "#0e1013";
    ctx.fillRect(0, 0, W, H);

    const minIsoX = -this.worldH;
    const spanX = this.worldW + this.worldH;
    const spanY = (this.worldW + this.worldH) * 0.5;
    const pad = 7;
    const scale = Math.min((W - pad * 2) / spanX, (H - pad * 2) / spanY);
    const offX = (W - spanX * scale) * 0.5 - minIsoX * scale;
    const offY = (H - spanY * scale) * 0.5;

    const toMini = (wx, wy) => {
      const iso = this.iso.worldToIso(wx, wy, 0);
      return { x: offX + iso.x * scale, y: offY + iso.y * scale };
    };

    // 1. Isometric District Diamonds
    for (const d of this.db.districts) {
      const r = d.rect;
      const n = toMini(r.x, r.y);
      const e = toMini(r.x + r.w, r.y);
      const s = toMini(r.x + r.w, r.y + r.h);
      const w = toMini(r.x, r.y + r.h);
      ctx.fillStyle = d.ground;
      ctx.beginPath();
      ctx.moveTo(n.x, n.y); ctx.lineTo(e.x, e.y); ctx.lineTo(s.x, s.y); ctx.lineTo(w.x, w.y);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#3b4046";
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }

    // 2. Active AI Search Zones on Minimap (pulsing dashed circles)
    if (this.searchZones.length > 0) {
      const pulse = 0.75 + Math.sin(performance.now() * 0.008) * 0.25;
      ctx.save();
      ctx.strokeStyle = pal.searchZone;
      ctx.fillStyle = "rgba(212, 190, 104, 0.14)";
      ctx.lineWidth = 1.1;
      ctx.setLineDash([2, 2]);
      for (const z of this.searchZones) {
        const zp = toMini(z.x, z.y);
        const rr = Math.max(4.5, z.radius * scale * 1.45 * pulse);
        ctx.beginPath();
        ctx.ellipse(zp.x, zp.y, rr, rr * 0.55, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    // 3. Elevated Terraces & POIs
    ctx.fillStyle = "rgba(140, 148, 155, 0.35)";
    for (const el of this.allElevatedZones) {
      const pt = toMini(el.x + el.w * 0.5, el.y + el.h * 0.5);
      ctx.fillRect(pt.x - 1.5, pt.y - 1, 3, 2);
    }
    for (const sh of this.safehouses) { const pt = toMini(sh.x, sh.y); ctx.fillStyle = "#4e7a56"; ctx.fillRect(pt.x - 2, pt.y - 2, 4, 4); }
    for (const v of this.vendors) { const pt = toMini(v.x, v.y); ctx.fillStyle = "#b8a352"; ctx.beginPath(); ctx.arc(pt.x, pt.y, 2.3, 0, Math.PI * 2); ctx.fill(); }
    for (const t of this.terminals) { const pt = toMini(t.x, t.y); ctx.fillStyle = "#5a82a8"; ctx.fillRect(pt.x - 2, pt.y - 2, 4, 4); }

    // 4. Radar Enemies & Cameras
    const radarR = 480 + this.player.equipment.getStatSum("radar_range_bonus");
    for (const e of this.enemies) {
      if (!e.alive) continue;
      if (dist(this.player.x, this.player.y, e.x, e.y) <= radarR) {
        const pt = toMini(e.x, e.y);
        ctx.fillStyle = pal.enemyDot;
        ctx.beginPath(); ctx.arc(pt.x, pt.y, 2.1, 0, Math.PI * 2); ctx.fill();
      }
    }
    if (this.player.inventory.hasItem("elec_scanner", 1)) {
      for (const c of this.cameras) {
        if (!c.disabled) { const pt = toMini(c.x, c.y); ctx.fillStyle = "#b8a352"; ctx.fillRect(pt.x - 1.2, pt.y - 1.2, 2.4, 2.4); }
      }
    }

    // 5. Player Active Route on Isometric Minimap
    if (this.player.navPath && this.player.navPath.length > this.player.navIdx) {
      ctx.strokeStyle = "rgba(184, 163, 82, 0.7)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      const ps = toMini(this.player.x, this.player.y);
      ctx.moveTo(ps.x, ps.y);
      for (let i = this.player.navIdx; i < this.player.navPath.length; i++) {
        const pt = toMini(this.player.navPath[i].x, this.player.navPath[i].y);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
    }

    // 6. Live Isometric Camera Viewport Frame
    const cb = this.isoCamera.getIsoBounds(0);
    ctx.strokeStyle = "rgba(184, 163, 82, 0.45)";
    ctx.lineWidth = 1;
    ctx.strokeRect(
      offX + cb.minX * scale,
      offY + cb.minY * scale,
      (cb.maxX - cb.minX) * scale,
      (cb.maxY - cb.minY) * scale
    );

    // 7. Player Marker + Iso Aim Direction Tick
    const pp = toMini(this.player.x, this.player.y);
    const isoAim = this.iso.worldAngleToIsoAngle(this.player.angle);
    ctx.strokeStyle = "#b8a352";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(pp.x, pp.y);
    ctx.lineTo(pp.x + Math.cos(isoAim) * 7, pp.y + Math.sin(isoAim) * 7);
    ctx.stroke();
    ctx.fillStyle = "#ece7da";
    ctx.beginPath(); ctx.arc(pp.x, pp.y, 2.8, 0, Math.PI * 2); ctx.fill();

    // 8. Isometric Compass Label
    ctx.fillStyle = "#7a8086";
    ctx.font = "bold 9px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("ISO 2:1 · N↗", 5, 11);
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

    const muteBtn = document.getElementById("btn-mute-hud");
    if (muteBtn) muteBtn.textContent = this.settings.data.muted ? "🔇" : "🔊";

    const badge = document.getElementById("stealth-badge");
    const pal = this.settings.getPalette();
    badge.textContent = p.blockTimer > 0 ? "БЛОК!" : p.indoors ? "ВНУТРИ" : p.inShadow ? "В ТЕНИ" : p.isCrouching ? "СКРЫТНО" : p.isSprinting ? "ШУМ!" : "ОТКРЫТ";
    badge.style.color = p.blockTimer > 0 ? "#8fb3d4" : (p.inShadow || p.indoors) ? pal.stealth : p.isSprinting ? pal.alert : "#8a8f94";

    const d = this.getDistrictAt(p.x, p.y);
    document.getElementById("district-name").textContent = `${d.name} (Оп.${d.danger})`;
    document.getElementById("time-weather").textContent = `${this.getTimeString()} · ${this.weather}`;
    const telEl = document.getElementById("iso-telemetry");
    if (telEl) {
      const zLabel = p.indoors ? "Интерьер (тихо)" : p.z > 0.75 ? "Возвыш. (Z1)" : p.z > 0.08 ? "Лестница" : "Земля (Z0)";
      const surfTag = p.currentSurface === "puddle" ? " · Лужа" : p.currentSurface === "glass" ? " · Стекло!" : p.currentSurface === "metal" ? " · Металл" : "";
      telEl.textContent = `${zLabel}${surfTag} · ${this.isoCamera.zoom.toFixed(1)}x · ${Math.round(this.fpsSmoothed)} FPS`;
    }
    const meleeEl = document.getElementById("melee-status");
    if (meleeEl) {
      const w = p.equipment.getActiveMeleeWeapon(p.inventory);
      const dmg = Math.round(w.damage + (p.skills.getLevel("Athletics") - 1) * 2.5);
      const durTxt = w.inst ? ` · ${w.durability}%` : "";
      const comboTxt = p.comboStep > 0 ? ` · КОМБО x${p.comboStep}` : "";
      const mk = SettingsManager.formatCode(this.settings.getBind("melee"));
      meleeEl.textContent = `[${mk}] ${w.name} (${dmg} ур.${durTxt})${comboTxt}`;
      meleeEl.style.color = w.broken ? "#e0603c" : (w.inst && w.durability < 25) ? "#d97a42" : "#c8a84b";
    }
    const throwEl = document.getElementById("throw-status");
    if (throwEl) {
      const th = this.getActiveThrowableSlot();
      const tr = this.getActiveTrapSlot();
      const qk = SettingsManager.formatCode(this.settings.getBind("throwItem"));
      const gk = SettingsManager.formatCode(this.settings.getBind("trap"));
      const thTxt = th ? `${th.item.data.name} x${th.item.quantity}` : "—";
      const trTxt = tr ? `${tr.item.data.name} x${tr.item.quantity}` : "—";
      throwEl.textContent = `[${qk}] ${thTxt} · [${gk}] ${trTxt}`;
    }
    document.getElementById("event-status").textContent = this.activeEvent ? `Событие: ${this.activeEvent.title}` : "";

    const w = this.wanted;
    document.getElementById("wanted-stars").textContent = "★".repeat(w.wantedLevel) + "☆".repeat(5 - w.wantedLevel);
    document.getElementById("wanted-desc").textContent = `Ур. ${w.wantedLevel} (${Math.round(w.heat)}) · ${w.getLevelTitle()}`;

    const tr = this.missions.getTracked();
    document.getElementById("mission-tracker").textContent = tr ? `Цель: ${tr.title} (${tr.progress}/${tr.required_count})` : "Нет активной цели.";

    const promptEl = document.getElementById("interact-prompt");
    if (p.nearestInteractable) {
      const { obj, type } = p.nearestInteractable;
      const ek = SettingsManager.formatCode(this.settings.getBind("interact"));
      let txt = obj.getPrompt ? obj.getPrompt() : "";
      if (type === "finisher") txt = `[${ek}] ТИХОЕ ДОБИВАНИЕ: ${obj.brain.faction.ru}`;
      else if (type === "hide_body") txt = `[${ek}] Спрятать тело в «${obj.name}»`;
      else if (type === "drop_body") txt = `[${ek}] Опустить тело (поднесите к контейнеру, чтобы спрятать)`;
      else if (type === "body") txt = `[${ek}] Перетащить тело (${obj.brain.faction.ru})`;
      else if (type === "terminal") {
        const reqMoney = this.factions.get("smugglers") >= 40 ? 500 : 1000;
        txt = obj.mode === "port_escape" ? `[${ek}] Порт: Сбежать из страны (Подд.док. + ${reqMoney}$)` :
          obj.mode === "fake_death_clinic" ? `[${ek}] Клиника: Инсценировать смерть (Комплект)` :
          obj.mode === "surrender_deal" ? `[${ek}] Участок: Сдаться / Сделка со следствием` :
            obj.hacked ? `${obj.name} (взломан)` : `[${ek}] Взломать: ${obj.name}`;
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
    this.rebindAction = null;
    document.getElementById("modal-backdrop").classList.remove("open");
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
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

      const cats = ["All", "Weapon", "Throwable", "Trap", "Food", "Drink", "Medicine", "Clothes", "Documents", "Electronics", "Tools", "Valuables", "Evidence"];
      const filtered = inv.getFilteredSlots(this.invFilter, this.invSearch);
      const activeW = eq.equipped.Weapon || (eq.equipped.Tool && eq.equipped.Tool.data.modifiers.melee_damage ? eq.equipped.Tool : null);
      const canRepair = activeW && (activeW.durability ?? 100) < 100;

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
            ${filtered.length ? filtered.map(sl => {
              const cat = sl.item.data.category;
              const actLbl = sl.item.data.isEquippable() ? "Надеть" : cat === "Throwable" ? "Бросить" : cat === "Trap" ? "Поставить" : "Исп.";
              const durLbl = sl.item.data.modifiers?.melee_damage ? ` · Прочн. ${Math.round(sl.item.durability ?? 100)}%` : "";
              return `<div class="item-row">
                <div class="item-info">
                  <div class="item-name" style="color:${sl.item.data.getRarityColor()}">[${sl.index + 1}] ${sl.item.data.name} x${sl.item.quantity}${durLbl}</div>
                  <div class="item-desc">${sl.item.data.description} (${sl.item.getTotalWeight().toFixed(1)}кг · ${sl.item.data.price}$)</div>
                </div>
                <div class="row-actions">
                  <button class="btn btn-accent" onclick="window.game.useInventorySlot(${sl.index})">${actLbl}</button>
                  ${cont ? `<button class="btn" onclick="window.game.transferToContainer(${sl.index})">→</button>` : ""}
                  <button class="btn btn-danger" onclick="window.game.dropSlot(${sl.index})">×</button>
                </div>
              </div>`;
            }).join("") : `<div class="item-desc">Нет предметов по фильтру.</div>`}
          </div>
          <div class="list-box">
            <div class="section-heading" style="display:flex;justify-content:space-between;align-items:center;">
              <span>Экипировка (${eq.getActiveDisguise()})</span>
              ${canRepair ? `<button class="btn btn-accent" onclick="window.game.repairEquippedWeapon()">Починить оружие</button>` : ""}
            </div>
            ${EquipmentComponent.SLOTS.map(sn => {
              const it = eq.equipped[sn];
              const dur = (it && it.data.modifiers?.melee_damage) ? ` (${Math.round(it.durability ?? 100)}%)` : "";
              return `<div class="item-row">
                <div class="item-info">
                  <div class="item-name">${EquipmentComponent.LABELS[sn]}: <span style="color:${it ? it.data.getRarityColor() : "#6f7479"}">${it ? it.data.name + dur : "—"}</span></div>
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
      const repMult = this.factions.getMarketDiscountMult();
      const crime = this.activeEvent?.id === "crime_spike";
      const discPct = Math.round((1 - repMult) * 100);
      titleEl.textContent = `ЧЁРНЫЙ РЫНОК — ${v.name} · Наличные: ${p.money}$ (Контрабандисты: ${discPct >= 0 ? "-" + discPct : "+" + Math.abs(discPct)}%)`;
      const allBuy = [...v.stockIds, ...v.rareOrderIds];
      body.innerHTML = `
        <div class="toolbar">
          <button class="btn btn-accent" onclick="window.game.factionAction('bribe_precinct')">Подкупить отдел (120$: -Розыск, +Реп. Отдела)</button>
          <button class="btn" onclick="window.game.factionAction('donate_underground')">Передать 80$ Подполью (+Реп. Подполья)</button>
        </div>
        <div class="grid-2">
          <div class="list-box">
            <div class="section-heading">Купить / Заказать редкое</div>
            ${allBuy.map(id => {
              const it = this.db.items.get(id);
              if (!it) return "";
              const price = v.getBuyPrice(it, mult, pers, crime, repMult);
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
          <button class="btn" onclick="window.game.repairEquippedWeapon()">Починить экипированное оружие</button>
          <button class="btn" onclick="window.game.fortifySafehouse()">Укрепить тайник (нужен Набор тайника)</button>
        </div>`;

    } else if (this.activeModal === "missions") {
      const tab = this.missionsTab || "quests";
      titleEl.textContent = `ЗАДАНИЯ, ДЕРЕВО НАВЫКОВ (ОЧКОВ: ${this.skillTree.points}) И ФРАКЦИИ`;
      const tabsHtml = `
        <div class="modal-tabs">
          <button class="tab-btn ${tab === "quests" ? "active" : ""}" onclick="window.game.missionsTab='quests'; window.game.renderModal();">Задания и Навыки</button>
          <button class="tab-btn ${tab === "tree" ? "active" : ""}" onclick="window.game.missionsTab='tree'; window.game.renderModal();">Дерево навыков (${this.skillTree.points} SP)</button>
          <button class="tab-btn ${tab === "factions" ? "active" : ""}" onclick="window.game.missionsTab='factions'; window.game.renderModal();">Фракции и Репутация</button>
        </div>`;

      if (tab === "tree") {
        body.innerHTML = tabsHtml + `
          <div class="item-desc" style="margin-bottom:8px;">Свободных очков навыков (SP): <b style="color:#d4be68;">${this.skillTree.points}</b> · Очки начисляются за повышение уровня любого навыка.</div>
          <div class="skill-tree-grid">
            ${SkillTreeManager.BRANCHES.map(b => `
              <div class="branch-col">
                <div class="branch-head" style="color:${b.color}">${b.name}<div style="font-size:10px;color:#8a8f94;font-weight:400;letter-spacing:0;">${b.subtitle}</div></div>
                ${b.perks.map(pk => {
                  const has = this.skillTree.has(pk.id);
                  const can = this.skillTree.canUnlock(pk);
                  return `<div class="perk-card ${has ? "unlocked" : ""}">
                    <div class="perk-name">${pk.tier}. ${pk.name} ${has ? "✓" : ""}</div>
                    <div class="perk-desc">${pk.desc}</div>
                    ${has ? `<span style="font-size:11px;color:#d4be68;font-weight:600;">ИЗУЧЕНО</span>`
                      : `<button class="btn btn-accent" ${can ? "" : "disabled"} onclick="window.game.unlockPerk('${pk.id}')">Изучить (1 SP)</button>`}
                  </div>`;
                }).join("")}
              </div>`).join("")}
          </div>`;
      } else if (tab === "factions") {
        body.innerHTML = tabsHtml + `
          <div class="list-box" style="display:flex;flex-direction:column;gap:10px;">
            ${FactionReputationManager.FACTIONS.map(f => {
              const val = this.factions.get(f.id);
              const pct = clamp((val + 100) / 2, 0, 100);
              const col = val >= 20 ? "#5e8f6b" : val <= -20 ? "#b5422a" : "#b8a352";
              return `<div class="item-row" style="flex-direction:column;align-items:stretch;gap:4px;">
                <div style="display:flex;justify-content:space-between;">
                  <div class="item-name">${f.name} · <span style="color:${col}">${this.factions.getStandingLabel(val)} (${val > 0 ? "+" : ""}${val})</span></div>
                </div>
                <div class="item-desc">${f.desc}</div>
                <div class="rep-bar-bg"><div class="rep-bar-fill" style="width:${pct}%;background:${col};"></div></div>
              </div>`;
            }).join("")}
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;">
              <button class="btn btn-accent" onclick="window.game.factionAction('bribe_precinct')">Подкуп отдела (120$: -30 Розыск, +18 Отдел)</button>
              <button class="btn" onclick="window.game.factionAction('blackmail_precinct')">Шантаж уликой (1 Улика: -45 Розыск, +25 Отдел)</button>
              <button class="btn" onclick="window.game.factionAction('donate_underground')">Поддержать Подполье (80$: +18 Подполье)</button>
            </div>
          </div>`;
      } else {
        body.innerHTML = tabsHtml + `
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
            <strong>6 концовок игры:</strong><br/>
            1) <b>Доказать невиновность:</b> соберите 3 улики и взломайте терминал.<br/>
            2) <b>Сбежать из страны:</b> Поддельные документы + 1000$ (или 500$ при союзе с Контрабандистами) на причале в Порту.<br/>
            3) <b>Уничтожить слежку:</b> отключите 5 камер + взломайте 1 терминал.<br/>
            4) <b>Лидер Сопротивления:</b> взломайте 3 терминала (или 2 при репутации Подполья +50).<br/>
            5) <b>Инсценировать смерть:</b> Комплект инсценировки в подпольной клинике Трущоб.<br/>
            6) <b>Сделка со следствием / Сдача:</b> терминал «Участок» в Центре города (с уликой или репутацией Отдела +25).
          </div>`;
      }

    } else if (this.activeModal === "pause") {
      titleEl.textContent = this.inMainMenu ? "СОХРАНЕНИЯ И ПЕРЕНОС (JSON)" : "ПАУЗА — СОХРАНЕНИЯ";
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
                <button class="btn" ${meta ? "" : "disabled"} onclick="window.game.loadSlot('${s}')">Загрузить</button>
              </div>
            </div>`;
          }).join("")}
          <div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap;border-top:1px solid #2a2e34;padding-top:8px;">
            <button class="btn" onclick="window.game.saveManager.exportJSON(window.game, true)">⬇ Экспорт в JSON-файл</button>
            <button class="btn" onclick="document.getElementById('save-import-input').click()">⬆ Импорт из JSON-файла</button>
            <button class="btn" onclick="window.game.openModal('settings')">⚙ Настройки</button>
          </div>
          <div style="display:flex;gap:8px;margin-top:4px;flex-wrap:wrap;">
            <button class="btn btn-accent" onclick="window.game.closeModal()">${this.inMainMenu ? "Назад в меню" : "Продолжить"}</button>
            ${!this.inMainMenu ? `<button class="btn" onclick="window.game.returnToMainMenu()">В главное меню</button>` : ""}
            <button class="btn btn-danger" onclick="window.game.hasStartedRun = true; window.game.startNewGame();">Начать новую игру</button>
          </div>
        </div>`;

    } else if (this.activeModal === "settings" || this.activeModal === "controls") {
      const tab = this.settingsTab || "general";
      const s = this.settings.data;
      titleEl.textContent = "НАСТРОЙКИ, УПРАВЛЕНИЕ И РЕКОРДЫ";
      const tabsHtml = `
        <div class="modal-tabs">
          <button class="tab-btn ${tab === "general" ? "active" : ""}" onclick="window.game.settingsTab='general'; window.game.renderModal();">Звук и Графика</button>
          <button class="tab-btn ${tab === "keys" ? "active" : ""}" onclick="window.game.settingsTab='keys'; window.game.renderModal();">Клавиши и Геймпад</button>
          <button class="tab-btn ${tab === "guide" ? "active" : ""}" onclick="window.game.settingsTab='guide'; window.game.renderModal();">Справка</button>
          <button class="tab-btn ${tab === "records" ? "active" : ""}" onclick="window.game.settingsTab='records'; window.game.renderModal();">Рекорды и Статистика</button>
        </div>`;

      if (tab === "general") {
        body.innerHTML = tabsHtml + `
          <div style="display:flex;flex-direction:column;gap:7px;">
            <div class="setting-row"><span>Общая громкость (${Math.round(s.masterVol * 100)}%)</span><input id="set-master" type="range" min="0" max="1" step="0.05" value="${s.masterVol}" /></div>
            <div class="setting-row"><span>Громкость эффектов SFX (${Math.round(s.sfxVol * 100)}%)</span><input id="set-sfx" type="range" min="0" max="1" step="0.05" value="${s.sfxVol}" /></div>
            <div class="setting-row"><span>Атмосфера дождя и музыка (${Math.round(s.ambientVol * 100)}%)</span><input id="set-amb" type="range" min="0" max="1" step="0.05" value="${s.ambientVol}" /></div>
            <div class="setting-row"><span>Без звука (Mute)</span><input id="set-mute" type="checkbox" ${s.muted ? "checked" : ""} /></div>
            <div class="setting-row"><span>Чувствительность зума (${s.zoomSensitivity.toFixed(1)}x)</span><input id="set-zoom" type="range" min="0.5" max="2.0" step="0.1" value="${s.zoomSensitivity}" /></div>
            <div class="setting-row"><span>Тряска камеры при ударах</span><input id="set-shake" type="checkbox" ${s.screenShake ? "checked" : ""} /></div>
            <div class="setting-row"><span>Динамические тени зданий от времени суток</span><input id="set-shadows" type="checkbox" ${s.dynamicShadows ? "checked" : ""} /></div>
            <div class="setting-row"><span>Отражения в лужах и туман у земли</span><input id="set-rainfx" type="checkbox" ${s.rainReflections ? "checked" : ""} /></div>
            <div class="setting-row">
              <span>Режим для дальтоников / Контраст</span>
              <select id="set-cb">
                <option value="none" ${s.colorblindMode === "none" ? "selected" : ""}>Стандарт (Dark Urban Realism)</option>
                <option value="protanopia" ${s.colorblindMode === "protanopia" ? "selected" : ""}>Протанопия (синий/жёлтый)</option>
                <option value="deuteranopia" ${s.colorblindMode === "deuteranopia" ? "selected" : ""}>Дейтеранопия (синий/янтарь)</option>
                <option value="high_contrast" ${s.colorblindMode === "high_contrast" ? "selected" : ""}>Высокий контраст</option>
              </select>
            </div>
            <div class="setting-row">
              <span>Сенсорный джойстик (Мобильный режим)</span>
              <select id="set-touch">
                <option value="auto" ${s.touchControls === "auto" ? "selected" : ""}>Авто (на тач-экранах)</option>
                <option value="on" ${s.touchControls === "on" ? "selected" : ""}>Всегда ВКЛ</option>
                <option value="off" ${s.touchControls === "off" ? "selected" : ""}>ВЫКЛ</option>
              </select>
            </div>
            <div style="display:flex;gap:8px;margin-top:4px;flex-wrap:wrap;">
              <button class="btn btn-accent" onclick="window.game.tutorial.start(true); window.game.closeModal();">Повторить обучение (туториал)</button>
            </div>
          </div>`;
        const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.oninput = fn; };
        bind("set-master", e => { s.masterVol = Number(e.target.value); this.settings.save(); this.audio.applyVolumes(); this.renderModal(); });
        bind("set-sfx", e => { s.sfxVol = Number(e.target.value); this.settings.save(); this.audio.applyVolumes(); this.renderModal(); });
        bind("set-amb", e => { s.ambientVol = Number(e.target.value); this.settings.save(); this.audio.applyVolumes(); this.renderModal(); });
        bind("set-mute", e => { s.muted = e.target.checked; this.settings.save(); this.audio.applyVolumes(); this.updateHUD(); });
        bind("set-zoom", e => { s.zoomSensitivity = Number(e.target.value); this.settings.save(); this.renderModal(); });
        bind("set-shake", e => { s.screenShake = e.target.checked; this.settings.save(); });
        bind("set-shadows", e => { s.dynamicShadows = e.target.checked; this.settings.save(); });
        bind("set-rainfx", e => { s.rainReflections = e.target.checked; this.settings.save(); });
        document.getElementById("set-cb").onchange = e => { s.colorblindMode = e.target.value; this.settings.save(); this.updateHUD(); };
        document.getElementById("set-touch").onchange = e => { s.touchControls = e.target.value; this.settings.save(); this.syncTouchVisibility(); };

      } else if (tab === "keys") {
        body.innerHTML = tabsHtml + `
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${Object.entries(SettingsManager.BIND_LABELS).map(([act, lbl]) => {
              const listening = this.rebindAction === act;
              return `<div class="setting-row">
                <span>${lbl}</span>
                <button class="btn rebind-btn ${listening ? "listening" : ""}" onclick="window.game.rebindAction='${act}'; window.game.renderModal();">
                  ${listening ? "Нажмите клавишу..." : SettingsManager.formatCode(this.settings.getBind(act))}
                </button>
              </div>`;
            }).join("")}
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;">
              <span class="item-desc">Геймпад: ${this.gamepad.connected ? "Подключён ✓ (Стики, X/RT — удар, B/LT — блок, RB — бросок, A — E, Y — ловушка)" : "Не подключён (поддерживается стандартный XInput/DualSense)"}</span>
              <button class="btn btn-danger" onclick="window.game.settings.resetBinds(); window.game.renderModal();">Сбросить по умолчанию</button>
            </div>
          </div>`;

      } else if (tab === "records") {
        const rs = this.runStats.stats;
        const recs = this.runStats.getRecords();
        body.innerHTML = tabsHtml + `
          <div class="section-heading">Текущий забег</div>
          <div class="stats-grid">
            <div class="stat-tile"><div class="stat-tile-v">${rs.kills}</div><div class="stat-tile-l">Нейтрализовано</div></div>
            <div class="stat-tile"><div class="stat-tile-v">${rs.stealthFinishers}</div><div class="stat-tile-l">Скрытных добиваний</div></div>
            <div class="stat-tile"><div class="stat-tile-v">${rs.parries}</div><div class="stat-tile-l">Парирований</div></div>
            <div class="stat-tile"><div class="stat-tile-v">${rs.bodiesHidden}</div><div class="stat-tile-l">Спрятано тел</div></div>
            <div class="stat-tile"><div class="stat-tile-v">${rs.lampsSmashed}</div><div class="stat-tile-l">Разбито фонарей</div></div>
            <div class="stat-tile"><div class="stat-tile-v">${RunStatsManager.formatDuration(rs.elapsedSec)}</div><div class="stat-tile-l">Время забега</div></div>
          </div>
          <div class="section-heading" style="margin-top:8px;">Таблица рекордов</div>
          <div class="list-box">
            ${recs.length ? recs.map((r, i) => `
              <div class="item-row">
                <div class="item-info">
                  <div class="item-name">#${i + 1} · ${r.score} очков · <span style="color:${r.won ? "#d4be68" : "#c96f44"}">${r.title}</span></div>
                  <div class="item-desc">${r.date} · День ${r.day} · Время ${RunStatsManager.formatDuration(r.elapsedSec)} · Убийств: ${r.kills}, Добиваний: ${r.stealthFinishers}, Парирований: ${r.parries}</div>
                </div>
              </div>`).join("") : `<div class="item-desc">Завершённых забегов пока нет.</div>`}
          </div>`;
      } else {
        body.innerHTML = tabsHtml + `
          <div class="list-box" style="display:flex;flex-direction:column;gap:6px;">
            <div class="item-row"><div class="item-name">WASD / Стрелки / ПКМ</div><div class="item-desc">8-направленная изометрическая ходьба и автомаршрут A* (включая лестницы и интерьеры зданий)</div></div>
            <div class="item-row"><div class="item-name">Space (Пробел)</div><div class="item-desc">Комбо из 3 ударов в ближнем бою (3-й удар усилен и оглушает). Также разбивает фонари!</div></div>
            <div class="item-row"><div class="item-name">Shift + Space / F</div><div class="item-desc">Блок (-70% урона). При точном тайминге — Контрудар с оглушением и 0 урона!</div></div>
            <div class="item-row"><div class="item-name">Q</div><div class="item-desc">Метание (Бутылка — звон-приманка, Кирпич — оглушение, Нож — тихий урон, Граната — взрыв)</div></div>
            <div class="item-row"><div class="item-name">E</div><div class="item-desc">Тихое добивание оглушённого/невидящего врага · Перетаскивание и прятание тел в ящики · Взлом и обыск</div></div>
            <div class="item-row"><div class="item-name">G</div><div class="item-desc">Установить ловушку (Шумовая банка, Растяжка, Капкан)</div></div>
            <div class="item-row"><div class="item-name">Колесо мыши / + / -</div><div class="item-desc">Плавный зум изометрической камеры</div></div>
            <div class="item-row"><div class="item-name">I · K · J · V · T · Esc</div><div class="item-desc">Инвентарь и ремонт · Крафт · Задания/Дерево навыков/Фракции · Отряд · Пути ИИ · Пауза</div></div>
          </div>`;
      }

    } else if (this.activeModal === "squad") {
      titleEl.textContent = "ОТРЯД ПРЕСЛЕДОВАНИЯ — CANVAS АРТ И ТИПЫ ВРАГОВ";
      body.innerHTML = `
        <canvas id="squad-art-canvas" width="840" height="350" style="width:100%;height:auto;border:1px solid #3e4246;display:block;margin-bottom:10px;"></canvas>
        <div class="win-guide" style="margin-top:0;">
          <b>Базовый отряд:</b> Кабан-штурмовик · Собака-полицейский · Хряк-наёмник · Ворон-дрон · Крыса-информатор · Волк-наёмник.<br/>
          <b>Новые архетипы:</b> <b>Щитовик ОМОН</b> (блокирует 85% урона спереди — бейте в спину, гранатой или 3-м комбо-ударом «Сокрушитель») ·
          <b>Бегун-загонщик</b> (сверхбыстрое преследование) ·
          <b>Снайпер</b> (позиции на платформах с видимым лазерным прицелом) ·
          <b>Командир отряда</b> (вызывает подкрепления по рации — устраняйте первым!).
        </div>`;
      const sc = document.getElementById("squad-art-canvas");
      if (sc) this.drawSquadCanvasModal(sc);

    } else if (this.activeModal === "end") {
      const { won, title, desc, rec } = this.modalContext;
      const rs = this.runStats.stats;
      titleEl.textContent = won ? "ПОБЕДА — ИТОГИ ЗАБЕГА" : "ИГРА ОКОНЧЕНА — ИТОГИ ЗАБЕГА";
      body.innerHTML = `<div class="end-box">
        <div class="end-title" style="color:${won ? "#b8a352" : "#c75030"}">${title}</div>
        <div class="end-desc">${desc}</div>
        <div class="stats-grid">
          <div class="stat-tile"><div class="stat-tile-v">${rec ? rec.score : 0}</div><div class="stat-tile-l">Итоговый счёт</div></div>
          <div class="stat-tile"><div class="stat-tile-v">${RunStatsManager.formatDuration(rs.elapsedSec)}</div><div class="stat-tile-l">Время</div></div>
          <div class="stat-tile"><div class="stat-tile-v">${rs.kills}</div><div class="stat-tile-l">Нейтрализовано</div></div>
          <div class="stat-tile"><div class="stat-tile-v">${rs.stealthFinishers}</div><div class="stat-tile-l">Скрытных добиваний</div></div>
          <div class="stat-tile"><div class="stat-tile-v">${rs.parries}</div><div class="stat-tile-l">Парирований</div></div>
          <div class="stat-tile"><div class="stat-tile-v">${rs.bodiesHidden}</div><div class="stat-tile-l">Спрятано тел</div></div>
        </div>
        <div style="display:flex;gap:8px;justify-content:center;margin-top:10px;">
          <button class="btn btn-accent" onclick="window.game.hasStartedRun=true; window.game.startNewGame();">Начать новую попытку</button>
          <button class="btn" onclick="window.game.returnToMainMenu()">В главное меню</button>
        </div>
      </div>`;
    }
  }

  // =========================================================
  // ISOMETRIC 2:1 8-DIR ANIMATED SPRITE RENDERERS
  // Supports all 5 states: idle, walk, run, attack, death
  // =========================================================
  drawEnemySprite(ctx, e) {
    const f = e.brain.faction;
    const proj = this.iso;
    const groundZ = f.id === "RAVEN_DRONE" ? this.getSurfaceElevation(e.x, e.y) : e.z;
    const pos = proj.worldToIso(e.x, e.y, e.z);
    const isoAngle = proj.worldAngleToIsoAngle(e.angle);
    const facingLeft = Math.cos(isoAngle) < 0;
    const facingBack = Math.sin(isoAngle) < -0.28;

    // Ground contact shadow (altitude-attenuated)
    IsoGeom.drawIsoShadow(ctx, proj, e.x, e.y, groundZ, e.z, f.id === "RAVEN_DRONE" ? 12 : 14, f.id === "RAVEN_DRONE" ? 6 : 6.8);

    ctx.save();
    ctx.translate(pos.x, pos.y);

    // Airborne Raven Drone
    if (f.id === "RAVEN_DRONE") {
      const flap = e.alive ? Math.sin(performance.now() * 0.014 + e.animPhase) * 4 : 0;
      if (!e.alive) {
        ctx.translate(0, e.deathProgress * 38);
        ctx.rotate(e.deathProgress * 2.2);
        ctx.globalAlpha = clamp(1 - e.corpseTimer / 45, 0.25, 1);
      }
      ctx.rotate(isoAngle);
      ctx.fillStyle = e.hitFlashTimer > 0 ? "#c96f44" : "#1a1e24";
      ctx.beginPath();
      ctx.moveTo(-7, 0);
      ctx.lineTo(-3, -16 - flap);
      ctx.lineTo(14, 0);
      ctx.lineTo(-3, 16 + flap);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#0a0c0f"; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.fillStyle = e.alive ? "#d4be68" : "#444";
      ctx.beginPath(); ctx.arc(6, 0, 2.8, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      return;
    }

    // Death animation: blood pool + falling body onto isometric ground
    if (e.animState === "death" || !e.alive) {
      const dp = clamp(e.deathProgress, 0, 1);
      ctx.fillStyle = `rgba(118, 32, 20, ${(0.58 * dp).toFixed(2)})`;
      ctx.beginPath(); ctx.ellipse(0, 1, 16 * dp, 8 * dp, 0, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = clamp(1 - Math.max(0, e.corpseTimer - 28) / 17, 0.2, 1);
      ctx.translate(0, -14 * (1 - dp));
      ctx.rotate((facingLeft ? -1 : 1) * dp * 1.48);
      ctx.scale(1, 1 - dp * 0.25);
    }

    // Compute per-state procedural animation parameters
    let stride = 0, bobY = 0, lean = 0, lungeX = 0, lungeY = 0, recoil = 0;
    if (e.animState === "idle") {
      bobY = Math.sin(e.animPhase) * 0.9;
    } else if (e.animState === "walk") {
      stride = Math.sin(e.animPhase) * 3.0;
      bobY = -Math.abs(Math.sin(e.animPhase)) * 1.6;
    } else if (e.animState === "run") {
      stride = Math.sin(e.animPhase) * 4.8;
      bobY = -Math.abs(Math.sin(e.animPhase)) * 2.8;
      lean = facingLeft ? -0.14 : 0.14;
    } else if (e.animState === "attack") {
      const k = clamp(e.attackAnimTimer / 0.34, 0, 1);
      lungeX = Math.cos(isoAngle) * k * 4.5;
      lungeY = Math.sin(isoAngle) * k * 2.5;
      recoil = k * 3.5;
    }

    // Offset so character feet sit cleanly on isometric origin (0, 0)
    ctx.translate(lungeX, -14 + bobY + lungeY);
    if (lean) ctx.rotate(lean);

    // Draw weapon BEHIND body if aiming away from camera (North/NW/NE)
    const drawWeapon = () => {
      if (!e.alive) return;
      ctx.save();
      ctx.translate(0, -1);
      ctx.rotate(isoAngle);
      ctx.translate(-recoil, 0);
      ctx.fillStyle = "#15181c";
      if (f.id === "POLICE_DOG") {
        ctx.fillRect(6, -1.8, 10.5, 3.2);
      } else if (f.id === "RAT_INFORMANT") {
        ctx.fillStyle = "#2d353d"; ctx.fillRect(6, -1.5, 6, 3);
      } else if (f.id === "RIOT_SHIELD") {
        // Heavy curved ballistic riot shield with armored visor slit
        ctx.fillStyle = "#1f2630";
        ctx.beginPath(); ctx.roundRect(9, -11, 5.5, 22, 2); ctx.fill();
        ctx.strokeStyle = "#596573"; ctx.lineWidth = 1.4; ctx.stroke();
        ctx.fillStyle = "#85a6c2"; ctx.fillRect(10.5, -4, 2.6, 8);
      } else if (f.id === "RUNNER_HOUND") {
        ctx.fillStyle = "#1d2229"; ctx.fillRect(5, -1.6, 15, 3.2); // Baton
      } else if (f.id === "SNIPER_OWL") {
        ctx.fillStyle = "#181d1b"; ctx.fillRect(-4, -2.0, 28, 3.4); // Long sniper rifle
        ctx.fillStyle = "#3a403d"; ctx.fillRect(4, -4.6, 8, 2.4);   // Scope
      } else {
        ctx.fillRect(-3, -2.5, 22, 3.8);
        ctx.fillRect(19, -1.5, 7.5, 2);
        ctx.fillRect(8, 1.3, 3.4, 5.2);
      }
      ctx.restore();
    };

    if (facingBack) drawWeapon();

    ctx.save();
    if (facingLeft) ctx.scale(-1, 1);

    // Animated boots/legs anchored to isometric ground
    ctx.fillStyle = (f.id === "POLICE_DOG" || f.id === "RIOT_SHIELD") ? "#151a24" : f.id === "WOLF_MERCENARY" ? "#14161a" : "#3d3a2b";
    ctx.beginPath();
    ctx.roundRect(-7 + stride, 5, 5.5, 9.5, 2);
    ctx.roundRect(1.5 - stride, 5, 5.5, 9.5, 2);
    ctx.fill();

    if (f.id === "POLICE_DOG") {
      ctx.fillStyle = "#18202c"; ctx.beginPath(); ctx.roundRect(-10, -8, 20, 15, 5); ctx.fill();
      ctx.strokeStyle = "#0b0e14"; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.fillStyle = "#11141b"; ctx.beginPath(); ctx.roundRect(-8, -6, 16, 11.5, 3); ctx.fill();
      if (!facingBack) {
        ctx.fillStyle = "#dce0e6"; ctx.fillRect(-5.5, -3, 6.5, 2);
        ctx.fillStyle = "#b8a352"; ctx.beginPath(); ctx.arc(4, -2, 1.9, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = "#4a3828"; ctx.beginPath(); ctx.ellipse(-6, -13, 3, 5.8, 0.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#7d6247"; ctx.beginPath(); ctx.arc(1, -14, 8.2, 0, Math.PI * 2); ctx.fill();
      if (!facingBack) {
        ctx.fillStyle = "#9c7e5e"; ctx.beginPath(); ctx.ellipse(6, -12, 4.8, 3.8, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = "#141619"; ctx.beginPath(); ctx.arc(9.2, -13, 1.9, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = "#19202b"; ctx.beginPath(); ctx.arc(0, -17.5, 8.2, Math.PI, Math.PI * 2); ctx.fill();
      ctx.fillRect(facingBack ? -8 : 2, -18.5, 8.5, 2.2);
      if (!facingBack) { ctx.fillStyle = "#d4be68"; ctx.beginPath(); ctx.arc(4, -20.5, 1.6, 0, Math.PI * 2); ctx.fill(); }
    } else if (f.id === "RIOT_SHIELD") {
      ctx.fillStyle = "#171d26"; ctx.beginPath(); ctx.roundRect(-12, -8, 24, 16, 5); ctx.fill();
      ctx.strokeStyle = "#3a4554"; ctx.lineWidth = 1.6; ctx.stroke();
      ctx.fillStyle = "#26303d"; ctx.beginPath(); ctx.roundRect(-9, -6, 18, 12, 3); ctx.fill();
      ctx.fillStyle = "#1a2028"; ctx.beginPath(); ctx.arc(0, -15, 9.2, 0, Math.PI * 2); ctx.fill();
      if (!facingBack) { ctx.fillStyle = "#7ea0bd"; ctx.fillRect(1, -17, 7.5, 3.5); }
    } else if (f.id === "RUNNER_HOUND") {
      ctx.fillStyle = "#394234"; ctx.beginPath(); ctx.roundRect(-9, -7, 18, 14, 5); ctx.fill();
      ctx.strokeStyle = "#141712"; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.fillStyle = "#6e5842"; ctx.beginPath(); ctx.arc(1, -14, 7.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#25292d"; ctx.beginPath(); ctx.arc(0, -17, 7.4, Math.PI, Math.PI * 2); ctx.fill();
      if (!facingBack) { ctx.fillStyle = "#d4be68"; ctx.fillRect(5, -18.5, 3.2, 2.4); }
    } else if (f.id === "SNIPER_OWL") {
      ctx.fillStyle = "#2f382e"; ctx.beginPath(); ctx.roundRect(-10, -8, 20, 15, 6); ctx.fill();
      ctx.strokeStyle = "#141814"; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.fillStyle = "#3e483c"; ctx.beginPath(); ctx.arc(0, -14.5, 8.6, 0, Math.PI * 2); ctx.fill(); // Hood
      if (!facingBack) { ctx.fillStyle = "#c95b34"; ctx.beginPath(); ctx.arc(5, -14.5, 2.2, 0, Math.PI * 2); ctx.fill(); }
    } else if (f.id === "SQUAD_COMMANDER") {
      // Tactical radio pack + antenna
      ctx.fillStyle = "#252a30"; ctx.fillRect(-13, -7, 5, 11);
      ctx.strokeStyle = "#8a9298"; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(-11, -7); ctx.lineTo(-11, -24); ctx.stroke();
      ctx.fillStyle = "#272e38"; ctx.beginPath(); ctx.roundRect(-11, -8, 22, 16, 5); ctx.fill();
      ctx.strokeStyle = "#b8a352"; ctx.lineWidth = 1.3; ctx.stroke();
      ctx.fillStyle = "#5c4a38"; ctx.beginPath(); ctx.arc(1, -14, 8.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#1b212b"; ctx.beginPath(); ctx.arc(0, -17.5, 8.6, Math.PI, Math.PI * 2); ctx.fill();
      if (!facingBack) { ctx.fillStyle = "#d4be68"; ctx.fillRect(-5, -18.5, 12, 2); }
    } else if (f.id === "BOAR_ENFORCER" && e.variant !== "hog_goggles") {
      ctx.fillStyle = "#544e3b"; ctx.beginPath(); ctx.roundRect(-12, -8, 24, 16, 6); ctx.fill();
      ctx.strokeStyle = "#141310"; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = "#323828"; ctx.beginPath(); ctx.arc(-7, -2, 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#66573d"; ctx.beginPath(); ctx.roundRect(-9, -6, 18, 12.5, 3); ctx.fill();
      if (!facingBack) {
        ctx.fillStyle = "#453a28"; ctx.fillRect(-6, 0.5, 3.4, 5); ctx.fillRect(-1.5, 0.5, 3.4, 5); ctx.fillRect(3, 0.5, 3.4, 5);
      }
      ctx.fillStyle = "#2b211c"; ctx.beginPath(); ctx.arc(1, -14, 9.2, 0, Math.PI * 2); ctx.fill();
      if (!facingBack) {
        ctx.fillStyle = "#e6decb";
        ctx.beginPath(); ctx.moveTo(7, -10.5); ctx.lineTo(13.5, -15); ctx.lineTo(9, -8.5); ctx.closePath(); ctx.fill();
        ctx.fillStyle = "#b8746a"; ctx.beginPath(); ctx.ellipse(9, -12, 4.4, 3.4, 0, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = "#484b38"; ctx.beginPath(); ctx.arc(0, -17, 9.8, Math.PI, Math.PI * 2.05); ctx.fill();
      if (!facingBack) { ctx.fillStyle = "#1a1d21"; ctx.fillRect(5, -22.5, 3.8, 3.8); }
    } else if (f.id === "BOAR_ENFORCER" && e.variant === "hog_goggles") {
      ctx.fillStyle = "#524e3a"; ctx.beginPath(); ctx.roundRect(-12, -8, 24, 16, 6); ctx.fill();
      ctx.strokeStyle = "#141310"; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = "#5e533b"; ctx.beginPath(); ctx.roundRect(-9, -6, 18, 12.5, 3); ctx.fill();
      ctx.fillStyle = "#a86860"; ctx.beginPath(); ctx.moveTo(-5, -18); ctx.lineTo(-11, -22); ctx.lineTo(-7, -14); ctx.closePath(); ctx.fill();
      ctx.fillStyle = "#b5766d"; ctx.beginPath(); ctx.arc(1, -14, 9.2, 0, Math.PI * 2); ctx.fill();
      if (!facingBack) {
        ctx.fillStyle = "#cc8a80"; ctx.beginPath(); ctx.ellipse(9, -12, 4.5, 3.5, 0, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = "#52503a"; ctx.beginPath(); ctx.arc(0, -17.5, 8.8, Math.PI, Math.PI * 2); ctx.fill();
      ctx.fillRect(facingBack ? -8 : 2, -18.5, 8.8, 2.2);
      if (!facingBack) { ctx.fillStyle = "#14171b"; ctx.fillRect(-3, -21.5, 10.5, 3.4); }
    } else if (f.id === "RAT_INFORMANT") {
      ctx.fillStyle = "#4a4538"; ctx.beginPath(); ctx.roundRect(-9, -7, 18, 14, 5); ctx.fill();
      ctx.fillStyle = "#9c7068"; ctx.beginPath(); ctx.arc(-4, -18, 3.6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#6e7276"; ctx.beginPath(); ctx.arc(1, -13, 7.2, 0, Math.PI * 2); ctx.fill();
      if (!facingBack) {
        ctx.beginPath(); ctx.moveTo(4, -16); ctx.lineTo(13, -12); ctx.lineTo(4, -9); ctx.closePath(); ctx.fill();
        ctx.fillStyle = "#2b1614"; ctx.beginPath(); ctx.arc(13, -12, 1.5, 0, Math.PI * 2); ctx.fill();
      }
    } else {
      ctx.fillStyle = "#1a1d22"; ctx.beginPath(); ctx.roundRect(-11, -8, 22, 16, 5); ctx.fill();
      ctx.strokeStyle = "#0b0c0e"; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = "#2b3038"; ctx.beginPath(); ctx.roundRect(-8, -6, 16, 11.5, 3); ctx.fill();
      ctx.fillStyle = "#3f444c";
      ctx.beginPath(); ctx.moveTo(-5, -18); ctx.lineTo(-8, -25); ctx.lineTo(-1, -20); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.arc(1, -14, 8.5, 0, Math.PI * 2); ctx.fill();
      if (!facingBack) {
        ctx.fillRect(4, -14, 7.5, 4.5);
        ctx.fillStyle = "#c95b34"; ctx.fillRect(3, -16.5, 6.5, 2.6);
      }
    }

    // Hit flash tint
    if (e.hitFlashTimer > 0) {
      ctx.fillStyle = "rgba(220, 95, 55, 0.45)";
      ctx.beginPath(); ctx.roundRect(-12, -22, 24, 34, 6); ctx.fill();
    }
    ctx.restore();

    if (!facingBack) drawWeapon();
    ctx.restore();
  }

  drawPlayerSprite(ctx, p) {
    const proj = this.iso;
    const pos = proj.worldToIso(p.x, p.y, p.z);
    const isoAngle = proj.worldAngleToIsoAngle(p.angle);
    const facingLeft = Math.cos(isoAngle) < 0;
    const facingBack = Math.sin(isoAngle) < -0.28;

    const disguiseColors = { courier: "#8f6e32", worker: "#9b4e2b", technician: "#3b5166", guard: "#2f3e4d", police: "#233447", civilian: "#54585c" };
    const bCol = disguiseColors[p.equipment.getActiveDisguise()] || "#54585c";

    // Ground contact shadow
    IsoGeom.drawIsoShadow(ctx, proj, p.x, p.y, p.z, p.z, 12.5, 6);

    ctx.save();
    ctx.translate(pos.x, pos.y);
    ctx.globalAlpha = p.inShadow ? 0.55 : 1.0;

    // Isometric stealth crouch ring flush on ground plane (2:1 ellipse)
    if (p.isCrouching && p.alive) {
      ctx.strokeStyle = "rgba(184, 163, 82, 0.58)";
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.ellipse(0, 0, 19, 9.5, 0, 0, Math.PI * 2); ctx.stroke();
    }

    // Defensive Block / Parry Stance Arc
    if (p.blockTimer > 0 && p.alive) {
      ctx.save();
      ctx.translate(0, -14);
      ctx.strokeStyle = p.parryWindow > 0 ? "rgba(232, 211, 126, 0.92)" : "rgba(143, 179, 212, 0.78)";
      ctx.lineWidth = p.parryWindow > 0 ? 3.2 : 2.2;
      ctx.beginPath();
      ctx.arc(0, 0, 18, isoAngle - 1.0, isoAngle + 1.0);
      ctx.stroke();
      ctx.restore();
    }

    // Death state
    if (!p.alive || p.animState === "death") {
      const dp = clamp(p.deathProgress || 1, 0, 1);
      ctx.fillStyle = "rgba(120, 32, 20, 0.65)";
      ctx.beginPath(); ctx.ellipse(0, 1, 16 * dp, 8 * dp, 0, 0, Math.PI * 2); ctx.fill();
      ctx.translate(0, -13 * (1 - dp));
      ctx.rotate(dp * 1.48);
    }

    let stride = 0, bobY = 0, lean = 0, lungeX = 0, lungeY = 0;
    if (p.animState === "idle") {
      bobY = Math.sin(p.animPhase) * 0.8;
    } else if (p.animState === "walk") {
      stride = Math.sin(p.animPhase) * 2.8;
      bobY = -Math.abs(Math.sin(p.animPhase)) * 1.5;
    } else if (p.animState === "climb") {
      stride = Math.sin(p.animPhase) * 3.8;
      bobY = -Math.abs(Math.sin(p.animPhase)) * 3.4;
      lean = facingLeft ? -0.1 : 0.1;
    } else if (p.animState === "run") {
      stride = Math.sin(p.animPhase) * 4.6;
      bobY = -Math.abs(Math.sin(p.animPhase)) * 2.8;
      lean = facingLeft ? -0.15 : 0.15;
    } else if (p.animState === "block") {
      bobY = 2.2;
      lean = facingLeft ? 0.08 : -0.08;
    } else if (p.animState === "interact") {
      bobY = 2.6 + Math.sin(p.animPhase) * 1.0;
      lean = facingLeft ? -0.14 : 0.14;
    } else if (p.animState === "attack") {
      const k = clamp(p.attackTimer / 0.28, 0, 1);
      lungeX = Math.cos(isoAngle) * k * (p.finisherTimer > 0 ? 8 : 5);
      lungeY = Math.sin(isoAngle) * k * (p.finisherTimer > 0 ? 4 : 2.5);
    }

    const crouchY = p.isCrouching ? 3.5 : 0;
    ctx.translate(lungeX, -13.5 + bobY + crouchY + lungeY);
    if (lean) ctx.rotate(lean);

    ctx.save();
    if (facingLeft) ctx.scale(-1, 1);

    // Boots
    ctx.fillStyle = "#1d2024";
    ctx.beginPath();
    ctx.roundRect(-6 + stride, 5, 5, 8.5, 2);
    ctx.roundRect(1.5 - stride, 5, 5, 8.5, 2);
    ctx.fill();

    // Backpack (drawn behind when facing front, on top when facing back!)
    const drawBackpack = () => {
      if (!p.equipment.equipped.Backpack) return;
      ctx.fillStyle = "#3b372c";
      ctx.beginPath();
      if (facingBack) ctx.roundRect(-7, -7, 14, 13, 3);
      else ctx.roundRect(-12, -7, 6, 12, 2);
      ctx.fill();
      ctx.strokeStyle = "#121417"; ctx.lineWidth = 1; ctx.stroke();
    };

    if (!facingBack) drawBackpack();

    // Jacket / Disguise
    ctx.fillStyle = bCol;
    ctx.beginPath(); ctx.roundRect(-9.5, -8, 19, 14.5, 5); ctx.fill();
    ctx.strokeStyle = "#101215"; ctx.lineWidth = 1.5; ctx.stroke();

    if (facingBack) drawBackpack();

    // Head
    ctx.fillStyle = facingBack ? "#3b3229" : "#c4b097";
    ctx.beginPath(); ctx.arc(1, -13.5, 7.2, 0, Math.PI * 2); ctx.fill();

    // Face Mask (front views)
    if (!facingBack && p.equipment.equipped.Face) {
      ctx.fillStyle = "#1a1d21"; ctx.fillRect(1, -13.5, 7, 4.5);
    }
    // Cap
    if (p.equipment.equipped.Head) {
      ctx.fillStyle = "#23272e"; ctx.beginPath(); ctx.arc(0.5, -16, 7.4, Math.PI, Math.PI * 2); ctx.fill();
      ctx.fillRect(facingBack ? -7 : 2, -17, 8, 2);
    }
    ctx.restore();

    // Equipped Melee Weapon rendered in hand with animated swing arc
    if (p.alive) {
      const weapon = p.equipment.getActiveMeleeWeapon(p.inventory);
      const swinging = p.animState === "attack";
      if (weapon.style !== "fists" || swinging) {
        const swingOff = swinging ? ((p.attackTimer / 0.28) - 0.5) * 2.1 : 0.18;
        ctx.save();
        ctx.translate(0, -1);
        ctx.rotate(isoAngle + swingOff);
        if (weapon.style === "shiv") {
          ctx.fillStyle = "#5c4a35"; ctx.fillRect(4, -1.6, 5, 3.2);
          ctx.fillStyle = "#b8bec4";
          ctx.beginPath(); ctx.moveTo(9, -1.5); ctx.lineTo(18, 0); ctx.lineTo(9, 1.5); ctx.closePath(); ctx.fill();
        } else if (weapon.style === "knife") {
          ctx.fillStyle = "#1c1f24"; ctx.fillRect(4, -1.8, 5.5, 3.6);
          ctx.fillStyle = "#cfd5db";
          ctx.beginPath(); ctx.moveTo(9.5, -1.8); ctx.lineTo(20, -0.4); ctx.lineTo(17, 1.8); ctx.lineTo(9.5, 1.6); ctx.closePath(); ctx.fill();
        } else if (weapon.style === "machete") {
          ctx.fillStyle = "#26231e"; ctx.fillRect(3, -1.8, 6, 3.6);
          ctx.fillStyle = "#aeb4ba";
          ctx.beginPath(); ctx.moveTo(9, -1.8); ctx.lineTo(24, -2.6); ctx.lineTo(26, 0.8); ctx.lineTo(21, 2.2); ctx.lineTo(9, 1.6); ctx.closePath(); ctx.fill();
          ctx.strokeStyle = "#e0e4e8"; ctx.lineWidth = 0.8; ctx.stroke();
        } else if (weapon.style === "pipe") {
          ctx.fillStyle = "#6c7278"; ctx.fillRect(4, -2.0, 19, 4.0);
          ctx.fillStyle = "#91502e"; ctx.fillRect(19, -2.2, 4, 4.4);
          ctx.strokeStyle = "#181b1f"; ctx.lineWidth = 0.9; ctx.strokeRect(4, -2.0, 19, 4.0);
        } else if (weapon.style === "baton") {
          ctx.fillStyle = "#171b22"; ctx.fillRect(4, -1.9, 18, 3.8);
          ctx.fillStyle = "#3a4554"; ctx.fillRect(7, -2.2, 3, 4.4);
        } else if (weapon.style === "crowbar") {
          ctx.fillStyle = "#8a3d20"; ctx.fillRect(4, -1.8, 17, 3.4);
          ctx.fillStyle = "#adb3b8"; ctx.fillRect(19, -3.5, 3.2, 5.2);
        } else {
          // Unarmed punch fist
          ctx.fillStyle = "#c4b097"; ctx.beginPath(); ctx.arc(13, 0, 3.2, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }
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
    const res = this.crafting.craft(r, this.player.inventory, this.player.skills, this.db, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());
    this.audio?.playInteract(res.ok ? "ui" : "fail");
    this.notify(res.reason, res.ok ? "success" : "warning");
    this.missions.checkProgress(this);
    this.renderModal(); this.renderQuickbar();
  }
  buyItem(id) {
    const v = this.modalContext, it = this.db.items.get(id);
    const repMult = this.factions ? this.factions.getMarketDiscountMult() : 1.0;
    const cost = v.getBuyPrice(it, this.wanted.getBlackMarketMultiplier(), this.player.skills.getLevel("Persuasion"), this.activeEvent?.id === "crime_spike", repMult);
    if (this.player.money < cost) {
      this.audio?.playInteract("fail");
      return this.notify(`Недостаточно средств (${cost}$).`, "warning");
    }
    if (!this.player.inventory.addItemById(this.db, id, 1)) {
      this.audio?.playInteract("fail");
      return this.notify("Инвентарь полон!", "warning");
    }
    this.addMoney(-cost);
    this.factions?.add("smugglers", 2);
    this.player.skills.addXp("Persuasion", 12, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());
    this.audio?.playInteract("ui");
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
    this.factions?.add("smugglers", 1);
    this.player.skills.addXp("Persuasion", 10, (m, s) => this.notify(m, s), () => this.onSkillLevelUp());
    this.audio?.playInteract("ui");
    this.notify(`Продано: ${nm} за ${price}$`, "success");
    this.renderModal(); this.renderQuickbar();
  }
  unlockPerk(perkId) {
    const pk = this.skillTree.unlock(perkId);
    if (!pk) {
      this.audio?.playInteract("fail");
      return this.notify("Недостаточно очков навыков (SP) или не открыт предыдущий перк.", "warning");
    }
    this.audio?.playInteract("levelup");
    this.notify(`Изучен навык: ${pk.name}!`, "success");
    this.renderModal(); this.updateHUD();
  }
  factionAction(kind) {
    const p = this.player;
    if (kind === "bribe_precinct") {
      if (p.money < 120) {
        this.audio?.playInteract("fail");
        return this.notify("Нужно 120$ для подкупа продажного отдела.", "warning");
      }
      this.addMoney(-120);
      this.wanted.addHeat(-30, this, false);
      this.factions.add("precinct", 18, (m, s) => this.notify(m, s));
      this.factions.add("underground", -4);
      this.audio?.playInteract("ui");
      this.notify("Отдел получил конверт: розыск снижен (-30), патрули смотрят сквозь пальцы.", "success");
    } else if (kind === "blackmail_precinct") {
      const idx = p.inventory.slots.findIndex(sl => !sl.isEmpty() && sl.item.data.category === "Evidence");
      if (idx < 0) {
        this.audio?.playInteract("fail");
        return this.notify("Нужен предмет категории «Улики» (флешка, компромат, документ).", "warning");
      }
      const evName = p.inventory.slots[idx].item.data.name;
      p.inventory.removeItemAt(idx, 1);
      this.wanted.addHeat(-45, this, false);
      this.factions.add("precinct", 25, (m, s) => this.notify(m, s));
      this.audio?.playInteract("hack");
      this.notify(`Компромат (${evName}) передан капитану: розыск -45, доступ к сделке ближе.`, "success");
    } else if (kind === "donate_underground") {
      if (p.money < 80) {
        this.audio?.playInteract("fail");
        return this.notify("Нужно 80$ для поддержки Подполья.", "warning");
      }
      this.addMoney(-80);
      this.factions.add("underground", 18, (m, s) => this.notify(m, s));
      p.stats.stress = clamp(p.stats.stress - 8, 0, 100);
      this.audio?.playInteract("ui");
      this.notify("Подполье благодарно: бонус ко взлому и доверие сети выросли.", "success");
    }
    this.renderModal(); this.updateHUD(); this.renderQuickbar();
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
    this.audio?.playInteract("ui");
    this.notify("Вы отдохнули 6 ч. в убежище. Энергия восстановлена, розыск снижен.", "success");
    this.renderModal(); this.updateHUD();
  }
  fortifySafehouse() {
    const sh = this.modalContext;
    if (sh.isFortified) return this.notify("Убежище уже укреплено.", "info");
    if (this.player.inventory.removeItemById("tool_stash_kit", 1)) {
      sh.isFortified = true; sh.isCompromised = false;
      this.audio?.playInteract("repair");
      this.notify("Тайник укреплён и защищён от рейдов!", "success");
      this.renderModal();
    } else {
      this.audio?.playInteract("fail");
      this.notify("Нужен Набор тайника (можно скрафтить).", "warning");
    }
  }
}

window.addEventListener("DOMContentLoaded", () => {
  window.game = new WantedGame();
});
