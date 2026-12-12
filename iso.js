"use strict";

// =========================================================
// 1. ISOMETRIC PROJECTION (Classic 2:1, tileWidth=64, tileHeight=32)
//    Camera angles: ~45 deg yaw, ~30-35 deg pitch (arctan(0.5) ≈ 26.57° true 2:1)
// =========================================================
class IsoProjection {
  constructor(tileWidth = 64, tileHeight = 32, tileWorldSize = 32, elevationPx = 24) {
    this.tileWidth = tileWidth;
    this.tileHeight = tileHeight;
    this.halfW = tileWidth * 0.5;
    this.halfH = tileHeight * 0.5;
    this.tileWorldSize = tileWorldSize;
    this.elevationPx = elevationPx;
  }

  /**
   * World (wx, wy, wz) -> Isometric space (isoX, isoY)
   * screenX = (tileX - tileY) * tileWidth / 2
   * screenY = (tileX + tileY) * tileHeight / 2 - wz * elevationPx
   */
  worldToIso(wx, wy, wz = 0, out = null) {
    const tx = wx / this.tileWorldSize;
    const ty = wy / this.tileWorldSize;
    const x = (tx - ty) * this.halfW;
    const y = (tx + ty) * this.halfH - wz * this.elevationPx;
    if (out) { out.x = x; out.y = y; return out; }
    return { x, y };
  }

  /**
   * Inverse projection: Isometric (isoX, isoY) at elevation wz -> World (wx, wy)
   */
  isoToWorld(isoX, isoY, wz = 0, out = null) {
    const sy = isoY + wz * this.elevationPx;
    const a = isoX / this.halfW; // tx - ty
    const b = sy / this.halfH;   // tx + ty
    const x = 0.5 * (a + b) * this.tileWorldSize;
    const y = 0.5 * (b - a) * this.tileWorldSize;
    if (out) { out.x = x; out.y = y; return out; }
    return { x, y };
  }

  /**
   * Convert screen-space 8-way WASD input (sx, sy) in {-1, 0, 1}
   * into normalized world-space movement vector so:
   * - W moves visually UP on screen (-1, -1)
   * - S moves visually DOWN on screen (+1, +1)
   * - D moves visually RIGHT on screen (+1, -1)
   * - A moves visually LEFT on screen (-1, +1)
   * - Diagonals align naturally with the isometric grid axes!
   */
  screenInputToWorldDir(sx, sy) {
    if (sx === 0 && sy === 0) return { x: 0, y: 0 };
    const wx = sx + sy;
    const wy = sy - sx;
    const len = Math.hypot(wx, wy) || 1;
    return { x: wx / len, y: wy / len };
  }

  /**
   * Project a world-space directional angle (radians) into isometric screen angle.
   */
  worldAngleToIsoAngle(worldAngle) {
    const dx = Math.cos(worldAngle);
    const dy = Math.sin(worldAngle);
    const ix = (dx - dy) * this.halfW;
    const iy = (dx + dy) * this.halfH;
    return Math.atan2(iy, ix);
  }

  /**
   * Quantize world angle to 8 isometric facing directions:
   * 0:E, 1:SE, 2:S, 3:SW, 4:W, 5:NW, 6:N, 7:NE (in screen space)
   */
  getIsoDir8(worldAngle) {
    const a = this.worldAngleToIsoAngle(worldAngle);
    const norm = ((a + Math.PI * 2 + Math.PI / 8) % (Math.PI * 2));
    return Math.floor(norm / (Math.PI / 4)) % 8;
  }
}

// =========================================================
// 2. ISOMETRIC CAMERA (Smooth World Follow, Zoom, Shake, Frustum)
// =========================================================
class IsoCamera {
  constructor(projection) {
    this.proj = projection;
    this.wx = 260;
    this.wy = 480;
    this.wz = 0;
    this.isoX = 0;
    this.isoY = 0;
    this.zoom = 1.0;
    this.targetZoom = 1.0;
    this.minZoom = 0.65;
    this.maxZoom = 1.45;
    this.shakeX = 0;
    this.shakeY = 0;
    this.impactShake = 0;
    this.impactShakeDur = 0;
    this.impactShakeMax = 0.25;
    this.viewW = 1280;
    this.viewH = 720;
    this.syncIso();
  }

  setViewport(w, h) {
    this.viewW = Math.max(1, w);
    this.viewH = Math.max(1, h);
  }

  snapTo(wx, wy, wz = 0) {
    this.wx = wx;
    this.wy = wy;
    this.wz = wz;
    this.syncIso();
  }

  triggerShake(intensity = 6, duration = 0.22) {
    this.impactShake = Math.max(this.impactShake, intensity);
    this.impactShakeDur = Math.max(this.impactShakeDur, duration);
    this.impactShakeMax = Math.max(0.08, this.impactShakeDur);
  }

  adjustZoom(delta, sensitivity = 1.0) {
    this.targetZoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.targetZoom + delta * sensitivity));
  }

  update(dt, targetX, targetY, targetZ, stress, lookOffsetX = 0, lookOffsetY = 0, allowShake = true) {
    const smooth = Math.min(1, dt * 7.5);
    this.wx += (targetX + lookOffsetX - this.wx) * smooth;
    this.wy += (targetY + lookOffsetY - this.wy) * smooth;
    this.wz += (targetZ - this.wz) * Math.min(1, dt * 6.0);
    this.zoom += (this.targetZoom - this.zoom) * Math.min(1, dt * 10);

    if (this.impactShakeDur > 0) {
      this.impactShakeDur = Math.max(0, this.impactShakeDur - dt);
      if (this.impactShakeDur <= 0) this.impactShake = 0;
    }

    const stressShake = stress > 55 ? ((stress - 55) / 45) * 4.5 : 0;
    const hitShake = this.impactShakeDur > 0 ? this.impactShake * (this.impactShakeDur / this.impactShakeMax) : 0;
    const totalShake = allowShake ? (stressShake + hitShake) : 0;
    this.shakeX = totalShake ? (Math.random() * 2 - 1) * totalShake : 0;
    this.shakeY = totalShake ? (Math.random() * 2 - 1) * totalShake : 0;
    this.syncIso();
  }

  syncIso() {
    const p = this.proj.worldToIso(this.wx, this.wy, this.wz);
    this.isoX = p.x;
    this.isoY = p.y;
  }

  worldToScreen(wx, wy, wz = 0, out = null) {
    const iso = this.proj.worldToIso(wx, wy, wz);
    const sx = (iso.x - this.isoX) * this.zoom + this.viewW * 0.5 + this.shakeX;
    const sy = (iso.y - this.isoY) * this.zoom + this.viewH * 0.5 + this.shakeY;
    if (out) { out.x = sx; out.y = sy; return out; }
    return { x: sx, y: sy };
  }

  screenToWorld(sx, sy, wz = 0) {
    const isoX = (sx - this.viewW * 0.5 - this.shakeX) / this.zoom + this.isoX;
    const isoY = (sy - this.viewH * 0.5 - this.shakeY) / this.zoom + this.isoY;
    return this.proj.isoToWorld(isoX, isoY, wz);
  }

  /**
   * Elevation-aware mouse picking: checks elevated surfaces first, then ground.
   */
  screenToWorldElevated(sx, sy, elevationZones) {
    const hi = this.screenToWorld(sx, sy, 1.0);
    for (let i = 0; i < elevationZones.length; i++) {
      const z = elevationZones[i];
      if (hi.x >= z.x && hi.x <= z.x + z.w && hi.y >= z.y && hi.y <= z.y + z.h) {
        return { x: hi.x, y: hi.y, z: z.z || 1.0 };
      }
    }
    const g = this.screenToWorld(sx, sy, 0);
    return { x: g.x, y: g.y, z: 0 };
  }

  /**
   * Returns camera visible bounds in iso-space for fast frustum culling.
   */
  getIsoBounds(margin = 160) {
    const hw = (this.viewW * 0.5) / this.zoom + margin;
    const hh = (this.viewH * 0.5) / this.zoom + margin;
    return {
      minX: this.isoX - hw,
      maxX: this.isoX + hw,
      minY: this.isoY - hh,
      maxY: this.isoY + hh
    };
  }

  /**
   * Apply camera transform to CanvasRenderingContext2D so drawing uses iso-space directly.
   */
  applyTransform(ctx) {
    ctx.translate(
      Math.round(this.viewW * 0.5 + this.shakeX),
      Math.round(this.viewH * 0.5 + this.shakeY)
    );
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(-this.isoX, -this.isoY);
  }
}

// =========================================================
// 3. OPTIMIZED TOPOLOGICAL ISOMETRIC Z-SORTER
//    Solves overlapping wide buildings, vans, platforms, stairs & characters
//    with O(k) screen-overlap pruning and reusable buffers (no GC churn).
// =========================================================
class IsoDepthSorter {
  constructor() {
    this.items = [];
    this._adj = [];
    this._visited = new Uint8Array(256);
    this._out = [];
  }

  clear() {
    this.items.length = 0;
  }

  push(item) {
    this.items.push(item);
  }

  sort() {
    const items = this.items;
    const n = items.length;
    if (n <= 1) return items;

    // 1. Pre-sort by isometric painter depth key for deterministic tie-breaking
    items.sort((a, b) => (a.layer - b.layer) || (a.depthKey - b.depthKey));

    // Ensure scratch buffers fit n
    if (this._visited.length < n) this._visited = new Uint8Array(n * 2);
    this._visited.fill(0, 0, n);
    while (this._adj.length < n) this._adj.push([]);
    for (let i = 0; i < n; i++) this._adj[i].length = 0;

    // 2. Build topological occlusion edges ONLY for pairs with overlapping iso-space boxes
    const eps = 1.5;
    const zEps = 0.06;
    for (let i = 0; i < n; i++) {
      const a = items[i];
      for (let j = i + 1; j < n; j++) {
        const b = items[j];
        // Fast reject: if projected 2D iso boxes don't overlap, relative order is irrelevant!
        if (a.sMaxX <= b.sMinX || b.sMaxX <= a.sMinX || a.sMaxY <= b.sMinY || b.sMaxY <= a.sMinY) {
          continue;
        }
        // Strict layer override (e.g. ground decals vs 3D geometry vs flying drones)
        if (a.layer !== b.layer) {
          if (a.layer < b.layer) this._adj[j].push(i);
          else this._adj[i].push(j);
          continue;
        }

        // Actors standing directly on a staircase always draw on top of that staircase
        if (a.isStair && b.isActor && b.cx >= a.minX - 6 && b.cx <= a.maxX + 6 && b.cy >= a.minY - 6 && b.cy <= a.maxY + 6) {
          this._adj[j].push(i);
          continue;
        }
        if (b.isStair && a.isActor && a.cx >= b.minX - 6 && a.cx <= b.maxX + 6 && a.cy >= b.minY - 6 && a.cy <= b.maxY + 6) {
          this._adj[i].push(j);
          continue;
        }

        // Exact isometric AABB behind test (camera at +X, +Y, +Z):
        // A is behind B iff A.maxX <= B.minX or A.maxY <= B.minY or A.maxZ <= B.minZ
        const aBehindB = (a.maxX <= b.minX + eps) || (a.maxY <= b.minY + eps) || (a.maxZ <= b.minZ + zEps);
        const bBehindA = (b.maxX <= a.minX + eps) || (b.maxY <= a.minY + eps) || (b.maxZ <= a.minZ + zEps);

        if (aBehindB && !bBehindA) {
          // Draw a before b -> b depends on a
          this._adj[j].push(i);
        } else if (bBehindA && !aBehindB) {
          // Draw b before a -> a depends on b
          this._adj[i].push(j);
        } else {
          // Intersecting or coplanar fallback: use depthKey
          if (a.depthKey <= b.depthKey) this._adj[j].push(i);
          else this._adj[i].push(j);
        }
      }
    }

    // 3. Cycle-safe iterative-like DFS topological emit
    this._out.length = 0;
    const visited = this._visited;
    const adj = this._adj;
    const out = this._out;

    const visit = (idx) => {
      if (visited[idx] !== 0) return;
      visited[idx] = 1; // visiting (guards cycles)
      const deps = adj[idx];
      for (let k = 0; k < deps.length; k++) {
        const dep = deps[k];
        if (visited[dep] === 0) visit(dep);
      }
      visited[idx] = 2; // emitted
      out.push(items[idx]);
    };

    for (let i = 0; i < n; i++) {
      if (visited[i] === 0) visit(i);
    }
    return out;
  }
}

// =========================================================
// 4. OFFSCREEN ISOMETRIC TILE CHUNK BATCHER (LRU Cache)
//    Pre-batches diamond ground tiles, asphalt roads, markings,
//    cracks, puddles & stealth zones per chunk -> 2-4 drawImage calls/frame!
// =========================================================
class IsoTileBatcher {
  constructor(proj, worldW, worldH, chunkW = 600, chunkH = 500, maxCached = 14) {
    this.proj = proj;
    this.worldW = worldW;
    this.worldH = worldH;
    this.chunkW = chunkW;
    this.chunkH = chunkH;
    this.cols = Math.ceil(worldW / chunkW);
    this.rows = Math.ceil(worldH / chunkH);
    this.maxCached = maxCached;
    this.cache = new Map();
    this.frameStamp = 0;
    this.chunks = [];

    for (let cy = 0; cy < this.rows; cy++) {
      for (let cx = 0; cx < this.cols; cx++) {
        const x0 = cx * chunkW;
        const y0 = cy * chunkH;
        const x1 = Math.min(worldW, x0 + chunkW);
        const y1 = Math.min(worldH, y0 + chunkH);
        const n = proj.worldToIso(x0, y0, 0);
        const e = proj.worldToIso(x1, y0, 0);
        const s = proj.worldToIso(x1, y1, 0);
        const w = proj.worldToIso(x0, y1, 0);
        const pad = 4;
        const minX = Math.floor(w.x) - pad;
        const maxX = Math.ceil(e.x) + pad;
        const minY = Math.floor(n.y) - pad;
        const maxY = Math.ceil(s.y) + pad;
        this.chunks.push({
          key: `${cx}_${cy}`,
          cx, cy, x0, y0, x1, y1,
          n, e, s, w,
          minX, maxX, minY, maxY,
          width: maxX - minX,
          height: maxY - minY
        });
      }
    }
  }

  invalidate() {
    this.cache.clear();
  }

  bakeChunk(chunk, game) {
    const off = document.createElement("canvas");
    off.width = chunk.width;
    off.height = chunk.height;
    const c = off.getContext("2d");
    const ox = chunk.minX;
    const oy = chunk.minY;
    const proj = this.proj;

    // Slight seam expansion (0.75px) prevents subpixel cracks between adjacent diamond chunks
    c.save();
    c.beginPath();
    c.moveTo(chunk.n.x - ox, chunk.n.y - oy - 0.75);
    c.lineTo(chunk.e.x - ox + 0.75, chunk.e.y - oy);
    c.lineTo(chunk.s.x - ox, chunk.s.y - oy + 0.75);
    c.lineTo(chunk.w.x - ox - 0.75, chunk.w.y - oy);
    c.closePath();
    c.clip();

    const fillWorldRect = (rx, ry, rw, rh, fill, stroke = null, lw = 1) => {
      const pN = proj.worldToIso(rx, ry);
      const pE = proj.worldToIso(rx + rw, ry);
      const pS = proj.worldToIso(rx + rw, ry + rh);
      const pW = proj.worldToIso(rx, ry + rh);
      c.beginPath();
      c.moveTo(pN.x - ox, pN.y - oy);
      c.lineTo(pE.x - ox, pE.y - oy);
      c.lineTo(pS.x - ox, pS.y - oy);
      c.lineTo(pW.x - ox, pW.y - oy);
      c.closePath();
      if (fill) { c.fillStyle = fill; c.fill(); }
      if (stroke) { c.strokeStyle = stroke; c.lineWidth = lw; c.stroke(); }
    };

    // 1. District ground base
    for (const d of game.db.districts) {
      if (d.rect.x + d.rect.w <= chunk.x0 || d.rect.x >= chunk.x1 ||
          d.rect.y + d.rect.h <= chunk.y0 || d.rect.y >= chunk.y1) continue;
      const ix0 = Math.max(d.rect.x, chunk.x0);
      const iy0 = Math.max(d.rect.y, chunk.y0);
      const ix1 = Math.min(d.rect.x + d.rect.w, chunk.x1);
      const iy1 = Math.min(d.rect.y + d.rect.h, chunk.y1);
      fillWorldRect(ix0, iy0, ix1 - ix0, iy1 - iy0, d.ground);
    }

    // 2. Batched Isometric 64x32 concrete pavement grid lines & subtle tile variation
    const step = proj.tileWorldSize; // 32 world units = 1 isometric tile
    const tx0 = Math.floor(chunk.x0 / step) * step;
    const ty0 = Math.floor(chunk.y0 / step) * step;

    // Subtle tonal variation on deterministic concrete slabs (batched in two passes)
    c.fillStyle = "rgba(255, 252, 240, 0.025)";
    c.beginPath();
    for (let wy = ty0; wy < chunk.y1; wy += step) {
      for (let wx = tx0; wx < chunk.x1; wx += step) {
        const h = ((wx * 73856093) ^ (wy * 19349663)) & 15;
        if (h === 0 || h === 5) {
          const pN = proj.worldToIso(wx, wy);
          const pE = proj.worldToIso(wx + step, wy);
          const pS = proj.worldToIso(wx + step, wy + step);
          const pW = proj.worldToIso(wx, wy + step);
          c.moveTo(pN.x - ox, pN.y - oy);
          c.lineTo(pE.x - ox, pE.y - oy);
          c.lineTo(pS.x - ox, pS.y - oy);
          c.lineTo(pW.x - ox, pW.y - oy);
          c.closePath();
        }
      }
    }
    c.fill();

    c.fillStyle = "rgba(0, 0, 0, 0.065)";
    c.beginPath();
    for (let wy = ty0; wy < chunk.y1; wy += step) {
      for (let wx = tx0; wx < chunk.x1; wx += step) {
        const h = ((wx * 83492791) ^ (wy * 297121507)) & 15;
        if (h === 3 || h === 11) {
          const pN = proj.worldToIso(wx, wy);
          const pE = proj.worldToIso(wx + step, wy);
          const pS = proj.worldToIso(wx + step, wy + step);
          const pW = proj.worldToIso(wx, wy + step);
          c.moveTo(pN.x - ox, pN.y - oy);
          c.lineTo(pE.x - ox, pE.y - oy);
          c.lineTo(pS.x - ox, pS.y - oy);
          c.lineTo(pW.x - ox, pW.y - oy);
          c.closePath();
        }
      }
    }
    c.fill();

    // Batched isometric slab grid strokes (every 2 tiles = 64 world units for clean sidewalk feel)
    c.strokeStyle = "rgba(10, 12, 15, 0.28)";
    c.lineWidth = 1;
    c.beginPath();
    const gStep = step * 2;
    for (let wx = Math.floor(chunk.x0 / gStep) * gStep; wx <= chunk.x1; wx += gStep) {
      const a = proj.worldToIso(wx, chunk.y0);
      const b = proj.worldToIso(wx, chunk.y1);
      c.moveTo(a.x - ox, a.y - oy);
      c.lineTo(b.x - ox, b.y - oy);
    }
    for (let wy = Math.floor(chunk.y0 / gStep) * gStep; wy <= chunk.y1; wy += gStep) {
      const a = proj.worldToIso(chunk.x0, wy);
      const b = proj.worldToIso(chunk.x1, wy);
      c.moveTo(a.x - ox, a.y - oy);
      c.lineTo(b.x - ox, b.y - oy);
    }
    c.stroke();

    // 3. Asphalt Roads + Concrete Curbs + Dirty-Yellow Lane Dashes + Crosswalks
    for (const r of game.roads) {
      if (r.x + r.w <= chunk.x0 - 20 || r.x >= chunk.x1 + 20 ||
          r.y + r.h <= chunk.y0 - 20 || r.y >= chunk.y1 + 20) continue;
      // Sidewalk curb border
      fillWorldRect(r.x - 7, r.y - 7, r.w + 14, r.h + 14, "#31353a");
      // Wet dark asphalt
      fillWorldRect(r.x, r.y, r.w, r.h, "#191c20", "#101215", 1.5);

      // Center worn dirty-yellow dashed line
      c.strokeStyle = "rgba(155, 138, 78, 0.52)";
      c.lineWidth = 2;
      c.setLineDash([18, 22]);
      c.beginPath();
      if (r.w > r.h) {
        const a = proj.worldToIso(r.x, r.y + r.h * 0.5);
        const b = proj.worldToIso(r.x + r.w, r.y + r.h * 0.5);
        c.moveTo(a.x - ox, a.y - oy);
        c.lineTo(b.x - ox, b.y - oy);
      } else {
        const a = proj.worldToIso(r.x + r.w * 0.5, r.y);
        const b = proj.worldToIso(r.x + r.w * 0.5, r.y + r.h);
        c.moveTo(a.x - ox, a.y - oy);
        c.lineTo(b.x - ox, b.y - oy);
      }
      c.stroke();
      c.setLineDash([]);
    }

    // 4. Wet Urban Rain Puddles (subtle reflective grey-blue pools on asphalt)
    c.fillStyle = "rgba(56, 72, 86, 0.17)";
    for (let wy = ty0 + 16; wy < chunk.y1; wy += 96) {
      for (let wx = tx0 + 16; wx < chunk.x1; wx += 128) {
        const hash = ((wx * 131) ^ (wy * 977)) & 7;
        if (hash !== 1) continue;
        const p = proj.worldToIso(wx, wy);
        c.beginPath();
        c.ellipse(p.x - ox, p.y - oy, 22 + (wx % 14), 10 + (wy % 6), 0, 0, Math.PI * 2);
        c.fill();
      }
    }

    // 5. Stealth Shadow Zones (batched onto ground)
    for (const s of game.shadows) {
      if (s.x + s.w <= chunk.x0 || s.x >= chunk.x1 || s.y + s.h <= chunk.y0 || s.y >= chunk.y1) continue;
      fillWorldRect(s.x, s.y, s.w, s.h, "rgba(7, 9, 12, 0.58)", "rgba(82, 98, 92, 0.36)", 1.2);
    }

    // 6. District border markings
    for (const d of game.db.districts) {
      if (d.rect.x + d.rect.w <= chunk.x0 || d.rect.x >= chunk.x1 ||
          d.rect.y + d.rect.h <= chunk.y0 || d.rect.y >= chunk.y1) continue;
      fillWorldRect(d.rect.x, d.rect.y, d.rect.w, d.rect.h, null, "rgba(16, 18, 22, 0.7)", 2.5);
    }

    c.restore();
    return off;
  }

  renderVisible(ctx, camera, game) {
    this.frameStamp++;
    const bounds = camera.getIsoBounds(90);
    let drawn = 0;

    for (let i = 0; i < this.chunks.length; i++) {
      const ch = this.chunks[i];
      if (ch.maxX < bounds.minX || ch.minX > bounds.maxX ||
          ch.maxY < bounds.minY || ch.minY > bounds.maxY) {
        continue;
      }
      let entry = this.cache.get(ch.key);
      if (!entry) {
        entry = { canvas: this.bakeChunk(ch, game), lastUsed: this.frameStamp };
        this.cache.set(ch.key, entry);
        // LRU Eviction
        if (this.cache.size > this.maxCached) {
          let oldestKey = null, oldestStamp = Infinity;
          for (const [k, v] of this.cache.entries()) {
            if (v.lastUsed < oldestStamp) { oldestStamp = v.lastUsed; oldestKey = k; }
          }
          if (oldestKey) this.cache.delete(oldestKey);
        }
      } else {
        entry.lastUsed = this.frameStamp;
      }
      ctx.drawImage(entry.canvas, ch.minX, ch.minY);
      drawn++;
    }
    return drawn;
  }
}

// =========================================================
// 5. WORLD-SPACE A* PATHFINDER (Multi-Elevation & Stair-Aware)
//    Runs strictly in world coordinates; routes project to iso for display.
// =========================================================
class WorldPathfinder {
  constructor(worldW, worldH, cellSize = 32) {
    this.worldW = worldW;
    this.worldH = worldH;
    this.cellSize = cellSize;
    this.cols = Math.ceil(worldW / cellSize);
    this.rows = Math.ceil(worldH / cellSize);
    this.walkable = new Uint8Array(this.cols * this.rows);
    this.elevation = new Float32Array(this.cols * this.rows);
    this.isStair = new Uint8Array(this.cols * this.rows);

    // Reusable A* buffers (avoids allocations during gameplay)
    const total = this.cols * this.rows;
    this._gScore = new Float32Array(total);
    this._cameFrom = new Int32Array(total);
    this._closedStamp = new Int32Array(total);
    this._openStamp = new Int32Array(total);
    this._stamp = 0;
  }

  idx(cx, cy) { return cy * this.cols + cx; }

  bake(game) {
    const cs = this.cellSize;
    this.walkable.fill(1);
    this.elevation.fill(0);
    this.isStair.fill(0);

    for (let cy = 0; cy < this.rows; cy++) {
      const wy = cy * cs + cs * 0.5;
      for (let cx = 0; cx < this.cols; cx++) {
        const wx = cx * cs + cs * 0.5;
        const id = this.idx(cx, cy);

        // Edge margin
        if (cx === 0 || cy === 0 || cx === this.cols - 1 || cy === this.rows - 1) {
          this.walkable[id] = 0;
          continue;
        }

        // Solid buildings (inflate slightly by 8px so AI clears corners smoothly;
        // enterable buildings block only perimeter walls while keeping doorway & interior walkable)
        let blocked = false;
        for (let i = 0; i < game.buildings.length; i++) {
          const b = game.buildings[i];
          if (b.enterable && b.door) {
            const w = 10;
            const inNorth = wx >= b.x - 4 && wx <= b.x + b.w + 4 && wy >= b.y - 4 && wy <= b.y + w;
            const inWest = wx >= b.x - 4 && wx <= b.x + w && wy >= b.y - 4 && wy <= b.y + b.h + 4;
            const inEast = wx >= b.x + b.w - w && wx <= b.x + b.w + 4 && wy >= b.y - 4 && wy <= b.y + b.h + 4;
            const inSouthLeft = wx >= b.x - 4 && wx <= b.door.x + 2 && wy >= b.y + b.h - w && wy <= b.y + b.h + 4;
            const inSouthRight = wx >= b.door.x + b.door.w - 2 && wx <= b.x + b.w + 4 && wy >= b.y + b.h - w && wy <= b.y + b.h + 4;
            if (inNorth || inWest || inEast || inSouthLeft || inSouthRight) {
              blocked = true; break;
            }
          } else if (wx >= b.x - 8 && wx <= b.x + b.w + 8 && wy >= b.y - 8 && wy <= b.y + b.h + 8) {
            blocked = true; break;
          }
        }
        if (!blocked) {
          for (let i = 0; i < game.patrolVans.length; i++) {
            const v = game.patrolVans[i];
            if (wx >= v.x - 8 && wx <= v.x + v.w + 8 && wy >= v.y - 8 && wy <= v.y + v.h + 8) {
              blocked = true; break;
            }
          }
        }
        if (blocked) {
          this.walkable[id] = 0;
          continue;
        }

        // Sample stairs & elevated surfaces
        const st = game.getStairAt(wx, wy);
        if (st) {
          this.isStair[id] = 1;
          this.elevation[id] = game.sampleStairZ(st, wx, wy);
        } else {
          const el = game.getElevatedZoneAt(wx, wy);
          this.elevation[id] = el ? el.z : 0;
        }
      }
    }
  }

  worldToCell(wx, wy) {
    return {
      cx: Math.max(1, Math.min(this.cols - 2, Math.floor(wx / this.cellSize))),
      cy: Math.max(1, Math.min(this.rows - 2, Math.floor(wy / this.cellSize)))
    };
  }

  cellToWorld(cx, cy) {
    return {
      x: cx * this.cellSize + this.cellSize * 0.5,
      y: cy * this.cellSize + this.cellSize * 0.5,
      z: this.elevation[this.idx(cx, cy)]
    };
  }

  findNearestWalkable(cx, cy) {
    if (this.walkable[this.idx(cx, cy)]) return { cx, cy };
    for (let r = 1; r <= 4; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const nx = cx + dx, ny = cy + dy;
          if (nx > 0 && ny > 0 && nx < this.cols - 1 && ny < this.rows - 1) {
            if (this.walkable[this.idx(nx, ny)]) return { cx: nx, cy: ny };
          }
        }
      }
    }
    return { cx, cy };
  }

  findPath(startX, startY, goalX, goalY, maxNodes = 420) {
    const sc = this.findNearestWalkable(
      Math.max(1, Math.min(this.cols - 2, Math.floor(startX / this.cellSize))),
      Math.max(1, Math.min(this.rows - 2, Math.floor(startY / this.cellSize)))
    );
    const gc = this.findNearestWalkable(
      Math.max(1, Math.min(this.cols - 2, Math.floor(goalX / this.cellSize))),
      Math.max(1, Math.min(this.rows - 2, Math.floor(goalY / this.cellSize)))
    );

    const startId = this.idx(sc.cx, sc.cy);
    const goalId = this.idx(gc.cx, gc.cy);
    if (startId === goalId) return [{ x: goalX, y: goalY, z: this.elevation[goalId] }];

    this._stamp++;
    const stamp = this._stamp;
    const gScore = this._gScore;
    const cameFrom = this._cameFrom;
    const closed = this._closedStamp;
    const opened = this._openStamp;

    // Binary min-heap of { id, f }
    const heap = [];
    const pushHeap = (id, f) => {
      heap.push({ id, f });
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p].f <= heap[i].f) break;
        const tmp = heap[p]; heap[p] = heap[i]; heap[i] = tmp;
        i = p;
      }
    };
    const popHeap = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length > 0) {
        heap[0] = last;
        let i = 0;
        const len = heap.length;
        while (true) {
          const l = (i << 1) + 1, r = l + 1;
          let smallest = i;
          if (l < len && heap[l].f < heap[smallest].f) smallest = l;
          if (r < len && heap[r].f < heap[smallest].f) smallest = r;
          if (smallest === i) break;
          const tmp = heap[i]; heap[i] = heap[smallest]; heap[smallest] = tmp;
          i = smallest;
        }
      }
      return top;
    };

    const hFunc = (cx, cy) => {
      const dx = Math.abs(cx - gc.cx), dy = Math.abs(cy - gc.cy);
      return (dx + dy) + (1.41421356 - 2) * Math.min(dx, dy);
    };

    gScore[startId] = 0;
    cameFrom[startId] = -1;
    opened[startId] = stamp;
    pushHeap(startId, hFunc(sc.cx, sc.cy));

    const dirs = [
      [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
      [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]
    ];

    let expanded = 0;
    let bestId = startId;
    let bestH = hFunc(sc.cx, sc.cy);

    while (heap.length > 0 && expanded < maxNodes) {
      const curr = popHeap();
      const cid = curr.id;
      if (closed[cid] === stamp) continue;
      closed[cid] = stamp;
      expanded++;

      if (cid === goalId) { bestId = goalId; break; }

      const cx = cid % this.cols;
      const cy = (cid - cx) / this.cols;
      const cz = this.elevation[cid];
      const ch = hFunc(cx, cy);
      if (ch < bestH) { bestH = ch; bestId = cid; }

      for (let d = 0; d < 8; d++) {
        const dx = dirs[d][0], dy = dirs[d][1], cost = dirs[d][2];
        const nx = cx + dx, ny = cy + dy;
        if (nx <= 0 || ny <= 0 || nx >= this.cols - 1 || ny >= this.rows - 1) continue;
        const nid = this.idx(nx, ny);
        if (!this.walkable[nid] || closed[nid] === stamp) continue;

        // Elevation transition check: can only cross height diffs smoothly via stairs
        const nz = this.elevation[nid];
        if (Math.abs(nz - cz) > 0.62 && !this.isStair[cid] && !this.isStair[nid]) continue;

        // Prevent diagonal corner cutting around walls or sheer elevation edges
        if (dx !== 0 && dy !== 0) {
          const s1 = this.idx(cx + dx, cy);
          const s2 = this.idx(cx, cy + dy);
          if (!this.walkable[s1] || !this.walkable[s2]) continue;
          if ((Math.abs(this.elevation[s1] - cz) > 0.62 && !this.isStair[s1]) ||
              (Math.abs(this.elevation[s2] - cz) > 0.62 && !this.isStair[s2])) continue;
        }

        const tentativeG = gScore[cid] + cost;
        if (opened[nid] !== stamp || tentativeG < gScore[nid]) {
          cameFrom[nid] = cid;
          gScore[nid] = tentativeG;
          opened[nid] = stamp;
          pushHeap(nid, tentativeG + hFunc(nx, ny));
        }
      }
    }

    // Reconstruct path in world coords
    const path = [];
    let cur = bestId;
    let safety = 0;
    while (cur !== -1 && cur !== startId && safety++ < 500) {
      const cx = cur % this.cols;
      const cy = (cur - cx) / this.cols;
      path.push(this.cellToWorld(cx, cy));
      cur = cameFrom[cur];
    }
    path.reverse();
    if (bestId === goalId && path.length > 0) {
      path[path.length - 1] = { x: goalX, y: goalY, z: this.elevation[goalId] };
    }
    return path;
  }
}

// =========================================================
// 6. ISOMETRIC 2:1 DARK URBAN GEOMETRY RENDERERS
// =========================================================
const IsoGeom = {
  shadeHex(hex, factor) {
    const clean = hex.replace("#", "");
    const num = parseInt(clean, 16);
    const r = Math.max(0, Math.min(255, Math.round(((num >> 16) & 255) * factor)));
    const g = Math.max(0, Math.min(255, Math.round(((num >> 8) & 255) * factor)));
    const b = Math.max(0, Math.min(255, Math.round((num & 255) * factor)));
    return `rgb(${r},${g},${b})`;
  },

  /**
   * Draw an extruded 3-face 2:1 isometric prism (Roof + SW Left Wall + SE Right Wall)
   */
  drawIsoBox(ctx, proj, x, y, w, h, z0, z1, baseHex, opts = {}) {
    const n0 = proj.worldToIso(x, y, z0);
    const e0 = proj.worldToIso(x + w, y, z0);
    const s0 = proj.worldToIso(x + w, y + h, z0);
    const w0 = proj.worldToIso(x, y + h, z0);

    const n1 = proj.worldToIso(x, y, z1);
    const e1 = proj.worldToIso(x + w, y, z1);
    const s1 = proj.worldToIso(x + w, y + h, z1);
    const w1 = proj.worldToIso(x, y + h, z1);

    const alpha = opts.alpha ?? 1.0;

    // Ground cast shadow (shifted SE along +X/-Y light from upper-left)
    if (opts.castShadow) {
      const shOff = (z1 - z0) * 16;
      ctx.save();
      ctx.fillStyle = `rgba(6, 7, 10, ${(opts.shadowAlpha ?? 0.36) * alpha})`;
      ctx.beginPath();
      ctx.moveTo(e0.x, e0.y);
      ctx.lineTo(s0.x, s0.y);
      ctx.lineTo(w0.x, w0.y);
      ctx.lineTo(w0.x + shOff * 0.75, w0.y + shOff * 0.28);
      ctx.lineTo(s0.x + shOff * 0.85, s0.y + shOff * 0.25);
      ctx.lineTo(e0.x + shOff * 0.85, e0.y + shOff * 0.25);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    if (alpha < 0.99) ctx.globalAlpha = alpha;

    const topCol = opts.topColor || this.shadeHex(baseHex, 1.04);
    const leftCol = opts.leftColor || this.shadeHex(baseHex, 0.72);
    const rightCol = opts.rightColor || this.shadeHex(baseHex, 0.54);
    const strokeCol = opts.strokeColor || "#111317";

    // Left / SW Face (y = y + h): w1 -> s1 -> s0 -> w0
    ctx.fillStyle = leftCol;
    ctx.beginPath();
    ctx.moveTo(w1.x, w1.y);
    ctx.lineTo(s1.x, s1.y);
    ctx.lineTo(s0.x, s0.y);
    ctx.lineTo(w0.x, w0.y);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = opts.lineWidth || 1.4;
    ctx.stroke();

    // Right / SE Face (x = x + w): s1 -> e1 -> e0 -> s0
    ctx.fillStyle = rightCol;
    ctx.beginPath();
    ctx.moveTo(s1.x, s1.y);
    ctx.lineTo(e1.x, e1.y);
    ctx.lineTo(e0.x, e0.y);
    ctx.lineTo(s0.x, s0.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Skewed glowing/dark apartment windows along both visible walls
    if (opts.windows) {
      const floors = Math.max(1, Math.floor(z1 - z0));
      const blackout = Boolean(opts.blackout);
      const seed = Math.floor(x * 7 + y * 13);

      // SW Wall windows (along x)
      const colsSW = Math.max(2, Math.floor(w / 44));
      for (let fl = 0; fl < floors; fl++) {
        const wzBase = z0 + 0.28 + fl * 0.92;
        if (wzBase + 0.45 > z1) continue;
        for (let ci = 0; ci < colsSW; ci++) {
          const u0 = (ci + 0.22) / colsSW;
          const u1 = (ci + 0.72) / colsSW;
          const lit = !blackout && ((seed + fl * 5 + ci * 11) % 4 === 0);
          const a = proj.worldToIso(x + w * u0, y + h, wzBase + 0.44);
          const b = proj.worldToIso(x + w * u1, y + h, wzBase + 0.44);
          const c = proj.worldToIso(x + w * u1, y + h, wzBase);
          const d = proj.worldToIso(x + w * u0, y + h, wzBase);
          ctx.fillStyle = lit ? "rgba(184, 163, 82, 0.58)" : "#16191e";
          ctx.beginPath();
          ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y);
          ctx.closePath();
          ctx.fill();
        }
      }

      // SE Wall windows (along y)
      const colsSE = Math.max(2, Math.floor(h / 44));
      for (let fl = 0; fl < floors; fl++) {
        const wzBase = z0 + 0.28 + fl * 0.92;
        if (wzBase + 0.45 > z1) continue;
        for (let ci = 0; ci < colsSE; ci++) {
          const v0 = (ci + 0.22) / colsSE;
          const v1 = (ci + 0.72) / colsSE;
          const lit = !blackout && ((seed + fl * 7 + ci * 13) % 5 === 1);
          const a = proj.worldToIso(x + w, y + h * v0, wzBase + 0.44);
          const b = proj.worldToIso(x + w, y + h * v1, wzBase + 0.44);
          const c = proj.worldToIso(x + w, y + h * v1, wzBase);
          const d = proj.worldToIso(x + w, y + h * v0, wzBase);
          ctx.fillStyle = lit ? "rgba(184, 163, 82, 0.46)" : "#121519";
          ctx.beginPath();
          ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y);
          ctx.closePath();
          ctx.fill();
        }
      }
    }

    // Top Roof Face: n1 -> e1 -> s1 -> w1
    ctx.fillStyle = topCol;
    ctx.beginPath();
    ctx.moveTo(n1.x, n1.y);
    ctx.lineTo(e1.x, e1.y);
    ctx.lineTo(s1.x, s1.y);
    ctx.lineTo(w1.x, w1.y);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = strokeCol;
    ctx.stroke();

    // Parapet recessed inner roof & industrial vents for buildings
    if (opts.roofDetail) {
      const m = 12;
      const rn = proj.worldToIso(x + m, y + m, z1);
      const re = proj.worldToIso(x + w - m, y + m, z1);
      const rs = proj.worldToIso(x + w - m, y + h - m, z1);
      const rw = proj.worldToIso(x + m, y + h - m, z1);
      ctx.fillStyle = "rgba(0, 0, 0, 0.22)";
      ctx.beginPath();
      ctx.moveTo(rn.x, rn.y); ctx.lineTo(re.x, re.y); ctx.lineTo(rs.x, rs.y); ctx.lineTo(rw.x, rw.y);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.lineWidth = 1;
      ctx.stroke();

      // Rooftop HVAC unit (mini iso box)
      if (w >= 160 && h >= 120) {
        this.drawIsoBox(ctx, proj, x + 28, y + 26, 36, 26, z1, z1 + 0.42, "#3a3e43", { lineWidth: 1, alpha });
      }
    }

    // Subtle dirty-yellow hazard lip for elevated concrete terraces
    if (opts.hazardLip) {
      ctx.strokeStyle = "rgba(184, 163, 82, 0.55)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(w1.x, w1.y);
      ctx.lineTo(s1.x, s1.y);
      ctx.lineTo(e1.x, e1.y);
      ctx.stroke();
    }

    ctx.restore();
  },

  /**
   * Draw an elevated steel-grate platform with support pillars & metal railings
   */
  drawIsoPlatform(ctx, proj, plat) {
    const { x, y, w, h, z } = plat;
    const deckBottom = Math.max(0.05, z - 0.16);

    // Ground shadow directly underneath platform
    const gN = proj.worldToIso(x, y, 0);
    const gE = proj.worldToIso(x + w, y, 0);
    const gS = proj.worldToIso(x + w, y + h, 0);
    const gW = proj.worldToIso(x, y + h, 0);
    ctx.fillStyle = "rgba(6, 8, 11, 0.44)";
    ctx.beginPath();
    ctx.moveTo(gN.x, gN.y); ctx.lineTo(gE.x, gE.y); ctx.lineTo(gS.x, gS.y); ctx.lineTo(gW.x, gW.y);
    ctx.closePath();
    ctx.fill();

    // 4 Vertical steel I-beam pillars at corners
    const pillars = [
      [x + 8, y + 8],
      [x + w - 16, y + 8],
      [x + 8, y + h - 16],
      [x + w - 16, y + h - 16]
    ];
    for (const [px, py] of pillars) {
      this.drawIsoBox(ctx, proj, px, py, 8, 8, 0, deckBottom, "#2a2f35", { lineWidth: 1 });
    }

    // Deck slab
    this.drawIsoBox(ctx, proj, x, y, w, h, deckBottom, z, "#42484f", {
      topColor: "#3c434a",
      leftColor: "#2d3238",
      rightColor: "#21252a",
      hazardLip: true,
      lineWidth: 1.4
    });

    // Steel grating lines across deck top
    ctx.strokeStyle = "rgba(18, 20, 24, 0.45)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = x + 16; gx < x + w; gx += 16) {
      const a = proj.worldToIso(gx, y, z);
      const b = proj.worldToIso(gx, y + h, z);
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    // Back industrial guardrails (NW & NE edges)
    const railH = z + 0.45;
    const rn = proj.worldToIso(x, y, railH);
    const re = proj.worldToIso(x + w, y, railH);
    const rw = proj.worldToIso(x, y + h, railH);
    const bn = proj.worldToIso(x, y, z);
    const be = proj.worldToIso(x + w, y, z);
    const bw = proj.worldToIso(x, y + h, z);
    ctx.strokeStyle = "#6c7278";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    // Only draw railing on sides without stairs
    if (!plat.openN) { ctx.moveTo(bn.x, bn.y); ctx.lineTo(rn.x, rn.y); ctx.lineTo(re.x, re.y); ctx.lineTo(be.x, be.y); }
    if (!plat.openW) { ctx.moveTo(bn.x, bn.y); ctx.lineTo(rn.x, rn.y); ctx.lineTo(rw.x, rw.y); ctx.lineTo(bw.x, bw.y); }
    ctx.stroke();
  },

  /**
   * Draw stepped 3D isometric staircase ascending from zFrom to zTo along dir (N/S/E/W)
   */
  drawIsoStairs(ctx, proj, st) {
    const steps = 6;
    const { x, y, w, h, zFrom, zTo, dir } = st;
    // Draw steps in back-to-front order (increasing x+y)
    const order = [];
    for (let i = 0; i < steps; i++) {
      const t0 = i / steps;
      const t1 = (i + 1) / steps;
      const zTop = zFrom + (zTo - zFrom) * t1;
      let sx = x, sy = y, sw = w, sh = h;
      if (dir === "N") {
        // Ascending toward -Y: t=0 at y+h, t=1 at y
        sy = y + h * (1 - t1);
        sh = h / steps + 0.5;
      } else if (dir === "S") {
        // Ascending toward +Y: t=0 at y, t=1 at y+h
        sy = y + h * t0;
        sh = h / steps + 0.5;
      } else if (dir === "W") {
        sx = x + w * (1 - t1);
        sw = w / steps + 0.5;
      } else {
        sx = x + w * t0;
        sw = w / steps + 0.5;
      }
      order.push({ sx, sy, sw, sh, zTop, depth: sx + sy });
    }
    order.sort((a, b) => a.depth - b.depth);

    for (const s of order) {
      this.drawIsoBox(ctx, proj, s.sx, s.sy, s.sw, s.sh, 0, s.zTop, "#565a5e", {
        topColor: "#63676b",
        leftColor: "#42464a",
        rightColor: "#2f3236",
        lineWidth: 1
      });
    }

    // Dirty-yellow warning nosing strip at top & bottom step
    const n1 = proj.worldToIso(x, y, dir === "N" ? zTo : zFrom);
    const e1 = proj.worldToIso(x + w, y, dir === "N" ? zTo : zFrom);
    ctx.strokeStyle = "rgba(184, 163, 82, 0.55)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(n1.x, n1.y); ctx.lineTo(e1.x, e1.y);
    ctx.stroke();
  },

  /**
   * Draw 3D Isometric Black Patrol Van with glowing headlight beam on wet asphalt
   */
  drawIsoVan(ctx, proj, v, blackout) {
    // Projected halogen headlight beam on wet isometric asphalt
    if (!blackout) {
      const fx = v.dir > 0 ? v.x + v.w : v.x;
      const fy = v.y + v.h * 0.5;
      const p0 = proj.worldToIso(fx, fy - 12, 0.04);
      const p1 = proj.worldToIso(fx + v.dir * 145, fy - 46, 0.04);
      const p2 = proj.worldToIso(fx + v.dir * 145, fy + 46, 0.04);
      const p3 = proj.worldToIso(fx, fy + 12, 0.04);
      const src = proj.worldToIso(fx, fy, 0.04);
      const far = proj.worldToIso(fx + v.dir * 95, fy, 0.04);
      const g = ctx.createRadialGradient(src.x, src.y, 4, far.x, far.y, 125);
      g.addColorStop(0, "rgba(255, 232, 165, 0.44)");
      g.addColorStop(1, "rgba(255, 200, 100, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.lineTo(p3.x, p3.y);
      ctx.closePath();
      ctx.fill();
    }

    // Lower chassis & dark wheels
    this.drawIsoBox(ctx, proj, v.x, v.y, v.w, v.h, 0.08, 0.65, "#191d23", {
      topColor: "#232830",
      leftColor: "#14181d",
      rightColor: "#0e1116",
      castShadow: true,
      shadowAlpha: 0.48,
      lineWidth: 1.5
    });

    // Upper cabin & tinted windows
    const cabX = v.dir > 0 ? v.x + 4 : v.x + 14;
    const cabW = v.w - 18;
    this.drawIsoBox(ctx, proj, cabX, v.y + 3, cabW, v.h - 6, 0.65, 1.15, "#22272f", {
      topColor: "#2a303a",
      leftColor: "#161d26",
      rightColor: "#11161e",
      lineWidth: 1.2
    });

    // Glowing amber/white headlights on front bumper
    if (!blackout) {
      const lx = v.dir > 0 ? v.x + v.w : v.x;
      const hl1 = proj.worldToIso(lx, v.y + 7, 0.42);
      const hl2 = proj.worldToIso(lx, v.y + v.h - 7, 0.42);
      ctx.fillStyle = "#fff1c2";
      ctx.beginPath(); ctx.arc(hl1.x, hl1.y, 3.2, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(hl2.x, hl2.y, 3.2, 0, Math.PI * 2); ctx.fill();
    }
  },

  /**
   * Draw world-space circular vision cone projected accurately onto isometric plane
   */
  drawIsoVisionCone(ctx, proj, wx, wy, wz, angle, fovDeg, range, fillStyle, strokeStyle = null) {
    const half = (fovDeg * Math.PI) / 360;
    const steps = 14;
    const origin = proj.worldToIso(wx, wy, wz + 0.04);
    ctx.beginPath();
    ctx.moveTo(origin.x, origin.y);
    for (let i = 0; i <= steps; i++) {
      const a = angle - half + (half * 2) * (i / steps);
      const p = proj.worldToIso(wx + Math.cos(a) * range, wy + Math.sin(a) * range, wz + 0.04);
      ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.fillStyle = fillStyle;
    ctx.fill();
    if (strokeStyle) {
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  },

  /**
   * Ground ellipse shadow underneath characters/props (attenuates with height)
   */
  drawIsoShadow(ctx, proj, wx, wy, groundZ, entityZ, rx = 14, ry = 7) {
    const alt = Math.max(0, entityZ - groundZ);
    const scale = Math.max(0.45, 1 - alt * 0.25);
    const alpha = Math.max(0.15, 0.46 - alt * 0.12);
    const p = proj.worldToIso(wx, wy, groundZ + 0.02);
    ctx.fillStyle = `rgba(0, 0, 0, ${alpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, rx * scale, ry * scale, 0, 0, Math.PI * 2);
    ctx.fill();
  },

  /**
   * Dynamic time-of-day cast shadow polygon for buildings
   */
  drawDynamicBuildingShadow(ctx, proj, b, sunDx, sunDy, alpha = 0.28) {
    if (alpha <= 0.03) return;
    const hScale = b.height * 22;
    const ox = sunDx * hScale;
    const oy = sunDy * hScale;
    const pts = [
      proj.worldToIso(b.x, b.y, 0.02),
      proj.worldToIso(b.x + b.w, b.y, 0.02),
      proj.worldToIso(b.x + b.w, b.y + b.h, 0.02),
      proj.worldToIso(b.x, b.y + b.h, 0.02),
      proj.worldToIso(b.x + ox, b.y + oy, 0.02),
      proj.worldToIso(b.x + b.w + ox, b.y + oy, 0.02),
      proj.worldToIso(b.x + b.w + ox, b.y + b.h + oy, 0.02),
      proj.worldToIso(b.x + ox, b.y + b.h + oy, 0.02)
    ];
    // Convex hull via monotone chain (8 points -> ultra fast)
    pts.sort((a, c) => a.x === c.x ? a.y - c.y : a.x - c.x);
    const cross = (o, a, c) => (a.x - o.x) * (c.y - o.y) - (a.y - o.y) * (c.x - o.x);
    const lo = [], hi = [];
    for (const p of pts) {
      while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
      lo.push(p);
    }
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop();
      hi.push(p);
    }
    hi.pop(); lo.pop();
    const hull = lo.concat(hi);
    if (hull.length < 3) return;
    ctx.fillStyle = `rgba(6, 8, 11, ${alpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.moveTo(hull[0].x, hull[0].y);
    for (let i = 1; i < hull.length; i++) ctx.lineTo(hull[i].x, hull[i].y);
    ctx.closePath();
    ctx.fill();
  },

  /**
   * Draw interior floor, sound-dampening carpet rug, furniture & glowing doorway threshold
   * for enterable buildings when roof fades away
   */
  drawEnterableInterior(ctx, proj, b) {
    const pad = 8;
    const x0 = b.x + pad, y0 = b.y + pad, x1 = b.x + b.w - pad, y1 = b.y + b.h - pad;
    const n = proj.worldToIso(x0, y0, 0.03);
    const e = proj.worldToIso(x1, y0, 0.03);
    const s = proj.worldToIso(x1, y1, 0.03);
    const w = proj.worldToIso(x0, y1, 0.03);
    ctx.fillStyle = "#24272b";
    ctx.beginPath();
    ctx.moveTo(n.x, n.y); ctx.lineTo(e.x, e.y); ctx.lineTo(s.x, s.y); ctx.lineTo(w.x, w.y);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#3c4046";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Sound-dampening indoor carpet rug (quieter footsteps)
    const cp = 22;
    if (b.w > cp * 2 + 24 && b.h > cp * 2 + 24) {
      const cn = proj.worldToIso(b.x + cp, b.y + cp, 0.04);
      const ce = proj.worldToIso(b.x + b.w - cp, b.y + cp, 0.04);
      const cs = proj.worldToIso(b.x + b.w - cp, b.y + b.h - cp, 0.04);
      const cw = proj.worldToIso(b.x + cp, b.y + b.h - cp, 0.04);
      ctx.fillStyle = "rgba(86, 56, 42, 0.65)";
      ctx.beginPath();
      ctx.moveTo(cn.x, cn.y); ctx.lineTo(ce.x, ce.y); ctx.lineTo(cs.x, cs.y); ctx.lineTo(cw.x, cw.y);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "rgba(184, 163, 82, 0.25)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Small interior desk/table prop in north corner
    this.drawIsoBox(ctx, proj, b.x + 16, b.y + 16, 26, 16, 0.04, 0.42, "#3a3128", {
      topColor: "#4b4034", leftColor: "#2d261e", rightColor: "#241e18", lineWidth: 1
    });

    // Lit doorway threshold marker on south edge
    if (b.door) {
      const dn = proj.worldToIso(b.door.x, b.door.y - 6, 0.05);
      const de = proj.worldToIso(b.door.x + b.door.w, b.door.y - 6, 0.05);
      const ds = proj.worldToIso(b.door.x + b.door.w, b.door.y + 6, 0.05);
      const dw = proj.worldToIso(b.door.x, b.door.y + 6, 0.05);
      ctx.fillStyle = "rgba(184, 163, 82, 0.35)";
      ctx.beginPath();
      ctx.moveTo(dn.x, dn.y); ctx.lineTo(de.x, de.y); ctx.lineTo(ds.x, ds.y); ctx.lineTo(dw.x, dw.y);
      ctx.closePath();
      ctx.fill();
    }
  }
};

window.IsoProjection = IsoProjection;
window.IsoCamera = IsoCamera;
window.IsoDepthSorter = IsoDepthSorter;
window.IsoTileBatcher = IsoTileBatcher;
window.WorldPathfinder = WorldPathfinder;
window.IsoGeom = IsoGeom;
