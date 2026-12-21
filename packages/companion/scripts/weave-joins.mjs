// The living body's joins (F336, 12-21): which frame of a movement leads into which frame of the next, so that he need not
// come to a stop in a standing pose between them (brain.mjs, joinStep), and two clips cut from frames already in the
// atlases: `run`, 奶盖's jump-down looped from its landing (30) back into its take-off (1); `launch`, the first frames of her
// leap-catch, up out of the crouch into the run. The exported world.json has none of this; run this on it after an export:
//   node scripts/weave-joins.mjs        (writes assets/skins/xianxian-director/world.json; a second run changes nothing)
// How the frames were chosen: every frame drawn small (60 x 60, his paws' anchor at the same place), coverage and shade
// compared, he may move on a few canvas px (the second number); of the pairs that lie as close as neighbouring frames do,
// the one that leaves out the most standing still; then by eye, for what a small outline cannot tell (12-21: off the pin into
// the turn at 18 lay closest, and he was suddenly seen from behind; at 12 his head is still where it was). test/living-world-joins.browser.mjs measures them again on the atlases.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const CLIPS = {
  run: { from: 'jump-down', cut: [6, 41], fps: 16, speed: 4.7, kind: 'transition', frm: 'ST', to: 'ST', takeoff: 7, landing: 19, loopAt: 30, loopTo: 1 },
  launch: { from: 'leap-catch', cut: [1, 6], fps: 16, speed: 2.6, kind: 'transition', frm: 'CROUCH', to: 'ST' },
};
/** the first frame that moves, for a clip entered from its standing pose */
export const ENTER = { 'ss-to-ws': 10, 'fs-to-ws': 8, 'ws-turn': 9, 'ws-to-crouch': 2, 'ball-pounce': 2, 'leap-catch': 1, 'ball-bat': 4 };
/** [from this frame on, the hub it is making for, { next clip: [its frame, canvas px he moves on by, the height he comes in with] }] */
export const JOINS = {
  'ss-to-ws': [[31, 'ST', { 'walk-start': [0, -8], run: [0, 0], 'ws-to-crouch': [1, -8], 'ws-turn': [13, 0] }]],
  'fs-to-ws': [[45, 'ST', { 'walk-start': [0, -8], run: [0, 0], 'ws-to-crouch': [0, -8], 'ws-turn': [7, -8] }]],
  'ws-turn': [[36, 'ST', { 'walk-start': [0, -8], run: [0, 0], 'ws-to-crouch': [4, -8] }]],   // drawn facing the other way by then
  run: [
    [25, 'ST', { 'ball-pounce': [14, 16, 1.08], 'leap-catch': [3, 8] }],
    [28, 'ST', { 'ws-to-crouch': [8, 0] }],   // out of the landing straight down, not up first (at 30 into 5, closer, he stood up in between)
    [30, 'ST', { run: [1, 8], 'ws-to-crouch': [5, 0], 'ball-pounce': [14, -8, 1.18] }],
    [32, 'ST', { 'ws-turn': [9, 0], 'ws-to-crouch': [4, 0] }],
  ],
  'ws-to-crouch': [
    [13, 'CROUCH', { 'ball-pounce': [6, 8], 'leap-catch': [2, 0], launch: [1, 0] }],
    [15, 'CROUCH', { 'ball-pounce': [2, 0], 'leap-catch': [1, 0], launch: [0, 0] }],
    [18, 'CROUCH', { 'ball-pounce': [2, 0], 'leap-catch': [1, 0], launch: [0, 0], 'crouch-wait': [0, 0] }],
  ],
  launch: [[4, 'ST', { run: [5, 8] }]],
  'ball-pounce': [[38, 'PIN', { 'pounce-to-ss': [0, 8], 'ball-pounce': [10, 8] }]],
  'leap-catch': [[30, 'PIN', { 'pounce-to-ss': [1, 0] }]],
  'pounce-to-ss': [
    [5, 'UP', { run: [3, 0] }], [6, 'UP', { run: [3, -8], 'ws-turn': [12, -24] }], [7, 'UP', {}],
    [12, 'SS', { 'ss-to-loaf': [7, 0], 'ball-bat': [7, 0], 'ss-to-ws': [13, -8] }],
  ],
  'ball-bat': [[36, 'SS', { 'ss-to-ws': [14, 0, 0.9] }], [42, 'SS', { 'ss-to-ws': [10, 0] }]],
  'loaf-to-ss': [[21, 'SS', { 'ss-to-ws': [13, -16] }]],
};

export function weave(world) {
  const clips = Object.fromEntries(Object.entries(world.clips).filter(([name]) => !CLIPS[name]).map(([name, { enter, joins, ...clip }]) => [name, clip]));
  for (const [name, { from, cut, ...rest }] of Object.entries(CLIPS)) clips[name] = { frames: clips[from].frames.slice(...cut), ...rest };
  for (const [name, frame] of Object.entries(ENTER)) clips[name].enter = frame;
  for (const [name, joins] of Object.entries(JOINS)) clips[name].joins = joins;
  return { ...world, clips };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = new URL('../assets/skins/xianxian-director/world.json', import.meta.url), text = await readFile(file, 'utf8');
  // the export writes its floats as 1.0 and -0.0, which JSON.parse forgets: put the woven clips into its own text
  const at = text.indexOf('"clips":{'), world = JSON.parse(text), woven = weave(world);
  let out = text;
  if (at < 0) throw new Error('no clips in world.json');
  for (const [name, clip] of Object.entries(woven.clips)) {
    const head = `${JSON.stringify(name)}:{`, start = out.indexOf(head, at), extra = [clip.enter != null && `"enter":${clip.enter}`, clip.joins && `"joins":${JSON.stringify(clip.joins)}`].filter(Boolean).join(',');
    if (CLIPS[name]) {
      const body = `${head}${JSON.stringify({ ...clip, joins: undefined }).slice(1, -1)}${extra ? `,${extra}` : ''}}`;
      if (start >= 0) { const end = closing(out, start + head.length - 1); out = out.slice(0, start) + body + out.slice(end + 1); }
      else { const end = closing(out, at + '"clips":'.length); out = `${out.slice(0, end)},${body}${out.slice(end)}`; }
      continue;
    }
    const end = closing(out, start + head.length - 1), was = out.slice(start, end).replace(/,"(?:enter":\d+|joins":\[\[.*\]\])/gu, '');
    out = out.slice(0, start) + was + (extra ? `,${extra}` : '') + out.slice(end);
  }
  if (JSON.stringify(JSON.parse(out)) !== JSON.stringify(woven)) throw new Error('the text and the woven data differ');
  if (out !== text) await writeFile(file, out);
  console.log(out === text ? 'unchanged' : 'woven');
}
/** the index of the brace that closes the one at `open` (no braces inside this file's strings) */
function closing(text, open) { let depth = 0; for (let i = open; i < text.length; i++) { if (text[i] === '{') depth++; else if (text[i] === '}' && !--depth) return i; } throw new Error('unbalanced'); }
