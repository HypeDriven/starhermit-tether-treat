import assert from 'node:assert/strict';
import { createGame, applyCommand, step, scoreOf, buildEnvelope, verifyReplay, TREAT_R } from '../js/rules.js';
import { validateLevelData, runSolution, wishForLevel, buildLevel } from '../js/content.js';
import {
  TUTORIALS, LEVELS, CHALLENGES, PRACTICE_BOARDS,
  MAGNET_PRACTICE, POOL_PRACTICE, BOULDER_PRACTICE, CATCH_PRACTICE,
  FRIEND_PRACTICE, GADGET_PRACTICE, BLOB_PRACTICE, STREAM_PRACTICE,
  TWIN_PRACTICE, PUDDLE_PRACTICE,
} from '../js/levels.js';
import { encodeBoard, decodeBoard, MAKER_PRESETS, defaultDraft } from '../js/maker.js';

// Positional argument selects a single level id; flags (e.g. --levels-only,
// used by `npm run validate`) must not be mistaken for a level id.
const only = process.argv.slice(2).find((a) => !a.startsWith('-')) || null;
let pass = 0; let fail = 0; const failures = [];
function check(cond, msg = 'check') { if (cond) pass++; else { fail++; failures.push(msg); } }

// rules: legal actions, terminal states, scoring
for (const group of [['learn', TUTORIALS], ['journey', LEVELS], ['challenge', CHALLENGES], ['practice', PRACTICE_BOARDS]]) {
  for (const level of group[1]) {
    if (only && level.id !== only) continue;
    const mods = level.modifiers && Object.keys(level.modifiers).length ? level.modifiers : undefined;
    const errs = validateLevelData(level);
    check(errs.length === 0, `${level.id} validate: ${errs.join(', ')}`);
    const res = runSolution(level, { modifiers: mods });
    check(res.ok, `${level.id} solution: ${res.error || 'failed'}`);
    check(res.ticks < level.maxSeconds * 120, `${level.id} bounded`);
    const sc = scoreOf(res.state);
    check(sc.delivered && sc.total > 0, `${level.id} scored`);
    const st = createGame(level, { modifiers: mods });
    step(st);
    const bad = applyCommand(st, { id: 'bad', type: 'cut', target: 'nonexistent' });
    check(!bad.ok && bad.reason === 'no-such-rope', `${level.id} illegal cut`);
  }
}

// Verify every authored workshop practice board's signature mechanic, replay & mirror.
if (!only) {
  for (const board of PRACTICE_BOARDS) {
    const res = runSolution(board);
    assert.equal(res.ok, true, `${board.id} solution ok`);
    assert.equal(res.stars, 3, `${board.id} collects 3 stars`);
    assert.equal(verifyReplay(board, buildEnvelope(res.state, { build: 'test', startedAt: 0 })).ok, true, `${board.id} replay`);
    const mir = runSolution(board, { modifiers: { mirrorX: true } });
    assert.equal(mir.ok, true, `${board.id} mirror ok`);
    assert.equal(mir.stars, 3, `${board.id} mirror 3 stars`);
    pass += 5;
  }

  // Magnet Bend: fails without magnet
  assert.equal(runSolution({ ...MAGNET_PRACTICE, layout: { ...MAGNET_PRACTICE.layout, magnets: [] } }).state.reason, 'hazard');
  // Splash Pool: water slows the treat before second cut launches it back out
  const wet = runSolution(POOL_PRACTICE);
  const dry = runSolution({ ...POOL_PRACTICE, layout: { ...POOL_PRACTICE.layout, pools: [] } });
  assert.ok(wet.ticks > dry.ticks + 30, `pool slows treat (${wet.ticks} vs ${dry.ticks})`);
  // Boulder Shove: boulder moves off the ledge and grabs the ramp star
  const boulderRes = runSolution(BOULDER_PRACTICE);
  assert.ok(boulderRes.state.boulders[0].x > BOULDER_PRACTICE.layout.boulders[0].x * 122880 + 122880, 'boulder was shoved');
  // Rope Catch: unattached catch rope rejects early cut and catches mid-swing
  const catchSt = createGame(CATCH_PRACTICE);
  assert.equal(applyCommand(catchSt, { id: 'early', type: 'cut', target: 'rope-1' }).reason, 'not-attached');
  // Friend Hideout: hidden friend brought home adds friend bonus
  const friendRes = runSolution(FRIEND_PRACTICE);
  assert.equal(friendRes.score.friendFound, 'pip');
  assert.ok(friendRes.score.components.some((c) => c.key === 'friend' && c.amount === 150));
  // Odd Room: unlabeled gadget warps treat clear of spike; fails without it
  assert.equal(runSolution({ ...GADGET_PRACTICE, layout: { ...GADGET_PRACTICE.layout, gadgets: [] } }).state.reason, 'hazard');
  // Growing Blob: shrink blob fits tight spike gap (fails without it); grow blob enlarges treat radius
  assert.equal(runSolution({ ...BLOB_PRACTICE, layout: { ...BLOB_PRACTICE.layout, blobs: [] } }).state.reason, 'hazard');
  const growBoard = buildLevel({
    id: 'grow-test', name: 'Grow Test', theme: 'fizz', mechanics: ['cut', 'blob'],
    layout: {
      treat: { x: 0, y: 4 }, ropes: [{ id: 'rope-0', x: 0, y: 6.5 }],
      blobs: [{ id: 'b0', x: 0, y: 2.5, mode: 'grow', rate: 0.01, maxR: 0.9 }],
      recipient: { x: 0, y: -5, r: 1.3 },
    },
    solution: [{ tick: 10, do: { type: 'cut', id: 'rope-0' } }],
  });
  const growRes = runSolution(growBoard);
  assert.equal(growRes.ok, true);
  assert.ok(growRes.state.treat.r > TREAT_R, 'grow blob enlarges treat');
  // Stream Ride: aiming stream delivers; unaimed misses
  const unAimed = runSolution({ ...STREAM_PRACTICE, solution: [{ tick: 40, do: { type: 'cut', id: 'rope-0' } }] });
  assert.equal(unAimed.ok, false);
  // Twin Treats: both treats must arrive (cutting only one rope stalls/times out)
  const oneCutTwin = runSolution({ ...TWIN_PRACTICE, solution: [{ tick: 120, do: { type: 'cut', id: 'rope-0' } }] });
  assert.equal(oneCutTwin.ok, false);
  // Splash Helper: puddle creates helper ball + cuttable rope on splash
  const puddleRes = runSolution(PUDDLE_PRACTICE);
  assert.equal(puddleRes.state.puddles[0].triggered, true);
  assert.equal(puddleRes.state.helpers.length, 1);
  assert.ok(puddleRes.state.ropes.some((r) => r.id === 'helper-rope-0' && r.cut));

  // Second Wish: every Journey board's wish is provably achievable by its authored solution
  for (const lv of LEVELS) {
    const wish = wishForLevel(lv);
    assert.ok(wish, `wish exists for ${lv.id}`);
    const wr = runSolution(lv, { modifiers: { moveLimit: wish.moveLimit, requireStars: wish.requireStars, noUndo: true } });
    assert.equal(wr.ok, true, `wish solvable for ${lv.id}: ${wr.error || ''}`);
    pass++;
  }

  // Board Maker: encode/decode round-trip, presets playable, malformed codes rejected
  for (const preset of MAKER_PRESETS) {
    const d = preset.draft();
    const code = encodeBoard(d);
    assert.ok(code && code.startsWith('TT1:'));
    const dec = decodeBoard(code);
    assert.equal(dec.ok, true);
    assert.equal(dec.draft.name, d.name);
    const st = createGame(dec.level);
    assert.equal(st.ropes.length, d.ropes.length);
    pass++;
  }
  const dropCode = encodeBoard(defaultDraft());
  const dropLevel = decodeBoard(dropCode).level;
  const dropState = createGame(dropLevel);
  assert.equal(applyCommand(dropState, { id: 'c1', type: 'cut', target: 'rope-0' }).ok, true);
  for (let i = 0; i < 400 && dropState.status === 'active'; i++) step(dropState);
  assert.equal(dropState.status, 'won');
  assert.equal(decodeBoard('garbage').ok, false);
  assert.equal(decodeBoard('TT1:!!!').ok, false);
  pass += 14;
}

console.log(`\n${pass} passed, ${fail} failed`);
if (failures.length) console.log('failures:\n - ' + failures.join('\n - '));
process.exit(fail ? 1 : 0);
