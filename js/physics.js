// physics.js — deterministic fixed-point 2D physics for Tether Treat.
//
// Every simulation quantity is an integer. Positions use SUB sub-units per
// world unit, velocities use VEL units per world-unit/second, and the fixed
// timestep is 1/TICK_RATE seconds. Because SUB = VEL * TICK_RATE, the
// position integration is exactly `pos += vel` per tick with no rounding.
// All divisions truncate toward zero via Math.trunc and all square roots use
// an exact integer Newton method, so a given (state, command) sequence always
// produces the same successor state on every engine.

export const TICK_RATE = 120;
export const VEL = 1024;               // velocity units per (world unit / second)
export const SUB = VEL * TICK_RATE;    // 122880 position sub-units per world unit

export const GRAVITY = 84;             // vy -= 84 per tick  => 9.84375 u/s^2
export const DAMP_SHIFT = 8;           // air drag: v -= v >> 8 per tick
export const FAN_DAMP_SHIFT = 5;       // stronger drag inside fan streams
export const STREAM_DAMP_SHIFT = 4;    // smooth buoyant drag inside aimed streams
export const POOL_DAMP_SHIFT = 3;      // heavy drag while the treat is inside a splash pool
export const POOL_LIFT = 30;           // water buoyancy: vy += 30 per tick (net sink 54)
export const BUBBLE_RISE = 100;        // buoyant vy += 100 per tick (net +16)
export const BUBBLE_MAX_RISE = 1536;   // 1.5 u/s upward speed cap while bubbled
export const TREAT_R = SUB >> 1;       // default treat radius: 0.5 u
export const TREAT_R_HALF = TREAT_R >> 1;
export const STAR_R = Math.round(SUB * 0.55);
export const STALL_VEL = 61;           // ~0.06 u/s: below this counts as "still"
export const STALL_TICKS = 90;         // still this long (with nothing to do) => stalled
export const ROPE_PASSES = 6;          // constraint relaxation iterations per tick
export const BUMPER_NUM = 7;           // restitution 7/4 factor applied to inward velocity
export const BUMPER_DEN = 4;

export const w2s = (w) => Math.round(w * SUB); // world units   -> sub-units
export const v2s = (v) => Math.round(v * VEL); // world u/s     -> velocity units
export const s2w = (s) => s / SUB;             // sub-units     -> world units
export const s2v = (s) => s / VEL;             // velocity units-> world u/s

/** Exact integer square root: floor(sqrt(n)), deterministic, bounded. */
export function isqrt(n) {
  if (n <= 0) return 0;
  // Float sqrt is correctly rounded on all modern engines; the integer
  // correction loop below makes the result exact regardless.
  let x = Math.floor(Math.sqrt(n)) + 2;
  while (x * x > n) x = (x + Math.floor(n / x)) >> 1;
  while ((x + 1) * (x + 1) <= n) x++;
  while (x * x > n) x--;
  return x;
}

/** Kinematic slider anchor position for a tick: linear ping-pong p0 <-> p1. */
export function sliderPosition(s, tick) {
  const p = ((tick + s.phase) % s.period + s.period) % s.period;
  // triangle wave: num goes 0 -> period -> 0 over one period
  const num = p * 2 <= s.period ? p * 2 : (s.period - p) * 2;
  return {
    x: s.x0 + Math.trunc((s.x1 - s.x0) * num / s.period),
    y: s.y0 + Math.trunc((s.y1 - s.y0) * num / s.period),
  };
}

/** Attraction decreases to zero at the field edge and softens near the poles. */
function applyMagnet(body, magnet) {
  const dx = magnet.x - body.x;
  const dy = magnet.y - body.y;
  if (Math.abs(dx) >= magnet.radius || Math.abs(dy) >= magnet.radius) return;
  const distanceSquared = dx * dx + dy * dy;
  if (distanceSquared >= magnet.radius * magnet.radius || distanceSquared === 0) return;
  const distance = isqrt(distanceSquared);
  const pull = Math.trunc(magnet.strength * (magnet.radius - distance) / magnet.radius);
  const divisor = Math.max(TREAT_R, distance);
  body.vx += Math.trunc(dx * pull / divisor);
  body.vy += Math.trunc(dy * pull / divisor);
}

/** Flowing trickle: cancels gravity, centers the treat, and pushes it along the aimed vector. */
function applyStream(body, br, s) {
  const dir = s.dirs[s.aimIndex];
  if (!dir) return false;
  const dx = body.x - s.x;
  const dy = body.y - s.y;
  const along = Math.trunc((dx * dir.ndx + dy * dir.ndy) / 1024);
  if (along < -br || along > s.len + br) return false;
  const perp = Math.trunc((-dx * dir.ndy + dy * dir.ndx) / 1024);
  if (Math.abs(perp) > s.w + br) return false;
  body.vy += GRAVITY;
  body.vx += Math.trunc(s.strength * dir.ndx / 1024);
  body.vy += Math.trunc(s.strength * dir.ndy / 1024);
  const center = Math.max(-28, Math.min(28, Math.trunc(perp / 4096)));
  body.vx -= Math.trunc(center * (-dir.ndy) / 1024);
  body.vy -= Math.trunc(center * dir.ndx / 1024);
  return true;
}

/** Circle vs static capsule segment (ledge or ramp). */
function collideCircleSegment(body, br, seg, num, den) {
  const rr = br + seg.r;
  const minX = Math.min(seg.x0, seg.x1) - rr;
  const maxX = Math.max(seg.x0, seg.x1) + rr;
  const minY = Math.min(seg.y0, seg.y1) - rr;
  const maxY = Math.max(seg.y0, seg.y1) + rr;
  if (body.x < minX || body.x > maxX || body.y < minY || body.y > maxY) return false;

  const ax = seg.x0 >> 8;
  const ay = seg.y0 >> 8;
  const sx = (seg.x1 >> 8) - ax;
  const sy = (seg.y1 >> 8) - ay;
  const len2 = sx * sx + sy * sy;
  let cx = seg.x0;
  let cy = seg.y0;
  if (len2 > 0) {
    const px = (body.x >> 8) - ax;
    const py = (body.y >> 8) - ay;
    const proj = Math.max(0, Math.min(len2, px * sx + py * sy));
    cx = seg.x0 + Math.trunc((seg.x1 - seg.x0) * proj / len2);
    cy = seg.y0 + Math.trunc((seg.y1 - seg.y0) * proj / len2);
  }
  const dx = body.x - cx;
  const dy = body.y - cy;
  if (Math.abs(dx) >= rr || Math.abs(dy) >= rr) return false;
  const d2 = dx * dx + dy * dy;
  if (d2 >= rr * rr) return false;
  let d = isqrt(d2);
  let nx; let ny;
  if (d === 0) { d = 1; nx = 0; ny = 1024; }
  else { nx = Math.trunc((dx * 1024) / d); ny = Math.trunc((dy * 1024) / d); }
  body.x = cx + Math.trunc(nx * rr / 1024);
  body.y = cy + Math.trunc(ny * rr / 1024);
  const rv = Math.trunc((body.vx * nx + body.vy * ny) / 1024);
  if (rv < 0) {
    body.vx -= Math.trunc(rv * num * nx / (den * 1024));
    body.vy -= Math.trunc(rv * num * ny / (den * 1024));
    return true;
  }
  return false;
}

/** Circle vs circle dynamic collision with integer mass ratio. */
function collideCircles(a, ar, am, b, br, bm, num, den) {
  const rr = ar + br;
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  if (Math.abs(dx) >= rr || Math.abs(dy) >= rr) return false;
  const d2 = dx * dx + dy * dy;
  if (d2 >= rr * rr) return false;
  let d = isqrt(d2);
  let nx; let ny;
  if (d === 0) { d = 1; nx = 1024; ny = 0; }
  else { nx = Math.trunc((dx * 1024) / d); ny = Math.trunc((dy * 1024) / d); }
  const pen = rr - d;
  const totalM = am + bm;
  const sepA = Math.trunc(pen * bm / totalM);
  const sepB = pen - sepA;
  a.x += Math.trunc(nx * sepA / 1024);
  a.y += Math.trunc(ny * sepA / 1024);
  b.x -= Math.trunc(nx * sepB / 1024);
  b.y -= Math.trunc(ny * sepB / 1024);
  const rvx = a.vx - b.vx;
  const rvy = a.vy - b.vy;
  const rv = Math.trunc((rvx * nx + rvy * ny) / 1024);
  if (rv < 0) {
    const imp = Math.trunc(rv * num / den);
    a.vx -= Math.trunc(imp * bm * nx / (totalM * 1024));
    a.vy -= Math.trunc(imp * bm * ny / (totalM * 1024));
    b.vx += Math.trunc(imp * am * nx / (totalM * 1024));
    b.vy += Math.trunc(imp * am * ny / (totalM * 1024));
    return true;
  }
  return false;
}

/** Rope max-distance constraint on a body (slacks never push). */
function solveRopeConstraint(body, r) {
  const dx = body.x - r.wx;
  const dy = body.y - r.wy;
  const d2 = dx * dx + dy * dy;
  if (d2 <= r.len * r.len) return;
  const d = isqrt(d2) || 1;
  body.x = r.wx + Math.trunc(dx * r.len / d);
  body.y = r.wy + Math.trunc(dy * r.len / d);
  const nx = Math.trunc((dx * 1024) / d);
  const ny = Math.trunc((dy * 1024) / d);
  const rv = Math.trunc((body.vx * nx + body.vy * ny) / 1024);
  if (rv > 0) {
    body.vx -= Math.trunc(rv * nx / 1024);
    body.vy -= Math.trunc(rv * ny / 1024);
  }
}

/** Effective integer mass of a treat, scaling with radius^2 (normal = 2). */
function treatMass(T) {
  const r = T.r || TREAT_R;
  if (r === TREAT_R) return 2;
  const ratio = Math.trunc((r * 16) / TREAT_R);
  return Math.max(1, Math.trunc((ratio * ratio * 2) / 256));
}

/**
 * Advance the dynamic state by exactly one tick.
 * Mutates `state`; pushes event objects into `state.events`;
 * sets `state.outcome = {status, reason}` when a terminal condition is met.
 */
export function stepPhysics(state) {
  const ev = state.events;
  const treats = state.treats || [state.treat];
  const ledges = state.ledges || [];
  const boulders = state.boulders || [];
  const helpers = state.helpers || [];
  const blobs = state.blobs || [];
  const streams = state.streams || [];
  const gadgets = state.gadgets || [];
  const puddles = state.puddles || [];
  const pools = state.pools || [];
  const magnets = state.magnets || [];

  // 1. Kinematic sliders (deterministic in tick space).
  for (const s of state.sliders) {
    const p = sliderPosition(s, state.tick);
    s.x = p.x; s.y = p.y;
  }
  for (const r of state.ropes) {
    if (r.slider >= 0) {
      const s = state.sliders[r.slider];
      r.wx = s.x; r.wy = s.y;
    }
  }

  // 2. Forces & integration for each active treat.
  for (let ti = 0; ti < treats.length; ti++) {
    const T = treats[ti];
    if (T.delivered) continue;
    const tr = T.r || TREAT_R;

    T.vy -= GRAVITY;
    let bubbled = false;
    for (const b of state.bubbles) {
      if (b.state === 1 && (b.treatIdx === undefined || b.treatIdx === ti)) {
        bubbled = true;
        break;
      }
    }
    if (bubbled) {
      T.vy += BUBBLE_RISE;
      if (T.vy > BUBBLE_MAX_RISE) T.vy = BUBBLE_MAX_RISE;
    }
    let inFan = false;
    for (const f of state.fans) {
      if (!f.on) continue;
      if (T.x > f.x0 - tr && T.x < f.x1 + tr &&
          T.y > f.y0 - tr && T.y < f.y1 + tr) {
        T.vx += f.sx; T.vy += f.sy; inFan = true;
      }
    }
    let inStream = false;
    for (const st of streams) {
      if (applyStream(T, tr, st)) inStream = true;
    }
    for (const magnet of magnets) applyMagnet(T, magnet);
    let inPool = false;
    for (const p of pools) {
      if (T.x > p.x0 && T.x < p.x1 && T.y > p.y0 && T.y < p.y1) {
        T.vy += (p.lift !== undefined ? p.lift : POOL_LIFT);
        inPool = true;
        if (!p.wet) { p.wet = true; ev.push({ type: 'splash', id: p.id, x: T.x, y: T.y }); }
      }
    }
    const ds = inPool ? POOL_DAMP_SHIFT : inStream ? STREAM_DAMP_SHIFT : inFan ? FAN_DAMP_SHIFT : DAMP_SHIFT;
    T.vx -= T.vx >> ds;
    T.vy -= T.vy >> ds;

    // 3. Integrate position (exact: pos += vel).
    T.x += T.vx;
    T.y += T.vy;

    // Shallow pool floor catches the treat without sinking through the bottom.
    for (const p of pools) {
      if (p.floor && T.x > p.x0 && T.x < p.x1 && T.y < p.y0 + tr && T.y > p.y0 - tr * 2 && T.vy < 0) {
        T.y = p.y0 + tr;
        T.vy = Math.trunc(-T.vy / 4);
      }
    }
  }

  // Update pool wet flags once all treats have been checked.
  for (const p of pools) {
    let anyWet = false;
    for (const T of treats) {
      if (!T.delivered && T.x > p.x0 && T.x < p.x1 && T.y > p.y0 && T.y < p.y1) { anyWet = true; break; }
    }
    if (!anyWet) p.wet = false;
  }

  // 2b. Boulders and helper balls: gravity, air drag, integration.
  for (const bo of boulders) {
    if (bo.gone) continue;
    bo.vy -= GRAVITY;
    bo.vx -= bo.vx >> DAMP_SHIFT;
    bo.vy -= bo.vy >> DAMP_SHIFT;
    bo.x += bo.vx;
    bo.y += bo.vy;
  }
  for (const h of helpers) {
    if (!h.active) continue;
    h.vy -= GRAVITY;
    h.vx -= h.vx >> DAMP_SHIFT;
    h.vy -= h.vy >> DAMP_SHIFT;
    h.x += h.vx;
    h.y += h.vy;
  }

  // 3b. Rope catch: unattached catch-ropes latch when a treat enters their catch radius.
  for (const r of state.ropes) {
    if (r.cut || r.attached !== false || !r.catchR) continue;
    for (let ti = 0; ti < treats.length; ti++) {
      const T = treats[ti];
      if (T.delivered) continue;
      if (r.treatIdx >= 0 && r.treatIdx !== ti) continue;
      const dx = T.x - r.wx;
      const dy = T.y - r.wy;
      if (Math.abs(dx) > r.catchR || Math.abs(dy) > r.catchR) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 <= r.catchR * r.catchR) {
        const d = isqrt(d2) || (SUB >> 1);
        r.attached = true;
        r.treatIdx = ti;
        r.len = r.len > 0 ? Math.min(r.len, Math.max(SUB >> 1, d)) : Math.max(SUB >> 1, d);
        ev.push({ type: 'rope-catch', id: r.id, x: T.x, y: T.y });
        break;
      }
    }
  }

  // 4. Rope constraints (Gauss-Seidel, fixed order, max-distance only).
  for (let pass = 0; pass < ROPE_PASSES; pass++) {
    for (const r of state.ropes) {
      if (r.cut || r.attached === false) continue;
      if (r.helperIdx >= 0) {
        const h = helpers[r.helperIdx];
        if (h && h.active) solveRopeConstraint(h, r);
      } else {
        const T = treats[r.treatIdx || 0];
        if (T && !T.delivered) solveRopeConstraint(T, r);
      }
    }
  }

  // 5. Bumpers: static circles with 3/4 restitution.
  for (const b of state.bumpers) {
    for (const T of treats) {
      if (T.delivered) continue;
      const tr = T.r || TREAT_R;
      const rr = b.r + tr;
      const dx = T.x - b.x;
      const dy = T.y - b.y;
      if (Math.abs(dx) >= rr || Math.abs(dy) >= rr) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 >= rr * rr) continue;
      let d = isqrt(d2);
      let nx; let ny;
      if (d === 0) { d = 1; nx = 1024; ny = 0; }
      else { nx = Math.trunc((dx * 1024) / d); ny = Math.trunc((dy * 1024) / d); }
      T.x = b.x + Math.trunc(nx * rr / 1024);
      T.y = b.y + Math.trunc(ny * rr / 1024);
      const rv = Math.trunc((T.vx * nx + T.vy * ny) / 1024);
      if (rv < 0) {
        T.vx -= Math.trunc(rv * BUMPER_NUM * nx / (BUMPER_DEN * 1024));
        T.vy -= Math.trunc(rv * BUMPER_NUM * ny / (BUMPER_DEN * 1024));
        ev.push({ type: 'bumper', id: b.id, x: T.x, y: T.y });
      }
    }
    for (const bo of boulders) {
      if (bo.gone) continue;
      const rr = b.r + bo.r;
      const dx = bo.x - b.x;
      const dy = bo.y - b.y;
      if (Math.abs(dx) >= rr || Math.abs(dy) >= rr) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 >= rr * rr) continue;
      let d = isqrt(d2);
      let nx; let ny;
      if (d === 0) { d = 1; nx = 1024; ny = 0; }
      else { nx = Math.trunc((dx * 1024) / d); ny = Math.trunc((dy * 1024) / d); }
      bo.x = b.x + Math.trunc(nx * rr / 1024);
      bo.y = b.y + Math.trunc(ny * rr / 1024);
      const rv = Math.trunc((bo.vx * nx + bo.vy * ny) / 1024);
      if (rv < 0) {
        bo.vx -= Math.trunc(rv * 5 * nx / (4 * 1024));
        bo.vy -= Math.trunc(rv * 5 * ny / (4 * 1024));
      }
    }
  }

  // 5b. Ledges & ramps (solid for treats, boulders, and helper balls).
  for (const seg of ledges) {
    for (const T of treats) {
      if (!T.delivered) collideCircleSegment(T, T.r || TREAT_R, seg, 5, 4);
    }
    for (const bo of boulders) {
      if (!bo.gone) collideCircleSegment(bo, bo.r, seg, 9, 8);
    }
    for (const h of helpers) {
      if (h.active) collideCircleSegment(h, h.r, seg, 6, 4);
    }
  }

  // 5c. Dynamic body collisions: treats vs boulders, treats vs helpers, treats vs treats, boulders vs boulders, helpers vs boulders.
  for (let i = 0; i < treats.length; i++) {
    const A = treats[i];
    if (A.delivered) continue;
    const am = treatMass(A);
    const ar = A.r || TREAT_R;
    for (let j = i + 1; j < treats.length; j++) {
      const B = treats[j];
      if (!B.delivered) collideCircles(A, ar, am, B, B.r || TREAT_R, treatMass(B), 6, 4);
    }
    for (const bo of boulders) {
      if (bo.gone) continue;
      if (collideCircles(A, ar, am, bo, bo.r, bo.mass, 6, 4)) {
        ev.push({ type: 'boulder-hit', id: bo.id, x: bo.x, y: bo.y });
      }
    }
    for (const h of helpers) {
      if (!h.active) continue;
      if (collideCircles(A, ar, am, h, h.r, 2, 7, 4)) {
        ev.push({ type: 'bumper', id: h.id, x: A.x, y: A.y });
      }
    }
  }
  for (let i = 0; i < boulders.length; i++) {
    const A = boulders[i];
    if (A.gone) continue;
    for (let j = i + 1; j < boulders.length; j++) {
      const B = boulders[j];
      if (!B.gone) collideCircles(A, A.r, A.mass, B, B.r, B.mass, 5, 4);
    }
    for (const h of helpers) {
      if (h.active && collideCircles(h, h.r, 2, A, A.r, A.mass, 6, 4)) {
        ev.push({ type: 'boulder-hit', id: A.id, x: A.x, y: A.y });
      }
    }
  }

  // 5d. Puddles that become soft helper balls with their own rope on splash.
  for (const p of puddles) {
    if (p.triggered) continue;
    for (const T of treats) {
      if (T.delivered) continue;
      const tr = T.r || TREAT_R;
      if (T.x > p.x0 - tr && T.x < p.x1 + tr && T.y > p.y0 - tr && T.y < p.y1 + tr) {
        p.triggered = true;
        const cx = (p.x0 + p.x1) >> 1;
        const cy = (p.y0 + p.y1) >> 1;
        const hi = helpers.length;
        const helper = {
          id: p.helperId,
          x: cx,
          y: cy - tr,
          vx: T.vx >> 2,
          vy: 0,
          r: p.r,
          active: true,
        };
        helpers.push(helper);
        state.ropes.push({
          id: p.ropeId,
          ax: p.anchorX,
          ay: p.anchorY,
          slider: -1,
          len: p.ropeLen,
          cut: false,
          attached: true,
          catchR: 0,
          wx: p.anchorX,
          wy: p.anchorY,
          treatIdx: -1,
          helperIdx: hi,
        });
        if (T.vy < 0) T.vy = Math.trunc(-T.vy * 3 / 5);
        T.vx += p.kickX || 0;
        T.vy += p.kickY || 0;
        ev.push({ type: 'puddle-helper', id: p.id, helperId: p.helperId, ropeId: p.ropeId, x: cx, y: cy });
        break;
      }
    }
  }

  // 5e. Unlabeled twin-ring warp gadgets.
  for (const g of gadgets) {
    if (g.cool > 0) { g.cool--; continue; }
    for (const T of treats) {
      if (T.delivered) continue;
      const dax = T.x - g.ax; const day = T.y - g.ay;
      if (Math.abs(dax) < g.r && Math.abs(day) < g.r && dax * dax + day * day < g.r * g.r) {
        T.x = g.bx; T.y = g.by; g.cool = 36;
        ev.push({ type: 'gadget', id: g.id, x: g.bx, y: g.by });
        break;
      }
      const dbx = T.x - g.bx; const dby = T.y - g.by;
      if (Math.abs(dbx) < g.r && Math.abs(dby) < g.r && dbx * dbx + dby * dby < g.r * g.r) {
        T.x = g.ax; T.y = g.ay; g.cool = 36;
        ev.push({ type: 'gadget', id: g.id, x: g.ax, y: g.ay });
        break;
      }
    }
  }

  // 6. Bubbles: attach when a treat enters an idle bubble.
  for (const b of state.bubbles) {
    if (b.state === 0) {
      for (let ti = 0; ti < treats.length; ti++) {
        const T = treats[ti];
        if (T.delivered) continue;
        const dx = T.x - b.x;
        const dy = T.y - b.y;
        if (dx * dx + dy * dy < b.r * b.r) {
          b.state = 1;
          b.treatIdx = ti;
          ev.push({ type: 'bubble-attach', id: b.id, x: b.x, y: b.y });
          break;
        }
      }
    }
    if (b.state === 1) {
      const T = treats[b.treatIdx || 0];
      if (T && !T.delivered) { b.x = T.x; b.y = T.y; }
      else b.state = 2;
    }
  }

  // 6b. Growing / shrinking blobs: stick to a treat and slowly change its radius.
  for (const bl of blobs) {
    if (bl.state === 0) {
      for (let ti = 0; ti < treats.length; ti++) {
        const T = treats[ti];
        if (T.delivered) continue;
        const rr = bl.r + (T.r || TREAT_R);
        const dx = T.x - bl.x;
        const dy = T.y - bl.y;
        if (Math.abs(dx) < rr && Math.abs(dy) < rr && dx * dx + dy * dy < rr * rr) {
          for (const other of blobs) {
            if (other.state === 1 && other.treatIdx === ti) other.state = 2;
          }
          bl.state = 1;
          bl.treatIdx = ti;
          ev.push({ type: 'blob-attach', id: bl.id, x: T.x, y: T.y });
          break;
        }
      }
    }
    if (bl.state === 1) {
      const T = treats[bl.treatIdx || 0];
      if (T && !T.delivered) {
        bl.x = T.x; bl.y = T.y;
        const cur = T.r || TREAT_R;
        T.r = bl.mode === 'shrink'
          ? Math.max(bl.minR, cur - bl.rate)
          : Math.min(bl.maxR, cur + bl.rate);
      } else bl.state = 2;
    }
  }

  // 6c. Hidden friend: picked up on contact and carried home with the treat.
  if (state.friend) {
    const F = state.friend;
    if (!F.found) {
      for (let ti = 0; ti < treats.length; ti++) {
        const T = treats[ti];
        if (T.delivered) continue;
        const rr = F.r + (T.r || TREAT_R);
        const dx = T.x - F.x;
        const dy = T.y - F.y;
        if (Math.abs(dx) < rr && Math.abs(dy) < rr && dx * dx + dy * dy < rr * rr) {
          F.found = true;
          F.treatIdx = ti;
          ev.push({ type: 'friend-found', id: F.id, x: T.x, y: T.y });
          break;
        }
      }
    } else {
      const T = treats[F.treatIdx || 0];
      if (T && !T.delivered) { F.x = T.x; F.y = T.y; }
    }
  }

  // 7. Stars (collected by treats, boulders, or splash helper balls).
  for (const s of state.stars) {
    if (s.got) continue;
    for (const T of treats) {
      if (T.delivered) continue;
      const rr = STAR_R + (T.r || TREAT_R);
      const dx = T.x - s.x;
      const dy = T.y - s.y;
      if (dx * dx + dy * dy < rr * rr) {
        s.got = true;
        ev.push({ type: 'star', id: s.id, x: s.x, y: s.y });
        break;
      }
    }
    if (s.got) continue;
    for (const bo of boulders) {
      if (bo.gone) continue;
      const rr = STAR_R + bo.r;
      const dx = bo.x - s.x;
      const dy = bo.y - s.y;
      if (dx * dx + dy * dy < rr * rr) {
        s.got = true;
        ev.push({ type: 'star', id: s.id, x: s.x, y: s.y });
        break;
      }
    }
    if (s.got) continue;
    for (const h of helpers) {
      if (!h.active) continue;
      const rr = STAR_R + h.r;
      const dx = h.x - s.x;
      const dy = h.y - s.y;
      if (dx * dx + dy * dy < rr * rr) {
        s.got = true;
        ev.push({ type: 'star', id: s.id, x: s.x, y: s.y });
        break;
      }
    }
  }

  // 8. Hazards (checked before capture: danger wins a tie).
  for (const h of state.spikes) {
    for (const T of treats) {
      if (T.delivered) continue;
      const trHalf = (T.r || TREAT_R) >> 1;
      const rr = h.r + trHalf;
      const dx = T.x - h.x;
      const dy = T.y - h.y;
      if (dx * dx + dy * dy < rr * rr) {
        ev.push({ type: 'hazard', id: h.id, x: T.x, y: T.y });
        state.outcome = { status: 'lost', reason: 'hazard' };
        return;
      }
    }
  }

  // 9. Recipient capture (all treats must arrive).
  {
    const R = state.recipient;
    let remaining = 0;
    let lastDelivered = null;
    for (const T of treats) {
      if (T.delivered) continue;
      const dx = T.x - R.x;
      const dy = T.y - R.y;
      if (dx * dx + dy * dy < R.r * R.r) {
        T.delivered = true;
        lastDelivered = T;
        ev.push({ type: 'treat-delivered', id: T.id, x: T.x, y: T.y });
      } else {
        remaining++;
      }
    }
    if (remaining === 0 && lastDelivered) {
      ev.push({ type: 'delivered', x: lastDelivered.x, y: lastDelivered.y });
      state.outcome = { status: 'won', reason: 'delivered' };
      return;
    }
  }

  // 10. Bounds.
  const B = state.bounds;
  for (const bo of boulders) {
    if (!bo.gone && (bo.x < B.minX || bo.x > B.maxX || bo.y < B.minY || bo.y > B.maxY)) bo.gone = true;
  }
  for (const h of helpers) {
    if (h.active && (h.x < B.minX || h.x > B.maxX || h.y < B.minY || h.y > B.maxY)) h.active = false;
  }
  for (const T of treats) {
    if (T.delivered) continue;
    if (T.x < B.minX || T.x > B.maxX || T.y < B.minY || T.y > B.maxY) {
      ev.push({ type: 'out', x: T.x, y: T.y });
      state.outcome = { status: 'lost', reason: 'out-of-bounds' };
      return;
    }
  }

  // 11. Stall: all undelivered treats motionless with no remaining agency.
  let allStill = true;
  for (const T of treats) {
    if (T.delivered) continue;
    const v2 = T.vx * T.vx + T.vy * T.vy;
    if (v2 >= STALL_VEL * STALL_VEL) { allStill = false; break; }
  }
  if (allStill) state.still++;
  else state.still = 0;
  if (state.still > STALL_TICKS) {
    let agency = false;
    for (const r of state.ropes) if (!r.cut && r.attached !== false) { agency = true; break; }
    if (!agency) for (const b of state.bubbles) if (b.state === 1) { agency = true; break; }
    if (!agency) for (const st of streams) if (st.dirs.length > 1) { agency = true; break; }
    if (!agency) {
      const T = treats.find((t) => !t.delivered) || state.treat;
      ev.push({ type: 'stalled', x: T.x, y: T.y });
      state.outcome = { status: 'lost', reason: 'stalled' };
      return;
    }
  }
}
