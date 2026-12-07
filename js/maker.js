// maker.js — pure custom board builder, validator, presets, and share-code codec.
//
// Produces versioned shareable strings (`TT1:<base64url>`) with zero platform
// dependencies so Node unit tests and the StarHermit engine client share the
// exact same validation and serialization contract.

import { buildLevel, THEME_ORDER, validateLevelData } from './content.js';
import { hashHex } from './rng.js';

export const MAKER_VERSION = 1;
export const CODE_PREFIX = 'TT1:';

const LIMITS = {
  minX: -9, maxX: 9, minY: -6, maxY: 7.5,
  maxRopes: 6, maxStars: 5, maxItems: 6, maxName: 32,
};

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += B64[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += B64[n & 63];
  }
  return out;
}

function fromBase64Url(s) {
  const clean = String(s || '').trim().replace(/=+$/, '');
  if (!clean || /[^A-Za-z0-9\-_]/.test(clean)) return null;
  const out = [];
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64.indexOf(clean[i]);
    const b = i + 1 < clean.length ? B64.indexOf(clean[i + 1]) : -1;
    const c = i + 2 < clean.length ? B64.indexOf(clean[i + 2]) : -1;
    const d = i + 3 < clean.length ? B64.indexOf(clean[i + 3]) : -1;
    if (a < 0 || b < 0) return null;
    out.push(((a << 2) | (b >> 4)) & 255);
    if (c >= 0) out.push((((b & 15) << 4) | (c >> 2)) & 255);
    if (d >= 0) out.push((((c & 3) << 6) | d) & 255);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(out));
  } catch {
    return null;
  }
}

const r2 = (n) => Math.round(Number(n) * 100) / 100;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, r2(n)));

export function defaultDraft() {
  return {
    v: MAKER_VERSION,
    name: 'My Rope Room',
    theme: 'gumdrop',
    treat: { x: 0, y: 3.5 },
    recipient: { x: 0, y: -5 },
    ropes: [{ x: 0, y: 6.5 }],
    stars: [{ x: 0, y: 1.5 }, { x: 0, y: -1 }, { x: 0, y: -3 }],
    bubbles: [],
    bumpers: [],
    spikes: [],
    pools: [],
  };
}

export const MAKER_PRESETS = [
  {
    id: 'drop',
    draft: defaultDraft,
  },
  {
    id: 'swing',
    draft: () => ({
      v: MAKER_VERSION,
      name: 'Swing Toy',
      theme: 'taffy',
      treat: { x: -3.2, y: 3.5 },
      recipient: { x: 2.8, y: -5 },
      ropes: [{ x: 0, y: 6.2 }],
      stars: [{ x: -1.2, y: 1.8 }, { x: 0.8, y: 1.2 }, { x: 2.2, y: -2.2 }],
      bubbles: [],
      bumpers: [],
      spikes: [],
      pools: [],
    }),
  },
  {
    id: 'splash',
    draft: () => ({
      v: MAKER_VERSION,
      name: 'Splash Table',
      theme: 'fizz',
      treat: { x: 0, y: 3.7 },
      recipient: { x: 0, y: -5.2 },
      ropes: [{ x: 0, y: 6.5 }],
      stars: [{ x: 0, y: 1.6 }, { x: 0, y: -1 }, { x: 0, y: -3 }],
      bubbles: [],
      bumpers: [],
      spikes: [],
      pools: [{ x: 0, y: -1, w: 5.5, h: 1.8 }],
    }),
  },
];

function cleanPoint(p) {
  if (!p || typeof p !== 'object' || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) return null;
  return { x: clamp(p.x, LIMITS.minX, LIMITS.maxX), y: clamp(p.y, LIMITS.minY, LIMITS.maxY) };
}

export function normalizeDraft(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'bad-draft' };
  const name = String(raw.name || 'Custom Board').trim().slice(0, LIMITS.maxName) || 'Custom Board';
  const theme = THEME_ORDER.includes(raw.theme) ? raw.theme : 'gumdrop';
  const treat = cleanPoint(raw.treat);
  const recipient = cleanPoint(raw.recipient);
  if (!treat || !recipient) return { ok: false, error: 'missing-endpoints' };
  const ropes = (Array.isArray(raw.ropes) ? raw.ropes : []).map(cleanPoint).filter(Boolean).slice(0, LIMITS.maxRopes);
  if (ropes.length === 0) return { ok: false, error: 'needs-rope' };
  const stars = (Array.isArray(raw.stars) ? raw.stars : []).map(cleanPoint).filter(Boolean).slice(0, LIMITS.maxStars);
  const bubbles = (Array.isArray(raw.bubbles) ? raw.bubbles : []).map(cleanPoint).filter(Boolean).slice(0, LIMITS.maxItems);
  const bumpers = (Array.isArray(raw.bumpers) ? raw.bumpers : []).map(cleanPoint).filter(Boolean).slice(0, LIMITS.maxItems);
  const spikes = (Array.isArray(raw.spikes) ? raw.spikes : []).map(cleanPoint).filter(Boolean).slice(0, LIMITS.maxItems);
  const pools = (Array.isArray(raw.pools) ? raw.pools : [])
    .map((p) => {
      const pt = cleanPoint(p);
      if (!pt) return null;
      const w = clamp(p.w !== undefined ? p.w : 5, 1.5, 10);
      const h = clamp(p.h !== undefined ? p.h : 1.8, 0.8, 4);
      return { x: pt.x, y: pt.y, w, h };
    })
    .filter(Boolean)
    .slice(0, LIMITS.maxItems);
  return {
    ok: true,
    draft: { v: MAKER_VERSION, name, theme, treat, recipient, ropes, stars, bubbles, bumpers, spikes, pools },
  };
}

export function draftToLevel(raw) {
  const norm = normalizeDraft(raw);
  if (!norm.ok) return norm;
  const d = norm.draft;
  const mechanics = ['cut'];
  if (d.ropes.length > 1) mechanics.push('multi-rope');
  if (d.stars.length) mechanics.push('stars');
  if (d.bubbles.length) mechanics.push('bubble');
  if (d.bumpers.length) mechanics.push('bumper');
  if (d.spikes.length) mechanics.push('spikes');
  if (d.pools.length) mechanics.push('pool');
  const id = 'custom-' + hashHex(JSON.stringify(d)).slice(0, 8);
  const level = buildLevel({
    id,
    name: d.name,
    seed: id,
    theme: d.theme,
    mechanics,
    par: { actions: d.ropes.length, seconds: 15 },
    layout: {
      treat: { x: d.treat.x, y: d.treat.y },
      recipient: { x: d.recipient.x, y: d.recipient.y, r: 1.2 },
      ropes: d.ropes.map((r, i) => ({ id: 'rope-' + i, x: r.x, y: r.y })),
      stars: d.stars.map((s, i) => ({ id: 'star-' + i, x: s.x, y: s.y })),
      bubbles: d.bubbles.map((b, i) => ({ id: 'bubble-' + i, x: b.x, y: b.y })),
      bumpers: d.bumpers.map((b, i) => ({ id: 'bumper-' + i, x: b.x, y: b.y, r: 0.85 })),
      spikes: d.spikes.map((s, i) => ({ id: 'spike-' + i, x: s.x, y: s.y, r: 0.7 })),
      pools: d.pools.map((p, i) => ({ id: 'pool-' + i, x: p.x, y: p.y, w: p.w, h: p.h })),
    },
    solution: [],
  });
  const errs = validateLevelData(level);
  if (errs.length) return { ok: false, error: errs[0] };
  return { ok: true, draft: d, level };
}

export function encodeBoard(raw) {
  const norm = normalizeDraft(raw);
  if (!norm.ok) return null;
  const d = norm.draft;
  const payload = {
    v: d.v, n: d.name, t: d.theme,
    tr: [d.treat.x, d.treat.y],
    rc: [d.recipient.x, d.recipient.y],
    rp: d.ropes.map((r) => [r.x, r.y]),
    ...(d.stars.length ? { st: d.stars.map((s) => [s.x, s.y]) } : {}),
    ...(d.bubbles.length ? { bb: d.bubbles.map((b) => [b.x, b.y]) } : {}),
    ...(d.bumpers.length ? { bm: d.bumpers.map((b) => [b.x, b.y]) } : {}),
    ...(d.spikes.length ? { sp: d.spikes.map((s) => [s.x, s.y]) } : {}),
    ...(d.pools.length ? { pl: d.pools.map((p) => [p.x, p.y, p.w, p.h]) } : {}),
  };
  return CODE_PREFIX + toBase64Url(JSON.stringify(payload));
}

export function decodeBoard(code) {
  if (typeof code !== 'string') return { ok: false, error: 'bad-code' };
  const trimmed = code.trim();
  if (!trimmed.startsWith(CODE_PREFIX)) return { ok: false, error: 'bad-prefix' };
  const json = fromBase64Url(trimmed.slice(CODE_PREFIX.length));
  if (!json) return { ok: false, error: 'bad-encoding' };
  let p;
  try { p = JSON.parse(json); } catch { return { ok: false, error: 'bad-json' }; }
  if (!p || typeof p !== 'object' || p.v !== MAKER_VERSION) return { ok: false, error: 'bad-version' };
  const pt = (a) => (Array.isArray(a) && a.length >= 2 ? { x: a[0], y: a[1] } : null);
  const draft = {
    v: MAKER_VERSION,
    name: p.n,
    theme: p.t,
    treat: pt(p.tr),
    recipient: pt(p.rc),
    ropes: Array.isArray(p.rp) ? p.rp.map(pt).filter(Boolean) : [],
    stars: Array.isArray(p.st) ? p.st.map(pt).filter(Boolean) : [],
    bubbles: Array.isArray(p.bb) ? p.bb.map(pt).filter(Boolean) : [],
    bumpers: Array.isArray(p.bm) ? p.bm.map(pt).filter(Boolean) : [],
    spikes: Array.isArray(p.sp) ? p.sp.map(pt).filter(Boolean) : [],
    pools: Array.isArray(p.pl)
      ? p.pl.map((a) => (Array.isArray(a) && a.length >= 4 ? { x: a[0], y: a[1], w: a[2], h: a[3] } : null)).filter(Boolean)
      : [],
  };
  return draftToLevel(draft);
}
