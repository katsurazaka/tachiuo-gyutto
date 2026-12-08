// バランス確認用シミュレーション： node tools/sim.mjs
// ブラウザなしで game.js を読み込み、いくつかの操作パターンで4ステージを通して点数を出す。
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = fs.readFileSync(path.join(root, 'game.js'), 'utf8');

// 何をしても何もしない Canvas もどき
const noop = new Proxy(function () {}, {
  get: (t, k) => (k === 'width' || k === 'height' ? 1 : noop),
  set: () => true,
  apply: () => noop,
});

function load(search) {
  const fakeCanvas = () => ({ width: 1, height: 1, getContext: () => noop });
  const win = {
    location: { search, origin: 'http://localhost', pathname: '/' },
    document: { getElementById: () => null, createElement: fakeCanvas, addEventListener() {} },
    navigator: {},
    performance: { now: () => 0 },
    URLSearchParams,
    Math, console,
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(src, win);
  return win.TachiuoGyutto;
}

function run(name, strategy, search = '') {
  const T = load(search);
  const { G, update, startGame, nextStage } = T._internal;
  const dt = T.CONFIG.dt;
  startGame();
  const hist = [];
  let t = 0;
  while (G.state !== 'final' && t < 120) {
    if (G.state === 'shot') strategy(G, T, hist, t);
    if (G.state === 'photo') {
      // シャッター時に首元(neck)と胴体(body)のどちらを握っていたか
      const r = G.results[G.results.length - 1];
      r.neck = G.holders.filter((h) => !h.dropped).map((h) => (h.bodyT < 0.5 ? 'neck' : 'body')).join('/');
      nextStage();
    }
    update(dt);
    t += dt;
  }
  const rows = G.results.map((r) =>
    `  ${r.title.padEnd(10, '　')} score ${String(r.score).padStart(3)}  beauty ${String(r.beauty).padStart(3)}  pose ${r.pose.toFixed(2)}  stab ${r.stab.toFixed(2)}  dmg ${r.gyutto ?? '-'}  dropped ${r.dropped}  grip@ ${r.neck || '-'}  "${r.caption}"`);
  const total = G.results.reduce((s, r) => s + r.score, 0);
  console.log(`\n[${name}] total ${total}`);
  console.log(rows.join('\n'));
}

// 何もしない
run('何もしない', (G) => { for (const h of G.holders) h.pressing = false; });
// 押しっぱなし（上げない）
run('押しっぱなし', (G) => { for (const h of G.holders) h.pressing = true; });
// 理想的なbot
run('bot', () => {}, '?bot=1');

// 人間っぽい：0.15秒遅れで判断、余裕をランダムに、手は0.7秒かけて上げる
function human(delay, margin) {
  return (G, T, hist) => {
    const st = T.STAGES[G.stageIdx];
    hist.push(G.holders.map((h) => ({ grip: h.grip, need: h.need })));
    const lag = Math.round(delay / T.CONFIG.dt);
    const past = hist[Math.max(0, hist.length - 1 - lag)];
    G.holders.forEach((h, i) => {
      const p = past[i] || { grip: h.grip, need: h.need };
      const m = margin + (Math.random() - 0.5) * 0.06;
      if (p.grip < p.need + m) h.pressing = true;
      else if (p.grip > p.need + m + 0.1) h.pressing = false;
      // ガイドに頭を合わせる（滑った分だけ手を上げる）
      const goal = h.target - (h.guide.s - h.s) * h.seg;
      if (G.phase !== 'receive') h.hand.target += (goal - h.hand.target) * Math.min(1, T.CONFIG.dt / 0.25);
    });
  };
}
run('人間（反応0.15秒）', human(0.15, 0.08));
// 両手を同じリズムで押す（左右の平均を見て判断）
run('両手同じリズム（反応0.15秒）', (G, T, hist) => {
  const both = human(0.15, 0.08);
  both(G, T, hist);
  if (G.holders.length === 2) G.holders[1].pressing = G.holders[0].pressing =
    (G.holders[0].grip + G.holders[1].grip) / 2 < (G.holders[0].need + G.holders[1].need) / 2 + 0.08;
});
run('人間（反応0.25秒）', human(0.25, 0.1));
