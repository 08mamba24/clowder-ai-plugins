// The joins (12-21) measured on the drawings: a clip he leaves half way through and the frame of the next one he enters must
// lie as close as neighbouring frames of one movement do, or he would flicker from pose to pose. Neighbours differ by up to
// 0.29 in his turn and 0.43 in his leap; so 0.3 for what he does standing, 0.5 where he is springing or running flat out.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { WORLD } from './living-world-fixture.mjs';

const FAST = new Set(['run>ball-pounce', 'run>ws-to-crouch', 'run>leap-catch', 'ball-pounce>ball-pounce', 'launch>run', 'pounce-to-ss>run', 'pounce-to-ss>ws-turn', 'run>run']);

test('every join is as close as two neighbouring frames', async () => {
  const skin = new URL('../assets/skins/xianxian-director/', import.meta.url);
  const atlases = await Promise.all(WORLD.atlases.map(async name => `data:image/webp;base64,${(await readFile(new URL(name, skin))).toString('base64')}`));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const gaps = await page.evaluate(async ({ world, sources }) => {
      const N = 60, z = N / 480, images = await Promise.all(sources.map(async src => { const im = new Image(); im.src = src; await im.decode(); return im; }));
      const canvas = Object.assign(document.createElement('canvas'), { width: N, height: N }), g = canvas.getContext('2d', { willReadFrequently: true });
      const pose = (name, i, mirrored = false) => {
        const [ax, ay, w, h, ox, oy, atlas] = world.frames[world.clips[name].frames[i]], s = world.scale;
        g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, N, N); if (mirrored) g.setTransform(-1, 0, 0, 1, N, 0);
        g.drawImage(images[atlas || 0], ax, ay, w, h, ox * z, oy * z, w / s * z, h / s * z);
        const d = g.getImageData(0, 0, N, N).data, out = new Float32Array(N * N * 2);
        for (let k = 0; k < N * N; k++) { const a = d[k * 4 + 3]; out[k * 2] = a; out[k * 2 + 1] = (d[k * 4] + d[k * 4 + 1] + d[k * 4 + 2]) / 3 * a / 255; }
        return out;
      };
      const gap = (a, b, shift) => {   // b moved on by shift small px
        let diff = 0, area = 0;
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) for (let c = 0; c < 2; c++) {
          const p = a[(y * N + x) * 2 + c], q = x - shift >= 0 && x - shift < N ? b[(y * N + x - shift) * 2 + c] : 0; diff += Math.abs(p - q); if (!c) area += p;
        }
        return diff / (2 * area);
      };
      const out = [];
      for (const [name, clip] of Object.entries(world.clips)) for (const [at, , into] of clip.joins || []) for (const [to, [frame, dx]] of Object.entries(into))
        out.push({ join: `${name}>${to}`, at, frame, gap: gap(pose(name, at, name === 'ws-turn'), pose(to, frame), Math.round(dx * z)) });
      for (const [name, clip] of Object.entries(world.clips)) if (clip.enter) out.push({ join: `${name} enters`, at: 0, frame: clip.enter, gap: gap(pose(name, 0), pose(name, clip.enter), 0) });
      return out;
    }, { world: WORLD, sources: atlases });
    assert.ok(gaps.length > 40, `${gaps.length} joins measured`);
    const wide = gaps.filter(q => q.gap > (FAST.has(q.join) ? 0.5 : 0.3)).map(q => `${q.join} ${q.at}>${q.frame}: ${q.gap.toFixed(2)}`);
    assert.deepEqual(wide, []);
  } finally {
    await browser.close();
  }
});
