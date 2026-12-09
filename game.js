/* ギュッ — タチウオ記念撮影ゲーム
 * 外部ライブラリなし / Canvas 2D / 論理解像度 360x640
 * ?debug=1 … 握力・必要握力・潰れライン・ダメージを表示
 * ?bot=1   … 自動操作（バランス確認用）
 * ?stage=N … ステージNから開始（1〜4）
 */
(() => {
'use strict';

const W = 360, H = 640, CX = 180, GROUND_Y = 612;

// ===================================================================
// 調整値
// ===================================================================
const CONFIG = {
  dt: 1 / 120,

  // 握力
  riseRate: 0.9,        // 押している間 /s
  decayRate: 1.2,       // 離している間 /s

  // 滑り：need = mass*(g + accUp + sway + thrash) / (mu * handFactor * K)
  gravity: 9.8,
  K: 9.8,
  muBase: 1.0,
  slimePerSec: 0.015,   // ぬめり：mu が毎秒この割合で下がる
  rainMu: 0.85,         // 雨のとき mu に掛ける
  handFactor: { two: 1.8, one: 1.0 },
  slipBase: 0.45,       // 滑り始めの速さ（節/s）
  slipSpeed: 4.5,       // (need - grip) に比例して追加（節/s）
  gripStartFrac: 0.3,   // 握り始めの位置（頭から何割）。滑ると頭の方へずれる
  guideFrac: 0.3,       // ガイド（目標の形）を作るときの握る位置。target はこの位置で握ったときの手の高さ
  headSegs: 0.9,        // 拳と顔の間に必要な長さ（節）。顔がしっかり見えなくなったら落下
  // 握る位置による滑りやすさ：胴体は滑りやすい（首元は普通）
  neckFrac: 0.4,        // 握り始め〜落ちる位置のうち、頭側のこの割合が首元（残りが胴体）
  muBody: 0.85,         // 胴体を握っているときの mu の倍率（首元との境目はなめらかに変わる）
  fistHalf: 12.5,       // 拳の半分の高さ(px)
  bendAt: 50,           // 写真の瞬間に damage がこれ以上だと、手の上から曲がって写る
  tenseMargin: 0.1,     // 潰れラインのこれだけ手前から「キツそうな顔」になる（潰れる前の合図）

  // 潰れ
  crushRate: 120,

  fish: {
    3: { mass: 0.32, length: 250, width: 15, crushLine: 0.55, bonus: 0,  label: '小さいタチウオ' },
    4: { mass: 0.38, length: 290, width: 17, crushLine: 0.65, bonus: 10, label: '普通のタチウオ' },
    5: { mass: 0.42, length: 340, width: 21, crushLine: 0.72, bonus: 25, label: 'ドラゴン' },
  },

  // 体（Verlet鎖）
  segments: 14,
  fishGravity: 1800,    // px/s^2（見た目用）
  fishDamping: 0.993,
  bendStiff: 0.08,
  chainIters: 8,

  // 手
  hand: { minY: 160, maxY: 350, startY: 335, dragSens: 1.0, spring: 14 },
  accelScale: 0.0012,   // px/s^2 → 負荷
  accelTau: 0.05,
  accelMax: 14,
  swayScale: 0.02,      // 揺れ(px/s) → 負荷
  swayMax: 6,
  tremble: { from: 0.8, amp: 2.0 },  // 強く握ると手が震える

  thrash: { warn: 0.3, dur: 0.4, load: 7, force: 2600 },
  wind: { base: 220, amp: 160 },

  timing: { intro: 2.6, receive: 1.2, ready: 2.4, countdown: 3.0, afterDrop: 1.0, shutter: 0.8, cardMin: 0.6, stamp: 0.45 },

  score: {
    band: 14,           // ガイドとの頭の位置のずれ、ここまでは満点
    poseFalloff: 80,
    poseFloor: 0.15,
    stabFree: 12,       // この揺れまでは減点なし
    stabRange: 160,
    stabMin: 0.2,
    blurPenalty: 0.7,
  },
};

// skip: true のステージは使わない（あとで戻せるように残してある）
// dual の fish / target / spec は [左の手, 右の手]。spec で魚ごとの値を上書きできる
const STAGES_ALL = [
  // 1面は練習なので、小さいタチウオでも潰れにくくしてある（ふつうは 0.55）
  { title: '両手で1匹', mode: 'both', fish: [3], weather: 'clear', target: 250, thrash: null,
    spec: [{ crushLine: 0.8 }],
    hint: '押すとにぎる・離すとゆるむ・上下で高さ調整' },
  { title: '片手で1匹', mode: 'one', fish: [4], weather: 'clear', target: 240, thrash: [2.4, 3.8],
    hint: '片手だと滑りやすい！ にぎにぎして持とう' },
  { skip: true, title: 'ドラゴン', mode: 'one', fish: [5], weather: 'rain', target: 255, thrash: [1.8, 3.0],
    hint: '雨でヌルヌル。重いけど潰さないで…' },
  // 左右で「ちょうどいい握力」の範囲がずれているので、同じリズムで押すと片方が滑るか潰れる
  { title: '両手に1匹ずつ', mode: 'dual', fish: [3, 5], weather: 'wind', target: [236, 262], thrash: [1.8, 3.2],
    spec: [{ mass: 0.22, crushLine: 0.42 }, { mass: 0.55, crushLine: 0.88 }],   // 右：練習すれば無傷で撮れる幅（反応0.15秒なら無傷、0.25秒だと潰すか滑る）
    hint: '左手：小さくて潰れやすい ／ 右手：重くて滑りやすい',
    hintTp: '画面の左＝右手：重い ／ 画面の右＝左手：小さい' },
];
const STAGES = STAGES_ALL.filter((st) => !st.skip);

const params = new URLSearchParams(location.search);
const DEBUG = params.get('debug') === '1';
const BOT = params.get('bot');   // '1' = うまく握る / 'gyu' = 握りっぱなし
const START_STAGE = Math.max(0, Math.min(STAGES.length - 1, (parseInt(params.get('stage') || '1', 10) || 1) - 1));

const FONT = '"Hiragino Maru Gothic ProN","Hiragino Sans","BIZ UDPGothic","Yu Gothic UI","Meiryo","Noto Sans JP",system-ui,sans-serif';

// ===================================================================
// utils
// ===================================================================
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];
const mean = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0);

function rr(c, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function ellipse(c, x, y, rx, ry, rot = 0) {
  c.beginPath();
  c.ellipse(x, y, Math.max(0.01, rx), Math.max(0.01, ry), rot, 0, Math.PI * 2);
}

function txt(c, s, x, y, size, opt = {}) {
  c.font = `${opt.weight || 900} ${size}px ${FONT}`;
  c.textAlign = opt.align || 'center';
  c.textBaseline = opt.base || 'middle';
  if (opt.stroke) {
    c.lineJoin = 'round';
    c.lineWidth = opt.sw || 4;
    c.strokeStyle = opt.stroke;
    c.strokeText(s, x, y);
  }
  c.fillStyle = opt.color || '#fff';
  c.fillText(s, x, y);
}

function makeCanvas(w, h) {
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(w));
  cv.height = Math.max(1, Math.round(h));
  return cv;
}

// ===================================================================
// 音（Web Audio でその場で生成）
// ===================================================================
const Sound = (() => {
  let ac = null, master = null, noiseBuf = null;

  function init() {
    try {
      if (ac) { if (ac.state === 'suspended') ac.resume(); return; }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ac = new AC();
      master = ac.createGain();
      master.gain.value = 0.55;
      master.connect(ac.destination);
      noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      // iOS のロック解除用に無音を鳴らす
      const s = ac.createBufferSource();
      s.buffer = ac.createBuffer(1, 1, 22050);
      s.connect(master);
      s.start(0);
    } catch (e) { ac = null; }
  }

  const ok = () => ac && ac.state !== 'closed';

  function env(g, t, a, peak, dcy) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + dcy);
  }
  function noise(t, dur) {
    const s = ac.createBufferSource();
    s.buffer = noiseBuf;
    s.start(t, Math.random() * 0.5, dur);
    return s;
  }

  return {
    init,
    // ギュッ
    squeak(intensity = 0.5) {
      if (!ok()) return;
      const t = ac.currentTime;
      const o = ac.createOscillator();
      o.type = 'triangle';
      const f0 = 480 + intensity * 340 + rand(-30, 30);
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(f0 * 1.8, t + 0.08);
      o.frequency.exponentialRampToValueAtTime(f0 * 1.25, t + 0.17);
      const g = ac.createGain();
      env(g, t, 0.01, 0.16 + 0.14 * intensity, 0.16);
      o.connect(g).connect(master);
      o.start(t); o.stop(t + 0.22);
      const n = noise(t, 0.16);
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 1600 + intensity * 900; bp.Q.value = 5;
      const g2 = ac.createGain();
      env(g2, t, 0.005, 0.1, 0.12);
      n.connect(bp).connect(g2).connect(master);
    },
    // ヌルッ
    slip(big = false) {
      if (!ok()) return;
      const t = ac.currentTime, dur = big ? 0.5 : 0.32;
      const n = noise(t, dur);
      const lp = ac.createBiquadFilter();
      lp.type = 'lowpass'; lp.Q.value = 14;
      lp.frequency.setValueAtTime(big ? 2400 : 1800, t);
      lp.frequency.exponentialRampToValueAtTime(220, t + dur);
      const g = ac.createGain();
      env(g, t, 0.02, big ? 0.35 : 0.22, dur);
      n.connect(lp).connect(g).connect(master);
      const o = ac.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(big ? 700 : 520, t);
      o.frequency.exponentialRampToValueAtTime(120, t + dur);
      const g2 = ac.createGain();
      env(g2, t, 0.02, big ? 0.16 : 0.1, dur);
      o.connect(g2).connect(master);
      o.start(t); o.stop(t + dur + 0.05);
    },
    // カシャ
    shutter() {
      if (!ok()) return;
      const t = ac.currentTime;
      [0, 0.075].forEach((dt, i) => {
        const n = noise(t + dt, 0.06);
        const hp = ac.createBiquadFilter();
        hp.type = 'highpass'; hp.frequency.value = i ? 2500 : 1500;
        const g = ac.createGain();
        env(g, t + dt, 0.002, 0.45, 0.05);
        n.connect(hp).connect(g).connect(master);
      });
    },
    // ベチャ
    splat() {
      if (!ok()) return;
      const t = ac.currentTime;
      const n = noise(t, 0.35);
      const lp = ac.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.setValueAtTime(900, t);
      lp.frequency.exponentialRampToValueAtTime(150, t + 0.3);
      const g = ac.createGain();
      env(g, t, 0.004, 0.6, 0.3);
      n.connect(lp).connect(g).connect(master);
      const o = ac.createOscillator();
      o.frequency.setValueAtTime(140, t);
      o.frequency.exponentialRampToValueAtTime(45, t + 0.25);
      const g2 = ac.createGain();
      env(g2, t, 0.004, 0.4, 0.25);
      o.connect(g2).connect(master);
      o.start(t); o.stop(t + 0.3);
    },
    beep(high = false) {
      if (!ok()) return;
      const t = ac.currentTime;
      const o = ac.createOscillator();
      o.type = 'sine';
      o.frequency.value = high ? 1320 : 880;
      const g = ac.createGain();
      env(g, t, 0.005, 0.18, 0.12);
      o.connect(g).connect(master);
      o.start(t); o.stop(t + 0.16);
    },
    pop() {
      if (!ok()) return;
      const t = ac.currentTime;
      const o = ac.createOscillator();
      o.type = 'square';
      o.frequency.setValueAtTime(600, t);
      o.frequency.exponentialRampToValueAtTime(1200, t + 0.05);
      const g = ac.createGain();
      env(g, t, 0.003, 0.08, 0.06);
      o.connect(g).connect(master);
      o.start(t); o.stop(t + 0.1);
    },
  };
})();

function vibrate(ms) {
  try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) { /* noop */ }
}

// ===================================================================
// ゲームの状態
// ===================================================================
const G = {
  state: 'title',   // title | shot | shutter | photo | final
  time: 0,
  stageIdx: 0,
  phase: 'receive', // receive | ready | countdown
  phaseT: 0,
  heldT: 0,         // 構え以降の経過（ぬめり用）
  stateT: 0,
  holders: [],
  demo: null,
  results: [],
  popups: [],
  splashes: [],
  weatherFx: [],
  weather: 'clear',
  flash: 0,
  dropTimer: -1,
  lastCount: 0,
  buttons: [],
  share: null,
};

// ---- 視点：fp = 一人称（手とタチウオを見る）／ tp = 写真の視点
let viewMode = (() => {
  const q = params.get('view');
  if (q === 'fp' || q === 'tp') return q;
  try { return localStorage.getItem('tachiuo.view') || 'fp'; } catch (e) { return 'fp'; }
})();
const FPV = { z: 1.6, wx: CX, wy: 245, sx: CX, sy: 250 };
function fpActive() { return viewMode === 'fp' && (G.state === 'shot' || G.state === 'shutter'); }
function viewZ() { return fpActive() ? FPV.z : 1; }
// 全身（写真）の視点は持っている人と向かい合うので、左右が反転する（本人の右手は画面の左）
function toScreen(x, y) {
  if (!fpActive()) return { x: 2 * CX - x, y };
  return { x: (x - FPV.wx) * FPV.z + FPV.sx, y: (y - FPV.wy) * FPV.z + FPV.sy };
}
function applyMirror(c) {
  c.translate(2 * CX, 0);
  c.scale(-1, 1);
}
function applyFP(c) {
  c.translate(FPV.sx, FPV.sy);
  c.scale(FPV.z, FPV.z);
  c.translate(-FPV.wx, -FPV.wy);
}
function setViewMode(m) {
  viewMode = m;
  try { localStorage.setItem('tachiuo.view', m); } catch (e) { /* noop */ }
}

// ===================================================================
// タチウオ（握っている手＝holder）
// ===================================================================
function makeHolder(size, handX, hf, fists, baseAngle, override) {
  const spec = Object.assign({}, CONFIG.fish[size], override || {});
  const N = CONFIG.segments;
  const seg = spec.length / (N - 1);
  const h = {
    size, spec, N, seg, hf, fists, baseAngle,
    span: ((fists - 1) * 24 + 13) / seg,   // 拳が覆っている長さ（節）
    hand: { x: handX, y: CONFIG.hand.startY, vy: 0, target: CONFIG.hand.startY, accF: 0, tx: 0, ty: 0 },
    grip: 0, pressing: false, ctrl: null,
    damage: 0, s: CONFIG.gripStartFrac * (N - 1),
    dropAt: CONFIG.headSegs + CONFIG.fistHalf / seg,
    need: 0, accUp: 0, swayLoad: 0, sway: 0,
    slipping: false, crushing: false, dropped: false, landed: false,
    angle: baseAngle,
    thrash: { state: 'idle', t: 0, next: 99 }, thrashLoad: 0,
    stabHist: [],
    cdSlip: 0, cdSqueak: 0, cdPopup: 0,
    nodes: [],
    phase: Math.random() * 10,
  };
  for (let i = 0; i < N; i++) {
    const k = h.s - i;
    const x = handX + Math.sin(baseAngle) * k * seg;
    const y = h.hand.y - Math.cos(baseAngle) * k * seg;
    h.nodes.push({ x, y, px: x, py: y, pinned: false });
  }
  return h;
}

/** 目標の位置にいるタチウオの形（ガイド） */
function makeGuide(h, target) {
  const s0 = CONFIG.guideFrac * (h.N - 1);
  const g = { N: h.N, spec: h.spec, s: s0, span: h.span, damage: 0, grip: 0, dropped: true, nodes: [] };
  for (let i = 0; i < h.N; i++) {
    const k = s0 - i;
    g.nodes.push({ x: h.hand.x + Math.sin(h.baseAngle) * k * h.seg, y: target - Math.cos(h.baseAngle) * k * h.seg });
  }
  g.headY = g.nodes[0].y;
  return g;
}

function resetNodes(h) {
  for (let i = 0; i < h.N; i++) {
    const k = h.s - i;
    const n = h.nodes[i];
    n.x = n.px = h.hand.x + Math.sin(h.baseAngle) * k * h.seg;
    n.y = n.py = h.hand.y - Math.cos(h.baseAngle) * k * h.seg;
  }
}

function satisfy(a, b, rest, stiff, onlyMin) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const d = Math.hypot(dx, dy) || 1e-6;
  if (onlyMin && d >= rest) return;
  const wa = a.pinned ? 0 : 1, wb = b.pinned ? 0 : 1, ws = wa + wb;
  if (!ws) return;
  const diff = ((d - rest) / d) * stiff;
  a.x += dx * diff * wa / ws; a.y += dy * diff * wa / ws;
  b.x -= dx * diff * wb / ws; b.y -= dy * diff * wb / ws;
}

function stepChain(h, dt, windAx) {
  const { N, seg, nodes } = h;
  const hx = h.hand.x + h.hand.tx, hy = h.hand.y + h.hand.ty;
  const dirx = Math.sin(h.angle), diry = -Math.cos(h.angle);
  const pinMax = h.dropped ? -1 : h.s + h.span;
  const dt2 = dt * dt;
  const th = h.thrash;
  const thrashing = th.state === 'thrash';

  for (let i = 0; i < N; i++) {
    const n = nodes[i];
    if (i <= pinMax) {
      const k = h.s - i;
      n.px = n.x; n.py = n.y;
      n.x = hx + dirx * k * seg;
      n.y = hy + diry * k * seg;
      n.pinned = true;
    } else {
      const u = i / (N - 1);
      const vx = (n.x - n.px) * CONFIG.fishDamping;
      const vy = (n.y - n.py) * CONFIG.fishDamping;
      n.px = n.x; n.py = n.y;
      let ax = windAx * (0.3 + u);
      if (thrashing) ax += CONFIG.thrash.force * Math.sin(i * 0.9 - th.t * 26) * (0.4 + u);
      n.x += vx + ax * dt2;
      n.y += vy + CONFIG.fishGravity * dt2;
      n.pinned = false;
    }
  }

  for (let it = 0; it < CONFIG.chainIters; it++) {
    for (let i = 0; i < N - 1; i++) satisfy(nodes[i], nodes[i + 1], seg, 1, false);
    for (let i = 0; i < N - 2; i++) satisfy(nodes[i], nodes[i + 2], seg * 2, CONFIG.bendStiff, true);
    for (let i = 0; i < N; i++) {
      const n = nodes[i];
      if (!n.pinned && n.y > GROUND_Y) {
        n.y = GROUND_Y;
        n.px = n.x - (n.x - n.px) * 0.5;   // 地面の摩擦
      }
    }
  }

  // 揺れ（自由な節の横方向の速さ）
  let sum = 0, cnt = 0;
  for (let i = 0; i < N; i++) {
    const n = nodes[i];
    if (n.pinned) continue;
    sum += Math.abs(n.x - n.px) / dt;
    cnt++;
  }
  const sway = cnt ? sum / cnt : 0;
  h.sway += (sway - h.sway) * Math.min(1, dt / 0.06);
}

/** opts: { slip, damage, thrash:[min,max]|null, windAx, mu } */
function updateHolder(h, dt, opts) {
  const hd = h.hand;
  h.phase += dt;

  // 握力
  if (!h.dropped) h.grip = clamp(h.grip + (h.pressing ? CONFIG.riseRate : -CONFIG.decayRate) * dt, 0, 1);
  else h.grip = Math.max(0, h.grip - CONFIG.decayRate * dt);

  // 手（目標の高さへばねで追従）
  const w = CONFIG.hand.spring;
  const a = w * w * (hd.target - hd.y) - 2 * w * hd.vy;
  hd.vy += a * dt;
  hd.y += hd.vy * dt;
  if (hd.y < CONFIG.hand.minY) { hd.y = CONFIG.hand.minY; if (hd.vy < 0) hd.vy = 0; }
  if (hd.y > CONFIG.hand.maxY) { hd.y = CONFIG.hand.maxY; if (hd.vy > 0) hd.vy = 0; }
  const k = dt / (CONFIG.accelTau + dt);
  hd.accF += (-a * CONFIG.accelScale - hd.accF) * k;
  h.accUp = clamp(hd.accF, 0, CONFIG.accelMax);

  // 強く握ると手が震える
  const tr = h.dropped ? 0 : Math.max(0, h.grip - CONFIG.tremble.from) / (1 - CONFIG.tremble.from);
  hd.tx = (Math.sin(h.phase * 47) + Math.sin(h.phase * 71) * 0.6) * CONFIG.tremble.amp * tr;
  hd.ty = Math.sin(h.phase * 53) * CONFIG.tremble.amp * 0.6 * tr;

  // 暴れ
  const th = h.thrash;
  h.thrashLoad = 0;
  let wiggle = 0;
  if (opts.thrash && !h.dropped) {
    th.t += dt;
    if (th.state === 'idle') {
      th.next -= dt;
      if (th.next <= 0) {
        th.state = 'warn'; th.t = 0;
        for (let i = 0; i < h.N; i++) if (!h.nodes[i].pinned) h.nodes[i].x += Math.sin(i * 1.7) * 2.5;
        popup('ピクッ', h.hand.x + 26, h.hand.y + 40, '#ffe14d', 15);
      }
    } else if (th.state === 'warn') {
      wiggle = Math.sin(th.t * 90) * 0.03;
      if (th.t >= CONFIG.thrash.warn) {
        th.state = 'thrash'; th.t = 0;
        popup('ビチビチッ', h.hand.x, h.hand.y + 70, '#ffffff', 17);
      }
    } else if (th.state === 'thrash') {
      const p = th.t / CONFIG.thrash.dur;
      h.thrashLoad = CONFIG.thrash.load * Math.sin(Math.PI * clamp(p, 0, 1));
      wiggle = Math.sin(th.t * 30) * 0.12;
      if (p >= 1) { th.state = 'idle'; th.next = rand(opts.thrash[0], opts.thrash[1]); }
    }
  } else if (th.state !== 'idle') {
    th.state = 'idle';
  }
  h.angle = h.baseAngle + wiggle + tr * 0.03 * Math.sin(h.phase * 40);

  stepChain(h, dt, opts.windAx || 0);
  // ガイドとの頭の位置のずれ
  h.headOff = h.guide && !h.dropped ? (hd.y - h.s * h.seg * Math.cos(h.baseAngle)) - h.guide.headY : 999;
  h.aligned = Math.abs(h.headOff) <= CONFIG.score.band;

  // 必要な握力
  h.swayLoad = Math.min(CONFIG.swayMax, h.sway * CONFIG.swayScale);
  // 胴体を握っていると滑りやすい
  // 握り始め(p=0)〜落ちる位置(p=1)のうち、頭側 neckFrac が首元
  const s0 = CONFIG.gripStartFrac * (h.N - 1);
  const p = clamp((s0 - h.s) / Math.max(0.01, s0 - h.dropAt), 0, 1);
  const edge = 1 - CONFIG.neckFrac;
  h.bodyT = clamp((edge - p) / 0.08 + 0.5, 0, 1);
  h.mu = opts.mu * lerp(1, CONFIG.muBody, h.bodyT);
  h.need = h.spec.mass * (CONFIG.gravity + h.accUp + h.swayLoad + h.thrashLoad) / (h.mu * h.hf * CONFIG.K);

  h.cdSlip -= dt; h.cdSqueak -= dt; h.cdPopup -= dt;

  // 滑り
  h.slipping = false;
  if (!h.dropped && opts.slip && h.grip < h.need) {
    // 重い（必要な握力が大きい）ほど、足りない分だけ速く滑る
    h.s -= (CONFIG.slipBase + CONFIG.slipSpeed * (h.need - h.grip)) * dt;
    h.slipping = true;
    if (h.cdSlip <= 0) {
      Sound.slip(false);
      popup('ヌルッ', h.hand.x + (h.hand.x < CX ? -30 : 30), h.hand.y - 20, '#8fd3ff', 16);
      h.cdSlip = 0.7;
    }
    if (h.s <= h.dropAt) dropFish(h);
  }

  // 潰れ
  const cl = h.spec.crushLine;
  const wasCrushing = h.crushing;
  h.crushing = false;
  if (!h.dropped && opts.damage && h.grip > cl) {
    h.damage = Math.min(100, h.damage + (h.grip - cl) * CONFIG.crushRate * dt);
    h.crushing = true;
    const inten = clamp((h.grip - cl) / (1 - cl), 0, 1);
    if (h.cdSqueak <= 0) {
      Sound.squeak(inten);
      vibrate(12);
      h.cdSqueak = 0.24 - inten * 0.08;
    }
    if (!wasCrushing && h.cdPopup <= 0) {
      popup('ギュッ', h.hand.x + (h.hand.x < CX ? -34 : 34), h.hand.y + 6, '#ff6a5a', 20);
      h.cdPopup = 0.5;
    }
  }

  // 落ちたタチウオの着地
  if (h.dropped && !h.landed) {
    for (const n of h.nodes) {
      if (n.y >= GROUND_Y - 0.5) {
        h.landed = true;
        Sound.splat();
        vibrate(40);
        popup('ベチャッ', n.x, GROUND_Y - 30, '#ffffff', 22);
        for (let i = 0; i < 14; i++) {
          G.splashes.push({ x: n.x + rand(-20, 20), y: GROUND_Y, vx: rand(-90, 90), vy: rand(-260, -90), life: rand(0.4, 0.8) });
        }
        break;
      }
    }
  }

  // 安定度の記録（直近0.5秒）
  h.stabHist.push(h.sway + Math.abs(hd.vy) * 0.25);
  const maxLen = Math.round(0.5 / CONFIG.dt);
  if (h.stabHist.length > maxLen) h.stabHist.shift();
}

function dropFish(h) {
  if (h.dropped) return;
  h.dropped = true;
  h.slipping = false;
  Sound.slip(true);
  popup('あっ', h.hand.x, h.hand.y - 40, '#ffffff', 22);
  for (const n of h.nodes) {
    n.pinned = false;
    n.py = n.y - 2; // 少し下向きの初速
  }
}

// ===================================================================
// 入力（Pointer Events／マルチタッチ）
// ===================================================================
const canvas = document.getElementById('game');
const ctx = canvas ? canvas.getContext('2d') : null;
const pointers = new Map();
let view = { dpr: 1, scale: 1, ox: 0, oy: 0, cw: W, ch: H };

function toLogical(e) {
  const r = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - r.left - view.ox) / view.scale,
    y: (e.clientY - r.top - view.oy) / view.scale,
  };
}

function holderIndexFor(x) {
  if (G.holders.length !== 2) return 0;
  const left = x < W / 2;
  // holders[0] は本人の左手。全身視点では画面の右に写る
  return (viewMode === 'fp' ? left : !left) ? 0 : 1;
}

function onDown(e) {
  e.preventDefault();
  Sound.init();
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
  const p = toLogical(e);
  const ptr = { id: e.pointerId, x: p.x, y: p.y, lastY: p.y, holder: -1, downAt: G.time };
  if (G.state === 'shot') {
    const idx = holderIndexFor(p.x);
    const h = G.holders[idx];
    if (h) { ptr.holder = idx; h.ctrl = e.pointerId; }
  }
  pointers.set(e.pointerId, ptr);
  syncPressing();
}

function onMove(e) {
  const ptr = pointers.get(e.pointerId);
  if (!ptr) return;
  e.preventDefault();
  const p = toLogical(e);
  ptr.x = p.x; ptr.y = p.y;
  if (G.state === 'shot' && ptr.holder >= 0) {
    const h = G.holders[ptr.holder];
    if (h && h.ctrl === ptr.id) {
      const dy = (p.y - ptr.lastY) * CONFIG.hand.dragSens;
      h.hand.target = clamp(h.hand.target + dy, CONFIG.hand.minY, CONFIG.hand.maxY);
    }
  }
  ptr.lastY = p.y;
}

function onUp(e) {
  const ptr = pointers.get(e.pointerId);
  pointers.delete(e.pointerId);
  syncPressing();
  if (e.type === 'pointerup') {
    Sound.init(); // iOS は touchend 側でないと音が解放されないことがある
    const p = toLogical(e);
    onTap(p.x, p.y, ptr);
  }
}

function syncPressing() {
  G.holders.forEach((h, idx) => {
    let any = false, last = null;
    for (const ptr of pointers.values()) if (ptr.holder === idx) { any = true; last = ptr.id; }
    h.pressing = any;
    if (!any) h.ctrl = null;
    else if (!pointers.has(h.ctrl)) h.ctrl = last;
  });
}

function onTap(x, y) {
  if (G.state === 'title') {
    Sound.pop();
    const b = G.buttons.find((bt) => x >= bt.x && x <= bt.x + bt.w && y >= bt.y && y <= bt.y + bt.h);
    if (b && b.id === 'view') { setViewMode(viewMode === 'fp' ? 'tp' : 'fp'); return; }
    startGame();
  } else if (G.state === 'photo') {
    if (G.stateT < CONFIG.timing.cardMin) return;
    Sound.pop();
    nextStage();
  } else if (G.state === 'final') {
    if (G.stateT < 0.5) return;
    for (const b of G.buttons) {
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
        Sound.pop();
        if (b.id === 'share') doShare();
        else if (b.id === 'save') saveImage();
        else if (b.id === 'retry') startGame();
        return;
      }
    }
  }
}

// ===================================================================
// 進行
// ===================================================================
function startGame() {
  G.results = [];
  startStage(START_STAGE);
}

function startStage(i) {
  const st = STAGES[i];
  G.stageIdx = i;
  G.state = 'shot';
  G.stateT = 0;
  G.phase = G.results.length === 0 ? 'intro' : 'receive';   // 最初の1回だけ「記念写真を撮るよ」
  G.phaseT = 0;
  G.heldT = 0;
  G.dropTimer = -1;
  G.lastCount = 0;
  G.popups = [];
  G.splashes = [];
  setWeather(st.weather);
  if (st.mode === 'both') {
    G.holders = [makeHolder(st.fish[0], CX + 2, CONFIG.handFactor.two, 2, 0, st.spec && st.spec[0])];
  } else if (st.mode === 'one') {
    G.holders = [makeHolder(st.fish[0], CX + 42, CONFIG.handFactor.one, 1, 0.04, st.spec && st.spec[0])];
  } else {
    G.holders = [
      makeHolder(st.fish[0], CX - 54, CONFIG.handFactor.one, 1, -0.05, st.spec && st.spec[0]),
      makeHolder(st.fish[1], CX + 54, CONFIG.handFactor.one, 1, 0.05, st.spec && st.spec[1]),
    ];
  }
  G.holders.forEach((h, i) => { h.target = targetOf(st, i); h.guide = makeGuide(h, h.target); });
  for (const ptr of pointers.values()) ptr.holder = -1;
  syncPressing();
}

function targetOf(st, i) {
  return Array.isArray(st.target) ? st.target[i] : st.target;
}

function nextStage() {
  if (G.stageIdx < STAGES.length - 1) startStage(G.stageIdx + 1);
  else toFinal();
}

function windAt(t) {
  if (G.weather === 'wind') {
    const s = Math.sin(t * 1.3) + Math.sin(t * 2.9 + 1) * 0.5 + Math.sin(t * 0.37) * 0.7;
    return CONFIG.wind.base * 0.6 + CONFIG.wind.amp * s;
  }
  if (G.weather === 'rain') return 40 * Math.sin(t * 0.8);
  return 18 * Math.sin(t * 0.6);
}

function currentMu() {
  let mu = CONFIG.muBase * Math.max(0.4, 1 - CONFIG.slimePerSec * G.heldT);
  if (G.weather === 'rain') mu *= CONFIG.rainMu;
  return mu;
}

function updateShot(dt) {
  const st = STAGES[G.stageIdx];
  G.phaseT += dt;
  if (G.phase === 'ready' || G.phase === 'countdown') G.heldT += dt;
  const active = G.phase === 'ready' || G.phase === 'countdown';

  if (BOT) botControl(st);

  const opts = {
    slip: active,
    damage: true,
    thrash: active && G.heldT > 1.0 ? st.thrash : null,
    windAx: windAt(G.time),
    mu: currentMu(),
  };
  for (const h of G.holders) {
    if (opts.thrash && h.thrash.state === 'idle' && h.thrash.next > 50) h.thrash.next = rand(0.2, st.thrash[1]);
    updateHolder(h, dt, opts);
  }

  // 進行
  if (G.phase === 'intro' && G.phaseT >= CONFIG.timing.intro) {
    G.phase = 'receive'; G.phaseT = 0;
  } else if (G.phase === 'receive' && G.phaseT >= CONFIG.timing.receive) {
    G.phase = 'ready'; G.phaseT = 0;
  } else if (G.phase === 'ready' && G.phaseT >= CONFIG.timing.ready) {
    G.phase = 'countdown'; G.phaseT = 0; G.lastCount = 0;
  } else if (G.phase === 'countdown') {
    const n = 3 - Math.floor(G.phaseT);
    if (n !== G.lastCount && n >= 1) { G.lastCount = n; Sound.beep(n === 1); }
    if (G.phaseT >= CONFIG.timing.countdown) takePhoto();
  }

  if (G.state === 'shot' && G.holders.every((h) => h.dropped)) {
    if (G.dropTimer < 0) G.dropTimer = CONFIG.timing.afterDrop;
    G.dropTimer -= dt;
    if (G.dropTimer <= 0) takePhoto();
  }
}

function botControl(st) {
  for (const h of G.holders) {
    h.pressing = BOT === 'gyu' ? true : h.grip < Math.min(h.need + 0.12, h.spec.crushLine - 0.02);
    if (G.phase === 'ready' || G.phase === 'countdown') h.hand.target = h.target - (h.guide.s - h.s) * h.seg + Math.sin(G.time * 0.7) * 4;
  }
}

function update(dt) {
  G.time += dt;
  G.stateT += dt;
  updateWeatherFx(dt);

  if (G.state === 'title' && G.demo) {
    for (const h of G.demo) {
      h.pressing = Math.sin(G.time * 5 + h.phase) > -0.1;
      updateHolder(h, dt, { slip: false, damage: false, thrash: null, windAx: windAt(G.time), mu: 1 });
    }
  } else if (G.state === 'shot') {
    updateShot(dt);
  } else if (G.state === 'shutter') {
    if (G.stateT >= CONFIG.timing.shutter) { G.state = 'photo'; G.stateT = 0; }
  } else if (G.state === 'photo') {
    const res = G.results[G.results.length - 1];
    if (res && res.stamp && !res.stamped && G.stateT >= CONFIG.timing.stamp + 0.12) {
      res.stamped = true;
      Sound.pop();
      vibrate(20);
    }
    if (BOT && G.stateT > 1.5) nextStage();
  }

  if (G.flash > 0) G.flash = Math.max(0, G.flash - dt * 2.4);

  for (const p of G.popups) { p.t += dt; p.y -= dt * 22; }
  G.popups = G.popups.filter((p) => p.t < p.life);
  for (const s of G.splashes) { s.life -= dt; s.vy += 900 * dt; s.x += s.vx * dt; s.y += s.vy * dt; }
  G.splashes = G.splashes.filter((s) => s.life > 0);
}

function popup(text, x, y, color, size) {
  if (G.state === 'title') return;
  G.popups.push({ text, x: clamp(x, 40, W - 40), y, color, size, t: 0, life: 0.9 });
}

// ===================================================================
// 採点と写真
// ===================================================================
// 表情：smile（ちょうどいい）→ tense（潰れる手前）→ strain（潰している）/ panic（滑っている）/ despair（落とした）
function personExpr(holders) {
  if (holders.some((h) => h.dropped)) return 'despair';
  if (holders.some((h) => h.slipping)) return 'panic';
  if (holders.some((h) => h.grip > h.spec.crushLine)) return 'strain';
  if (holders.some((h) => h.grip > h.spec.crushLine - CONFIG.tenseMargin)) return 'tense';
  return 'smile';
}

function takePhoto() {
  if (G.state !== 'shot') return;
  const st = STAGES[G.stageIdx];
  const sc = CONFIG.score;
  const per = G.holders.map((h) => {
    const d = Math.max(0, Math.abs(h.headOff) - sc.band);
    const pose = h.dropped ? 0 : Math.max(sc.poseFloor, 1 - d / sc.poseFalloff);
    const avg = mean(h.stabHist);
    const stab = clamp(1 - Math.max(0, avg - sc.stabFree) / sc.stabRange, sc.stabMin, 1);
    const beauty = Math.max(0, 100 - h.damage);
    const blur = h.slipping && !h.dropped;
    const score = h.dropped ? 0 : beauty * pose * stab * (blur ? sc.blurPenalty : 1) + h.spec.bonus;
    return { size: h.size, dropped: h.dropped, damage: h.damage, pose, stab, beauty, blur, score, bonus: h.spec.bonus };
  });
  const kept = per.filter((p) => !p.dropped);
  const res = {
    stage: G.stageIdx,
    title: st.title,
    per,
    score: Math.round(mean(per.map((p) => p.score))),
    beauty: Math.round(mean(per.map((p) => (p.dropped ? 0 : p.beauty)))),
    pose: mean(per.map((p) => p.pose)),
    stab: mean(per.map((p) => p.stab)),
    bonus: Math.round(mean(per.map((p) => (p.dropped ? 0 : p.bonus)))),
    blur: per.some((p) => p.blur),
    bent: G.holders.some((h) => !h.dropped && h.damage >= CONFIG.bendAt),
    gyutto: kept.length ? Math.round(mean(kept.map((p) => p.damage))) : null,
    dropped: per.filter((p) => p.dropped).length,
    count: per.length,
  };
  res.caption = makeCaption(res, st);
  res.stamp = makeStamp(res);
  for (const h of G.holders) bendForPhoto(h);   // 写真の瞬間だけ：強く握って曲がっちゃった
  res.sticker = capturePhoto(res.blur);
  G.results.push(res);

  Sound.shutter();
  G.flash = 1;
  G.state = 'shutter';
  G.stateT = 0;
}

/** 拳の上の部分を、拳の上端を支点に内側へ曲げる（シャッター後は物理が止まるのでそのまま残る） */
function bendForPhoto(h) {
  if (h.dropped || h.damage < CONFIG.bendAt) return;
  const k = clamp((h.damage - CONFIG.bendAt) / (100 - CONFIG.bendAt), 0, 1);
  const side = h.hand.x < CX - 10 ? 1 : -1;
  const ang = side * (18 + 12 * k) * Math.PI / 180;   // 18〜30°
  const top = h.s - CONFIG.fistHalf / h.seg;
  const dirx = Math.sin(h.angle), diry = -Math.cos(h.angle);
  const cx = h.hand.x + h.hand.tx + dirx * CONFIG.fistHalf, cy = h.hand.y + h.hand.ty + diry * CONFIG.fistHalf;
  const cs = Math.cos(ang), sn = Math.sin(ang);
  for (let i = 0; i < h.N; i++) {
    if (i >= top) continue;
    const n = h.nodes[i];
    const dx = n.x - cx, dy = n.y - cy;
    n.x = n.px = cx + dx * cs - dy * sn;
    n.y = n.py = cy + dx * sn + dy * cs;
  }
}

function makeCaption(res, st) {
  const maxDmg = Math.max(0, ...res.per.filter((p) => !p.dropped).map((p) => p.damage));
  if (res.dropped === res.count) return pick(['さよなら…', 'ベチャッ', '海に帰りたかった']);
  if (res.dropped > 0) return '1匹落としちゃった…';
  if (res.bent) return pick(['くにゃっ…', '曲がっちゃった…']);
  if (maxDmg >= 70) return 'ギュッ……';
  if (maxDmg >= 40) return 'ギュッとしちゃった';
  if (res.blur) return 'ブレちゃった…';
  if (res.pose < 0.5) return 'ちょっと低かった…';
  if (maxDmg >= 15) return 'ちょっとギュッ';
  if (isPerfect(res)) return pick(['ベストショット！', '映えてる！']);
  if (st.mode === 'dual') return '両手にタチウオ！';
  if (st.fish[0] === 5) return 'ドラゴン級！';
  if (st.fish[0] === 4) return 'いい型！';
  return '小さくてかわいい';
}

function isPerfect(res) {
  return res.dropped === 0 && !res.blur && res.beauty >= 95 && res.pose >= 0.95 && res.stab >= 0.9;
}

/** 写真に押すハンコ（なければ null） */
function makeStamp(res) {
  const maxDmg = Math.max(0, ...res.per.filter((p) => !p.dropped).map((p) => p.damage));
  if (res.dropped === res.count) return { text: 'ボウズ', color: '#3d8fe8' };
  if (res.dropped > 0) return { text: '逃げた', color: '#3d8fe8' };
  if (res.bent) return { text: 'くにゃ', color: '#a35ad6' };
  if (maxDmg >= 40) return { text: 'ギュッ', color: '#f0402f' };
  if (isPerfect(res)) return { text: 'PERFECT', color: '#f2a100' };
  if (res.score >= 75) return { text: 'ナイス', color: '#2fb463' };
  return null;
}

/** ハンコ。k：0→1 で押される演出 */
function drawStamp(c, x, y, s, stamp, k = 1) {
  if (!stamp || k <= 0) return;
  const pop = k < 1 ? 1.7 - 0.7 * k : 1;
  c.save();
  c.translate(x, y); c.rotate(-0.22); c.scale(s * pop, s * pop);
  c.globalAlpha *= Math.min(1, k * 1.5);
  c.fillStyle = 'rgba(255,253,246,0.93)';
  ellipse(c, 0, 0, 34, 34); c.fill();
  c.strokeStyle = stamp.color;
  c.lineWidth = 3.2; ellipse(c, 0, 0, 31, 31); c.stroke();
  c.lineWidth = 1.2; ellipse(c, 0, 0, 26, 26); c.stroke();
  txt(c, 'TACHIUO', 0, -16, 6.5, { color: stamp.color });
  txt(c, '★ ★ ★', 0, 17, 6.5, { color: stamp.color });
  txt(c, stamp.text, 0, 1, stamp.text.length > 4 ? 10.5 : 17, { color: stamp.color });
  c.restore();
}

function tinted(src, color) {
  const cv = makeCanvas(src.width, src.height);
  const c = cv.getContext('2d');
  c.drawImage(src, 0, 0);
  c.globalCompositeOperation = 'source-in';
  c.fillStyle = color;
  c.fillRect(0, 0, cv.width, cv.height);
  return cv;
}

/** 人物とタチウオを切り抜いて、ふち付きの「釣果写真」にする */
function makeSticker(layer, S) {
  const r = 7 * S, pad = Math.ceil(r + 8 * S);
  const out = makeCanvas(layer.width + pad * 2, layer.height + pad * 2);
  const c = out.getContext('2d');
  const shadow = tinted(layer, 'rgba(8,30,30,0.85)');
  const rim = tinted(layer, '#4fc6b4');
  const rim2 = tinted(layer, '#2f9c8d');
  const ring = (img, ox, oy, rad) => {
    c.drawImage(img, pad + ox, pad + oy);
    for (const rr2 of [rad, rad * 0.55]) {
      for (let k = 0; k < 18; k++) {
        const a = (k / 18) * Math.PI * 2;
        c.drawImage(img, pad + ox + Math.cos(a) * rr2, pad + oy + Math.sin(a) * rr2);
      }
    }
  };
  ring(shadow, 5 * S, 6 * S, r);
  ring(rim, 0, 0, r);
  ring(rim2, 0, 0, r * 0.45);
  c.drawImage(layer, pad, pad);
  return out;
}

const PHOTO_CROP = { x: 24, y: 62, w: 312, h: 570 };

function renderCharacterLayer(scene, S, blur) {
  const cr = PHOTO_CROP;
  const layer = makeCanvas(cr.w * S, cr.h * S);
  const lc = layer.getContext('2d');
  lc.setTransform(S, 0, 0, S, -cr.x * S, -cr.y * S);
  drawCharacter(lc, scene);
  if (!blur) return layer;
  const out = makeCanvas(layer.width, layer.height);
  const oc = out.getContext('2d');
  oc.globalAlpha = 0.3;
  for (let k = 3; k >= 1; k--) oc.drawImage(layer, k * 1.5 * S, k * 4 * S);
  oc.globalAlpha = 1;
  oc.drawImage(layer, 0, 0);
  return out;
}

function capturePhoto(blur) {
  const S = 2;
  const scene = sceneFor(G.holders, STAGES[G.stageIdx].mode, G.time);
  return makeSticker(renderCharacterLayer(scene, S, blur), S);
}

// ===================================================================
// 描画：背景
// ===================================================================
const bgCache = {};

function drawStaticBg(c, weather) {
  const skyTop = { clear: '#8db8dc', rain: '#56626d', wind: '#7c97ae' }[weather];
  const skyBot = { clear: '#e4eef4', rain: '#9aa3aa', wind: '#cfdae2' }[weather];
  let g = c.createLinearGradient(0, 0, 0, 300);
  g.addColorStop(0, skyTop); g.addColorStop(1, skyBot);
  c.fillStyle = g;
  c.fillRect(0, 0, W, 310);

  // 遠くの雪山
  c.fillStyle = weather === 'rain' ? '#77828c' : '#8998a8';
  c.beginPath();
  c.moveTo(0, 300);
  const peaks = [[0, 262], [40, 240], [80, 258], [130, 225], [175, 250], [215, 236], [260, 256], [305, 230], [360, 252]];
  peaks.forEach(([x, y]) => c.lineTo(x, y));
  c.lineTo(W, 300); c.closePath(); c.fill();
  c.fillStyle = weather === 'rain' ? 'rgba(220,225,230,0.6)' : 'rgba(255,255,255,0.85)';
  [[130, 225], [40, 240], [305, 230], [215, 236]].forEach(([x, y]) => {
    c.beginPath(); c.moveTo(x - 14, y + 11); c.lineTo(x, y); c.lineTo(x + 14, y + 11);
    c.lineTo(x + 6, y + 8); c.lineTo(x, y + 12); c.lineTo(x - 6, y + 8); c.closePath(); c.fill();
  });

  // 海
  g = c.createLinearGradient(0, 296, 0, 470);
  if (weather === 'rain') { g.addColorStop(0, '#4f5f6b'); g.addColorStop(1, '#2c3a45'); }
  else { g.addColorStop(0, '#4b7394'); g.addColorStop(1, '#22415a'); }
  c.fillStyle = g;
  c.fillRect(0, 296, W, 180);
  c.strokeStyle = 'rgba(255,255,255,0.12)';
  c.lineWidth = 1;
  for (let i = 0; i < 16; i++) {
    const y = 305 + i * 10 + (i % 3);
    const x = (i * 67) % W;
    c.beginPath(); c.moveTo(x, y); c.lineTo(x + 30 + (i % 4) * 8, y); c.stroke();
  }

  // 防波堤と灯台
  c.fillStyle = '#9ba2a7';
  c.fillRect(0, 326, 236, 9);
  c.fillStyle = '#7f878d';
  for (let x = 4; x < 232; x += 12) { ellipse(c, x, 336, 7, 4); c.fill(); }
  c.fillStyle = '#e8e8e8'; c.fillRect(222, 296, 12, 32);
  c.fillStyle = '#d8433a'; c.fillRect(222, 302, 12, 8); c.fillRect(222, 316, 12, 6);
  c.fillStyle = '#c33'; c.fillRect(220, 291, 16, 6);

  // 漁船
  c.fillStyle = '#f1f1ef';
  c.beginPath(); c.moveTo(270, 352); c.lineTo(338, 352); c.lineTo(330, 362); c.lineTo(276, 362); c.closePath(); c.fill();
  c.fillStyle = '#2d5c8c'; c.fillRect(272, 359, 62, 3);
  c.fillStyle = '#e9e7e2'; c.fillRect(298, 338, 20, 14);
  c.fillStyle = '#5c7891'; c.fillRect(301, 341, 6, 5); c.fillRect(309, 341, 6, 5);
  c.strokeStyle = '#555'; c.beginPath(); c.moveTo(286, 352); c.lineTo(286, 328); c.stroke();

  // 岸壁
  g = c.createLinearGradient(0, 470, 0, H);
  g.addColorStop(0, weather === 'rain' ? '#8c8a86' : '#b3aea5');
  g.addColorStop(1, weather === 'rain' ? '#6d6b68' : '#8f8a82');
  c.fillStyle = g;
  c.fillRect(0, 470, W, H - 470);
  c.fillStyle = '#6f6a62';
  c.fillRect(0, 468, W, 7);
  c.strokeStyle = 'rgba(60,55,50,0.18)';
  c.lineWidth = 1;
  for (let i = 0; i < 6; i++) {
    const y = 500 + i * i * 4 + i * 16;
    c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke();
  }
  for (let i = -6; i <= 6; i++) {
    c.beginPath(); c.moveTo(CX + i * 40, 475); c.lineTo(CX + i * 95, H); c.stroke();
  }
  if (weather === 'rain') {
    c.fillStyle = 'rgba(160,180,195,0.35)';
    [[60, 560, 40, 6], [290, 620, 50, 7], [120, 630, 30, 4]].forEach(([x, y, rx, ry]) => { ellipse(c, x, y, rx, ry); c.fill(); });
  }

  // ビット（係船柱）
  c.fillStyle = '#3a3a3c';
  rr(c, 30, 470, 22, 30, 4); c.fill();
  ellipse(c, 41, 470, 16, 6); c.fill();
  c.fillStyle = 'rgba(255,255,255,0.15)'; c.fillRect(34, 474, 4, 22);
  // ロープ
  c.strokeStyle = '#c9b48a'; c.lineWidth = 2.5;
  c.beginPath(); c.moveTo(48, 478); c.quadraticCurveTo(20, 470, 0, 482); c.stroke();

  // クーラーボックス
  c.fillStyle = 'rgba(0,0,0,0.2)'; ellipse(c, 300, 600, 40, 7); c.fill();
  c.fillStyle = '#f4f4f2'; rr(c, 266, 552, 66, 46, 6); c.fill();
  c.fillStyle = '#2f6fb3'; rr(c, 263, 544, 72, 14, 5); c.fill();
  c.fillStyle = '#e8e6e0'; c.fillRect(270, 578, 58, 3);
  c.strokeStyle = '#2b2b2b'; c.lineWidth = 3;
  c.beginPath(); c.moveTo(272, 546); c.quadraticCurveTo(299, 528, 326, 546); c.stroke();

  // 立てかけた竿
  c.strokeStyle = '#26262a'; c.lineWidth = 2.2;
  c.beginPath(); c.moveTo(340, 600); c.lineTo(352, 210); c.stroke();
  c.strokeStyle = '#555'; c.lineWidth = 0.8;
  c.beginPath(); c.moveTo(352, 210); c.lineTo(350, 300); c.lineTo(347, 420); c.stroke();
  c.fillStyle = '#888'; ellipse(c, 338, 552, 6, 6); c.fill();
}

function getBg(weather, scale) {
  const key = weather + '@' + scale.toFixed(3);
  if (!bgCache[key]) {
    const cv = makeCanvas(W * scale, H * scale);
    const c = cv.getContext('2d');
    c.setTransform(scale, 0, 0, scale, 0, 0);
    drawStaticBg(c, weather);
    bgCache[key] = cv;
  }
  return bgCache[key];
}

function setWeather(w) {
  G.weather = w;
  G.weatherFx = [];
  const n = w === 'rain' ? 90 : w === 'wind' ? 70 : 28;
  for (let i = 0; i < n; i++) {
    G.weatherFx.push({ x: rand(0, W), y: rand(0, H), r: rand(1, 2.6), v: rand(0.7, 1.3), ph: rand(0, 6) });
  }
}

function updateWeatherFx(dt) {
  const wind = windAt(G.time);
  for (const p of G.weatherFx) {
    if (G.weather === 'rain') {
      p.y += 620 * p.v * dt; p.x += (wind * 0.4 - 40) * dt;
    } else if (G.weather === 'wind') {
      p.y += 60 * p.v * dt; p.x += (wind * 1.3 + 60) * p.v * dt;
    } else {
      p.y += 34 * p.v * dt; p.x += Math.sin(G.time + p.ph) * 12 * dt;
    }
    if (p.y > H) { p.y -= H + 10; p.x = rand(0, W); }
    if (p.x > W + 10) p.x -= W + 20;
    if (p.x < -10) p.x += W + 20;
  }
}

function drawWeatherFx(c) {
  if (G.weather === 'rain') {
    c.strokeStyle = 'rgba(210,225,240,0.45)';
    c.lineWidth = 1;
    c.beginPath();
    for (const p of G.weatherFx) { c.moveTo(p.x, p.y); c.lineTo(p.x - 3, p.y + 14 * p.v); }
    c.stroke();
    c.fillStyle = 'rgba(20,30,40,0.12)';
    c.fillRect(0, 0, W, H);
  } else {
    c.fillStyle = 'rgba(255,255,255,0.85)';
    for (const p of G.weatherFx) { c.beginPath(); c.arc(p.x, p.y, p.r, 0, Math.PI * 2); c.fill(); }
    if (G.weather === 'wind') {
      c.strokeStyle = 'rgba(255,255,255,0.35)';
      c.lineWidth = 1.2;
      for (let i = 0; i < 4; i++) {
        const x = ((G.time * 260 + i * 97) % (W + 120)) - 60;
        const y = 120 + i * 110 + Math.sin(G.time * 2 + i) * 10;
        c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + 30, y - 6, x + 60, y); c.stroke();
      }
    }
  }
}

function drawClouds(c) {
  const sp = G.weather === 'wind' ? 22 : 5;
  c.fillStyle = G.weather === 'rain' ? 'rgba(90,98,106,0.7)' : 'rgba(255,255,255,0.75)';
  for (let i = 0; i < 4; i++) {
    const x = ((G.time * sp + i * 130) % (W + 160)) - 80;
    const y = 40 + i * 42;
    ellipse(c, x, y, 38, 11); c.fill();
    ellipse(c, x + 22, y - 7, 22, 10); c.fill();
    ellipse(c, x - 18, y - 4, 18, 8); c.fill();
  }
}

// ===================================================================
// 描画：タチウオ
// ===================================================================
function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

function fishSamples(h) {
  const nodes = h.nodes, N = nodes.length, sub = 4, pts = [];
  for (let i = 0; i < N - 1; i++) {
    const a = nodes[Math.max(i - 1, 0)], b = nodes[i], cc = nodes[i + 1], d = nodes[Math.min(i + 2, N - 1)];
    for (let k = 0; k < sub; k++) {
      const t = k / sub;
      pts.push({ x: catmull(a.x, b.x, cc.x, d.x, t), y: catmull(a.y, b.y, cc.y, d.y, t), u: (i + t) / (N - 1) });
    }
  }
  pts.push({ x: nodes[N - 1].x, y: nodes[N - 1].y, u: 1 });
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    let tx = b.x - a.x, ty = b.y - a.y;
    const l = Math.hypot(tx, ty) || 1;
    tx /= l; ty /= l;
    pts[i].tx = tx; pts[i].ty = ty;
    pts[i].nx = -ty; pts[i].ny = tx;   // 背中側
  }
  return pts;
}

function fishWidth(h, u) {
  const W0 = h.spec.width;
  let w;
  if (u < 0.08) w = W0 * (0.16 + 0.84 * Math.pow(u / 0.08, 0.6));
  else if (u < 0.3) w = W0;
  else w = W0 * Math.max(0.035, 1 - (u - 0.3) / 0.68);

  // 握っている所のくびれ
  const N1 = h.N - 1;
  const u0 = (h.s - 0.45) / N1, u1 = (h.s + h.span) / N1;
  const dd = u < u0 ? u0 - u : u > u1 ? u - u1 : 0;
  const crush = h.damage / 100;
  const live = h.dropped ? 0 : h.grip * 0.25;
  const pinch = Math.min(0.78, crush * 0.62 + live);
  w *= 1 - pinch * Math.exp(-Math.pow(dd / 0.02, 2));
  // 押し出されたふくらみ
  if (dd > 0) w *= 1 + (crush * 0.6 + live * 0.4) * Math.exp(-Math.pow((dd - 0.045) / 0.03, 2));
  return w;
}

function drawFish(c, h) {
  const pts = fishSamples(h);
  const n = pts.length;
  const W0 = h.spec.width;
  const crush = h.damage / 100;
  const Lp = [], Rp = [], ws = [];
  for (const p of pts) {
    const w = fishWidth(h, p.u) / 2;
    ws.push(w);
    Lp.push([p.x + p.nx * w, p.y + p.ny * w]);
    Rp.push([p.x - p.nx * w, p.y - p.ny * w]);
  }

  // 背びれ（体の後ろに描く）
  c.strokeStyle = 'rgba(232,226,170,0.55)';
  c.lineWidth = 3;
  c.lineCap = 'round';
  c.beginPath();
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    if (p.u < 0.07 || p.u > 0.88) continue;
    const off = ws[i] + 1.2;
    const x = p.x + p.nx * off, y = p.y + p.ny * off;
    if (p.u < 0.075) c.moveTo(x, y); else c.lineTo(x, y);
  }
  c.stroke();

  // 体
  const mid = pts[Math.floor(n * 0.25)];
  const g = c.createLinearGradient(mid.x + mid.nx * W0 * 0.55, mid.y + mid.ny * W0 * 0.55, mid.x - mid.nx * W0 * 0.55, mid.y - mid.ny * W0 * 0.55);
  g.addColorStop(0, '#59646f');
  g.addColorStop(0.3, '#aab5bf');
  g.addColorStop(0.55, '#f5f8fb');
  g.addColorStop(0.8, '#dde4ea');
  g.addColorStop(1, '#97a2ac');

  const p0 = pts[0];
  const jaw = [p0.x - p0.tx * 6 - p0.nx * W0 * 0.12, p0.y - p0.ty * 6 - p0.ny * W0 * 0.12];

  c.beginPath();
  c.moveTo(jaw[0], jaw[1]);
  for (let i = 0; i < n; i++) c.lineTo(Lp[i][0], Lp[i][1]);
  for (let i = n - 1; i >= 0; i--) c.lineTo(Rp[i][0], Rp[i][1]);
  c.closePath();
  c.fillStyle = g;
  c.fill();
  c.strokeStyle = 'rgba(70,80,92,0.85)';
  c.lineWidth = 1;
  c.lineJoin = 'round';
  c.stroke();

  // つや・側線
  const line = (off, u0, u1, style, lw) => {
    c.strokeStyle = style; c.lineWidth = lw;
    c.beginPath();
    let first = true;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      if (p.u < u0 || p.u > u1) continue;
      const x = p.x + p.nx * ws[i] * off, y = p.y + p.ny * ws[i] * off;
      if (first) { c.moveTo(x, y); first = false; } else c.lineTo(x, y);
    }
    c.stroke();
  };
  line(0.15, 0.09, 0.9, 'rgba(90,100,112,0.35)', 0.8);
  line(-0.25, 0.08, 0.62, 'rgba(255,255,255,0.8)', 1.4);
  line(0.55, 0.08, 0.7, 'rgba(60,70,80,0.25)', 1.6);

  // 口
  const pm = pts[Math.min(n - 1, 3)];
  const open = Math.max(crush > 0.3 ? (crush - 0.3) * 1.6 : 0, h.thrash.state === 'thrash' ? 0.6 : 0, h.dropped ? 0.5 : 0);
  if (open > 0.05) {
    const mx = pm.x - pm.nx * ws[3] * 0.1, my = pm.y - pm.ny * ws[3] * 0.1;
    c.fillStyle = '#3a2830';
    c.beginPath();
    c.moveTo(p0.x + p0.nx * 1.5, p0.y + p0.ny * 1.5);
    c.lineTo(jaw[0] - p0.nx * open * 4, jaw[1] - p0.ny * open * 4);
    c.lineTo(mx, my);
    c.closePath();
    c.fill();
    c.fillStyle = '#fff';
    for (let k = 0; k < 2; k++) {
      const t = 0.3 + k * 0.3;
      const fx = lerp(p0.x, mx, t), fy = lerp(p0.y, my, t);
      c.beginPath();
      c.moveTo(fx + p0.nx * 1, fy + p0.ny * 1);
      c.lineTo(fx - p0.nx * 2.5 + p0.tx * 0.8, fy - p0.ny * 2.5 + p0.ty * 0.8);
      c.lineTo(fx + p0.tx * 1.6, fy + p0.ty * 1.6);
      c.fill();
    }
  } else {
    c.strokeStyle = 'rgba(50,55,65,0.8)';
    c.lineWidth = 0.9;
    c.beginPath();
    c.moveTo(jaw[0], jaw[1]);
    c.lineTo(pm.x - pm.nx * ws[3] * 0.15, pm.y - pm.ny * ws[3] * 0.15);
    c.stroke();
  }

  // 目（潰れるほど飛び出る）
  const ei = Math.min(n - 1, 2);
  const pe = pts[ei];
  const over = h.dropped ? 0 : Math.max(0, h.grip - h.spec.crushLine);
  const er = W0 * 0.2 * (1 + crush * 0.9 + over * 1.2);
  const ex = pe.x + pe.nx * ws[ei] * 0.22 + pe.tx * 2, ey = pe.y + pe.ny * ws[ei] * 0.22 + pe.ty * 2;
  c.fillStyle = '#f3efc8';
  c.beginPath(); c.arc(ex, ey, er, 0, Math.PI * 2); c.fill();
  c.strokeStyle = 'rgba(60,60,60,0.8)'; c.lineWidth = 0.8; c.stroke();
  if (crush > 0.8 || h.dropped) {
    c.strokeStyle = '#111'; c.lineWidth = 1.1;
    const q = er * 0.55;
    c.beginPath();
    c.moveTo(ex - q, ey - q); c.lineTo(ex + q, ey + q);
    c.moveTo(ex + q, ey - q); c.lineTo(ex - q, ey + q);
    c.stroke();
  } else {
    c.fillStyle = '#111';
    c.beginPath(); c.arc(ex, ey, er * (0.62 - crush * 0.3), 0, Math.PI * 2); c.fill();
    c.fillStyle = '#fff';
    c.beginPath(); c.arc(ex - er * 0.2, ey - er * 0.25, er * 0.18, 0, Math.PI * 2); c.fill();
  }

  // 潰れの汗
  if (crush > 0.35 && !h.dropped) {
    c.fillStyle = 'rgba(160,215,255,0.9)';
    const k = Math.sin(G.time * 6 + h.phase) * 2;
    for (const sgn of [1, -1]) {
      const x = ex + p0.nx * sgn * (W0 * 0.9), y = ey - 4 + k;
      c.beginPath(); c.moveTo(x, y - 4); c.quadraticCurveTo(x + 3, y + 1, x, y + 2); c.quadraticCurveTo(x - 3, y + 1, x, y - 4); c.fill();
    }
  }
}

// ===================================================================
// 描画：人物（オリジナル：青いロングダウン、耳あて、困り眉）
// ===================================================================
const COAT = { main: '#2f63d6', dark: '#1c3c96', light: '#6592f2', line: 'rgba(8,24,90,0.45)', hi: 'rgba(190,215,255,0.5)', zip: 'rgba(8,18,70,0.6)' };
const HAIR = '#3b2520';

/** ひじの位置。前腕はカメラ側に向くので、長さは固定しない */
function elbowFor(s, h, out) {
  const ey = s.y + clamp((h.y - s.y) * 0.5 + 28, 42, 78);
  const ex = lerp(s.x, h.x, 0.3) + out * 15;
  return { x: ex, y: ey };
}

function fistPositions(h) {
  const dirx = Math.sin(h.angle), diry = -Math.cos(h.angle);
  const hx = h.hand.x + h.hand.tx, hy = h.hand.y + h.hand.ty;
  const out = [];
  for (let k = 0; k < h.fists; k++) out.push({ x: hx - dirx * k * 24, y: hy - diry * k * 24 });
  return out;
}

function sceneFor(holders, mode, t) {
  return { holders, mode, t, expr: personExpr(holders) };
}

function drawCharacter(c, scene) {
  const { holders, mode, t, expr } = scene;
  const shaky = expr === 'strain' || expr === 'panic';
  const bx = shaky ? Math.sin(t * 55) * 0.8 : 0;
  const by = Math.sin(t * 2.2) * 1.2;
  const px = CX + bx;
  c.save();
  applyMirror(c);   // 向かい合った視点：本人の右手が画面の左

  // 影
  c.fillStyle = 'rgba(0,0,0,0.22)';
  ellipse(c, CX, GROUND_Y, 72, 9); c.fill();

  const hy = 116 + by;   // 顔の中心

  // 後ろ髪（ロング。肩からダウンの中へ）
  c.fillStyle = HAIR;
  c.beginPath();
  c.moveTo(px - 35, hy - 10);
  c.bezierCurveTo(px - 46, hy + 20, px - 50, hy + 50, px - 44, 204 + by);
  c.lineTo(px + 44, 204 + by);
  c.bezierCurveTo(px + 50, hy + 50, px + 46, hy + 20, px + 35, hy - 10);
  c.closePath(); c.fill();

  // 長靴（青と白）
  for (const sgn of [-1, 1]) {
    const x = CX + sgn * 20;
    c.fillStyle = '#2d5bc8'; rr(c, x - 15, 566, 30, 44, 8); c.fill();
    c.fillStyle = 'rgba(255,255,255,0.25)'; rr(c, x - 11, 572, 5, 26, 2.5); c.fill();
    c.fillStyle = '#eef3fb'; rr(c, x - 16, 596, 32, 5, 2); c.fill();
    c.fillStyle = '#1b2442'; rr(c, x - 17, 602, 34, 9, 4.5); c.fill();
  }

  // ロングダウン
  const top = 176 + by;
  const coatPath = () => {
    c.beginPath();
    c.moveTo(px - 44, top + 2);
    c.bezierCurveTo(px - 54, top + 8, px - 52, 360, px - 60, 574);
    c.quadraticCurveTo(px, 590, px + 60, 574);
    c.bezierCurveTo(px + 52, 360, px + 54, top + 8, px + 44, top + 2);
    c.quadraticCurveTo(px, top - 16, px - 44, top + 2);
    c.closePath();
  };
  coatPath();
  let g = c.createLinearGradient(px - 60, 0, px + 60, 0);
  g.addColorStop(0, COAT.dark); g.addColorStop(0.28, COAT.main); g.addColorStop(0.52, COAT.light); g.addColorStop(0.75, COAT.main); g.addColorStop(1, COAT.dark);
  c.fillStyle = g;
  c.fill();
  c.save();
  c.clip();
  // キルティング（シェブロン）：羽毛でふくらんだ感じに、線の間を明るく
  for (let y = top + 30; y < 610; y += 34) {
    c.strokeStyle = 'rgba(205,225,255,0.13)'; c.lineWidth = 12;
    c.beginPath(); c.moveTo(px - 64, y - 33); c.lineTo(px, y - 15); c.lineTo(px + 64, y - 33); c.stroke();
    c.strokeStyle = 'rgba(5,15,60,0.18)'; c.lineWidth = 5;
    c.beginPath(); c.moveTo(px - 64, y - 20); c.lineTo(px, y - 2); c.lineTo(px + 64, y - 20); c.stroke();
    c.strokeStyle = COAT.line; c.lineWidth = 1.7;
    c.beginPath(); c.moveTo(px - 64, y - 18); c.lineTo(px, y); c.lineTo(px + 64, y - 18); c.stroke();
  }
  // 前立て（ファスナーとスナップ）
  c.strokeStyle = COAT.zip; c.lineWidth = 2;
  c.beginPath(); c.moveTo(px + 1, top - 6); c.lineTo(px + 2, 584); c.stroke();
  c.strokeStyle = 'rgba(8,18,70,0.3)'; c.lineWidth = 1.2;
  c.beginPath(); c.moveTo(px + 9, top + 4); c.lineTo(px + 11, 584); c.stroke();
  for (let y = top + 40; y < 560; y += 52) {
    c.fillStyle = '#d6deea'; ellipse(c, px + 10, y, 2.2, 2.2); c.fill();
  }
  // ポケット
  for (const sg of [-1, 1]) {
    c.strokeStyle = 'rgba(8,18,70,0.55)'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(px + sg * 30, 392); c.lineTo(px + sg * 37, 424); c.stroke();
  }
  // すその影
  c.fillStyle = 'rgba(10,25,80,0.25)';
  c.fillRect(px - 70, 566, 140, 30);
  c.restore();
  // ファスナーの引き手
  c.fillStyle = '#e8edf5'; rr(c, px - 1, top + 6, 4, 9, 1.5); c.fill();
  // 胸のワッペン（魚）
  c.fillStyle = '#fff3d6';
  ellipse(c, px - 25, top + 30, 7, 3.2); c.fill();
  c.beginPath(); c.moveTo(px - 31, top + 30); c.lineTo(px - 36, top + 26); c.lineTo(px - 36, top + 34); c.fill();
  c.fillStyle = '#2a3a70'; ellipse(c, px - 21, top + 29.4, 0.9, 0.9); c.fill();

  // スタンドカラー
  g = c.createLinearGradient(px - 36, 0, px + 36, 0);
  g.addColorStop(0, COAT.dark); g.addColorStop(0.5, COAT.light); g.addColorStop(1, COAT.dark);
  c.fillStyle = g;
  rr(c, px - 36, 150 + by, 72, 36, 16); c.fill();
  c.strokeStyle = COAT.line; c.lineWidth = 1.4;
  c.beginPath(); c.moveTo(px - 32, 168 + by); c.quadraticCurveTo(px, 175 + by, px + 32, 168 + by); c.stroke();

  // マフラー（たれた端っこ＋首まわり）
  c.save();
  c.translate(px + 15, 160 + by); c.rotate(-0.12);
  c.fillStyle = '#f1e9dc'; rr(c, -7, 0, 15, 50, 5); c.fill();
  c.fillStyle = '#e46f7f'; c.fillRect(-7, 30, 15, 4); c.fillRect(-7, 37, 15, 2);
  c.strokeStyle = '#efe4d2'; c.lineWidth = 1.6; c.lineCap = 'round';
  for (let k = -5; k <= 5; k += 2.5) { c.beginPath(); c.moveTo(k, 50); c.lineTo(k, 56); c.stroke(); }
  c.restore();
  c.fillStyle = '#f4ede2';
  rr(c, px - 28, 138 + by, 56, 32, 14); c.fill();
  c.fillStyle = '#e46f7f'; c.fillRect(px - 27, 157 + by, 54, 3.5);
  c.strokeStyle = 'rgba(130,105,80,0.2)'; c.lineWidth = 1;
  for (let x = px - 23; x <= px + 23; x += 4.5) { c.beginPath(); c.moveTo(x, 141 + by); c.lineTo(x, 167 + by); c.stroke(); }

  // 頭は少し大きめに（かわいさ優先の頭身）
  c.save();
  c.translate(px, hy); c.scale(1.15, 1.15);
  drawHead(c, 0, 0, expr, t);
  c.restore();

  // 腕
  const SH = { l: { x: px - 42, y: 186 + by }, r: { x: px + 42, y: 186 + by } };
  const sleeves = [];
  let freeHand = null;
  if (mode === 'both') {
    const f = fistPositions(holders[0]);
    sleeves.push([SH.l, f[0], 1], [SH.r, f[1], -1]);
  } else if (mode === 'one') {
    const f = fistPositions(holders[0]);
    sleeves.push([SH.r, f[0], -1]);
    // 持っていない手はカメラに向けてピース（落としたときだけ下ろす）
    freeHand = expr === 'despair' ? { x: px - 62, y: 330, kind: 'hang' } : { x: px - 70, y: 136 + by, kind: 'peace' };
    sleeves.push([SH.l, freeHand, -1]);
  } else {
    sleeves.push([SH.l, fistPositions(holders[0])[0], 1], [SH.r, fistPositions(holders[1])[0], -1]);
  }
  for (const [s, hnd, bend] of sleeves) {
    const e = elbowFor(s, hnd, bend > 0 ? -1 : 1);
    drawSleeve(c, s, e, hnd);
  }

  // タチウオ（持っている）
  for (const h of holders) if (!h.dropped) drawFish(c, h);

  // 手
  for (const h of holders) {
    const fs = fistPositions(h);
    fs.forEach((f, k) => {
      const side = mode === 'dual' ? (h.hand.x < CX ? -1 : 1) : (k === 0 && mode === 'both' ? -1 : 1);
      if (h.dropped) drawOpenHand(c, f.x, f.y, side);
      else drawFist(c, f.x, f.y, h.angle, h.grip, side, h.crushing);
    });
  }
  if (freeHand) {
    if (freeHand.kind === 'peace') drawPeace(c, freeHand.x, freeHand.y);
    else drawFist(c, freeHand.x, freeHand.y, 0, 0.2, -1, false);
  }

  // 落ちたタチウオ
  for (const h of holders) if (h.dropped) drawFish(c, h);
  c.restore();
}

// ---- 一人称の視点：自分の手とタチウオ、向こうで撮ってくれる友だち
// 撮ってくれる友だち（緑のダウン、からし色のニット帽）
function drawPhotographer(c, x) {
  const y = 548;
  c.fillStyle = 'rgba(0,0,0,0.2)';
  ellipse(c, x, y, 24, 4.5); c.fill();
  // 脚と靴
  c.fillStyle = '#34405a';
  rr(c, x - 11, y - 30, 9, 28, 3); c.fill();
  rr(c, x + 2, y - 30, 9, 28, 3); c.fill();
  c.fillStyle = '#7a4f34';
  rr(c, x - 14, y - 7, 13, 8, 3.5); c.fill();
  rr(c, x + 1, y - 7, 13, 8, 3.5); c.fill();
  // ダウン
  const top = y - 86;
  const body = () => {
    c.beginPath();
    c.moveTo(x - 16, top);
    c.quadraticCurveTo(x - 26, y - 60, x - 22, y - 25);
    c.quadraticCurveTo(x, y - 19, x + 22, y - 25);
    c.quadraticCurveTo(x + 26, y - 60, x + 16, top);
    c.quadraticCurveTo(x, top - 6, x - 16, top);
    c.closePath();
  };
  body();
  const g = c.createLinearGradient(x - 24, 0, x + 24, 0);
  g.addColorStop(0, '#2f7a54'); g.addColorStop(0.45, '#58b585'); g.addColorStop(1, '#2f7a54');
  c.fillStyle = g; c.fill();
  c.save(); c.clip();
  c.strokeStyle = 'rgba(10,50,30,0.45)'; c.lineWidth = 1.2;
  for (let yy = top + 12; yy < y - 20; yy += 11) {
    c.beginPath(); c.moveTo(x - 30, yy - 2); c.quadraticCurveTo(x, yy + 3, x + 30, yy - 2); c.stroke();
  }
  c.strokeStyle = 'rgba(10,40,25,0.55)'; c.lineWidth = 1.2;
  c.beginPath(); c.moveTo(x, top - 3); c.lineTo(x, y - 20); c.stroke();
  c.restore();
  // マフラー
  c.fillStyle = '#e0614f'; rr(c, x - 13, top - 7, 26, 10, 5); c.fill();
  c.fillRect(x + 5, top, 6, 16);

  // 頭
  const hy = y - 104;
  c.fillStyle = '#5a3a28';
  ellipse(c, x, hy - 1, 17, 16.5); c.fill();
  c.fillStyle = '#fbe3d2';
  ellipse(c, x, hy + 2, 14, 13.5); c.fill();
  c.fillStyle = 'rgba(250,130,145,0.55)';
  ellipse(c, x - 9, hy + 8, 3.6, 2.2); c.fill();
  ellipse(c, x + 9, hy + 8, 3.6, 2.2); c.fill();
  // にっこり口
  c.strokeStyle = '#a0505a'; c.lineWidth = 1.3; c.lineCap = 'round';
  c.beginPath(); c.arc(x, hy + 9.5, 3, 0.15 * Math.PI, 0.85 * Math.PI); c.stroke();
  // 横の髪
  c.fillStyle = '#5a3a28';
  for (const sg of [-1, 1]) {
    c.beginPath(); c.moveTo(x + sg * 14, hy - 6); c.quadraticCurveTo(x + sg * 18, hy + 6, x + sg * 14, hy + 12); c.lineTo(x + sg * 11, hy + 2); c.closePath(); c.fill();
  }
  // ニット帽
  c.fillStyle = '#f0b23c';
  c.beginPath(); c.arc(x, hy - 5, 16.5, Math.PI, Math.PI * 2); c.closePath(); c.fill();
  c.strokeStyle = 'rgba(150,90,20,0.35)'; c.lineWidth = 1;
  for (let k = -12; k <= 12; k += 4) { c.beginPath(); c.moveTo(x + k * 0.8, hy - 19); c.lineTo(x + k, hy - 7); c.stroke(); }
  c.fillStyle = '#e0952a'; rr(c, x - 17.5, hy - 9, 35, 8, 4); c.fill();
  c.fillStyle = '#fff'; ellipse(c, x, hy - 23, 5.5, 5); c.fill();

  // 腕（カメラを顔の前で構える）
  c.strokeStyle = '#3f9467'; c.lineWidth = 9; c.lineCap = 'round';
  c.beginPath(); c.moveTo(x - 16, top + 8); c.quadraticCurveTo(x - 25, hy + 14, x - 16, hy + 2); c.stroke();
  c.beginPath(); c.moveTo(x + 16, top + 8); c.quadraticCurveTo(x + 25, hy + 14, x + 16, hy + 2); c.stroke();
  // カメラ
  c.fillStyle = '#2a2d35'; rr(c, x - 15, hy - 6, 30, 13, 3.5); c.fill();
  c.fillStyle = '#2a2d35'; rr(c, x - 6, hy - 9, 10, 4, 1.5); c.fill();
  c.fillStyle = '#555a66'; ellipse(c, x, hy + 0.5, 5.5, 5.5); c.fill();
  c.fillStyle = '#9fc0ea'; ellipse(c, x, hy + 0.5, 3, 3); c.fill();
  c.fillStyle = '#fff'; ellipse(c, x - 1, hy - 0.5, 1, 1); c.fill();
  c.fillStyle = '#ffe250'; rr(c, x + 8, hy - 4, 4, 3, 1); c.fill();
  // 手袋（クリーム色のミトン）
  c.fillStyle = '#efe6d6';
  ellipse(c, x - 16, hy + 1, 4.8, 5.5); c.fill();
  ellipse(c, x + 16, hy + 1, 4.8, 5.5); c.fill();

  if (G.flash > 0.2) {
    const fg = c.createRadialGradient(x, hy, 0, x, hy, 60);
    fg.addColorStop(0, 'rgba(255,255,255,0.95)'); fg.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = fg; c.fillRect(x - 60, hy - 60, 120, 120);
  }
}

function drawFPSleeve(c, sh, f) {
  const mx = lerp(sh.x, f.x, 0.5), my = lerp(sh.y, f.y, 0.5) + 14;
  const path = () => { c.beginPath(); c.moveTo(sh.x, sh.y); c.quadraticCurveTo(mx, my, f.x, f.y + 6); };
  c.lineCap = 'round';
  path(); c.strokeStyle = COAT.dark; c.lineWidth = 44; c.stroke();
  path(); c.strokeStyle = COAT.main; c.lineWidth = 37; c.stroke();
  // キルティング
  c.strokeStyle = COAT.line; c.lineWidth = 1.6;
  for (let k = 1; k < 7; k++) {
    const t = k / 7.5, it = 1 - t;
    const x = it * it * sh.x + 2 * it * t * mx + t * t * f.x;
    const y = it * it * sh.y + 2 * it * t * my + t * t * (f.y + 6);
    const tx = 2 * it * (mx - sh.x) + 2 * t * (f.x - mx), ty = 2 * it * (my - sh.y) + 2 * t * (f.y + 6 - my);
    const l = Math.hypot(tx, ty) || 1, nx = -ty / l, ny = tx / l;
    c.beginPath(); c.moveTo(x + nx * 17, y + ny * 17); c.quadraticCurveTo(x + tx / l * 5, y + ty / l * 5, x - nx * 17, y - ny * 17); c.stroke();
  }
  // 袖口
  c.strokeStyle = '#26272c'; c.lineWidth = 20;
  c.beginPath();
  const dx = f.x - mx, dy = f.y - my, l = Math.hypot(dx, dy) || 1;
  c.moveTo(f.x - dx / l * 14, f.y + 6 - dy / l * 14); c.lineTo(f.x - dx / l * 4, f.y + 6 - dy / l * 4); c.stroke();
}

function drawFPScene(c, st) {
  const hs = G.holders;
  const px = st.mode === 'both' ? 92 : st.mode === 'one' ? 112 : CX;
  // 近くに立っているカメラマン（カメラがだいたい目の高さ）
  c.save();
  c.translate(px, 500); c.scale(1.8, 1.8); c.translate(-px, -548);
  drawPhotographer(c, px);
  c.restore();
  if (G.state === 'shot' && G.results.length === 0 && G.phase === 'receive') {
    const bob = Math.sin(G.time * 6) * 3;
    txt(c, "カメラマン", px, 280 + bob, 13, { color: '#ffe250', stroke: 'rgba(0,0,0,0.65)', sw: 4 });
    txt(c, "▼", px, 296 + bob, 12, { color: '#ffe250', stroke: 'rgba(0,0,0,0.65)', sw: 3 });
  }
  c.save();
  applyFP(c);
  // 前腕は画面の横から、手と同じ高さで出てくる
  const SL = (f) => ({ x: CX - 250, y: f.y + 46 }), SR = (f) => ({ x: CX + 250, y: f.y + 46 });
  const pairs = [];
  if (st.mode === 'both') { const f = fistPositions(hs[0]); pairs.push([SL(f[0]), f[0]], [SR(f[1]), f[1]]); }
  else if (st.mode === 'one') { const f = fistPositions(hs[0])[0]; pairs.push([SR(f), f]); }
  else { const a = fistPositions(hs[0])[0], b = fistPositions(hs[1])[0]; pairs.push([SL(a), a], [SR(b), b]); }
  for (const [sh, f] of pairs) drawFPSleeve(c, sh, f);
  for (const h of hs) if (!h.dropped) drawFish(c, h);
  for (const h of hs) {
    fistPositions(h).forEach((f, k) => {
      const side = st.mode === 'dual' ? (h.hand.x < CX ? -1 : 1) : (k === 0 && st.mode === 'both' ? -1 : 1);
      if (h.dropped) drawOpenHand(c, f.x, f.y, side);
      else drawFist(c, f.x, f.y, h.angle, h.grip, side, h.crushing);
    });
  }
  for (const h of hs) if (h.dropped) drawFish(c, h);
  c.restore();
}

function drawGuide(c, h) {
  const g = h.guide;
  if (!g || h.dropped) return;
  const pts = fishSamples(g), n = pts.length;
  c.beginPath();
  for (let i = 0; i < n; i++) {
    const w = fishWidth(g, pts[i].u) / 2 + 1.5;
    if (i === 0) c.moveTo(pts[i].x + pts[i].nx * w, pts[i].y + pts[i].ny * w);
    else c.lineTo(pts[i].x + pts[i].nx * w, pts[i].y + pts[i].ny * w);
  }
  for (let i = n - 1; i >= 0; i--) {
    const w = fishWidth(g, pts[i].u) / 2 + 1.5;
    c.lineTo(pts[i].x - pts[i].nx * w, pts[i].y - pts[i].ny * w);
  }
  c.closePath();
  const pulse = 0.5 + 0.5 * Math.sin(G.time * 6);
  c.fillStyle = h.aligned ? 'rgba(120,255,160,0.08)' : `rgba(255,240,150,${0.08 + pulse * 0.07})`;
  c.fill();
  c.setLineDash([5, 4]);
  c.lineWidth = 1.5;
  c.strokeStyle = h.aligned ? 'rgba(120,255,160,0.95)' : 'rgba(255,226,80,0.9)';
  c.stroke();
  c.setLineDash([]);
  // 目の位置の目印
  const p = pts[2];
  c.beginPath(); c.arc(p.x, p.y, 2.4, 0, Math.PI * 2);
  c.strokeStyle = c.fillStyle = h.aligned ? 'rgba(120,255,160,0.95)' : 'rgba(255,226,80,0.9)';
  c.lineWidth = 1; c.stroke();
}

function drawSleeve(c, s, e, h) {
  c.lineCap = 'round';
  c.lineJoin = 'round';
  const path = () => { c.beginPath(); c.moveTo(s.x, s.y); c.lineTo(e.x, e.y); c.lineTo(h.x, h.y); };
  path(); c.strokeStyle = COAT.dark; c.lineWidth = 22; c.stroke();
  path(); c.strokeStyle = COAT.main; c.lineWidth = 17; c.stroke();
  c.beginPath(); c.moveTo(lerp(s.x, e.x, 0.2), lerp(s.y, e.y, 0.2) - 3); c.lineTo(e.x, e.y - 3);
  c.strokeStyle = COAT.hi; c.lineWidth = 4; c.stroke();
  // 袖口
  const cx = lerp(e.x, h.x, 0.82), cy = lerp(e.y, h.y, 0.82);
  c.beginPath(); c.moveTo(cx, cy); c.lineTo(lerp(e.x, h.x, 0.9), lerp(e.y, h.y, 0.9));
  c.strokeStyle = '#2a2b31'; c.lineWidth = 16; c.stroke();
}

function drawFist(c, x, y, ang, grip, side, crushing) {
  c.save();
  c.translate(x, y);
  c.rotate(ang);
  const sq = 1 - grip * 0.12;
  const w = 31 * sq, hh = 25;
  c.fillStyle = '#212226';
  rr(c, -w / 2, -hh / 2, w, hh, 9); c.fill();
  // 指
  c.strokeStyle = '#4b4d55';
  c.lineWidth = 1.3;
  for (let k = 1; k <= 3; k++) {
    const yy = -hh / 2 + (k * hh) / 4;
    c.beginPath(); c.moveTo(-w / 2 + 4, yy); c.lineTo(w / 2 - 4, yy); c.stroke();
  }
  // 指先（手前側）
  c.fillStyle = '#2d2e34';
  for (let k = 0; k < 4; k++) {
    ellipse(c, side * (w / 2 - 3), -hh / 2 + 3.2 + k * (hh / 4), 3.6, 3);
    c.fill();
  }
  // 親指
  c.fillStyle = '#2a2b30';
  ellipse(c, -side * 4, -hh / 2 + 1, 9, 4.6, side * 0.15); c.fill();
  c.fillStyle = 'rgba(255,255,255,0.12)';
  rr(c, -w / 2 + 3, -hh / 2 + 2, w * 0.4, 3, 1.5); c.fill();
  c.restore();
  // 力みの線
  if (grip > 0.55) {
    const k = (grip - 0.55) / 0.45;
    c.strokeStyle = crushing ? `rgba(255,90,70,${0.5 + k * 0.5})` : `rgba(255,255,255,${0.4 + k * 0.4})`;
    c.lineWidth = 1.8;
    c.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const a = (-0.5 + i * 0.5) + (side > 0 ? 0 : Math.PI);
      const r0 = 20 + Math.sin(G.time * 30 + i) * 1.5, r1 = r0 + 4 + k * 5;
      c.beginPath();
      c.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
      c.lineTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1);
      c.stroke();
    }
  }
}

function drawOpenHand(c, x, y, side) {
  c.fillStyle = '#212226';
  ellipse(c, x, y, 12, 11); c.fill();
  c.strokeStyle = '#212226';
  c.lineCap = 'round';
  c.lineWidth = 6;
  for (let k = 0; k < 4; k++) {
    const a = -Math.PI / 2 + (k - 1.5) * 0.38;
    c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.cos(a) * 20, y + Math.sin(a) * 20); c.stroke();
  }
  c.beginPath(); c.moveTo(x, y); c.lineTo(x + side * 16, y + 4); c.stroke();
}

function drawPeace(c, x, y) {
  c.strokeStyle = '#212226';
  c.lineCap = 'round';
  c.lineWidth = 6.5;
  c.beginPath(); c.moveTo(x - 2, y); c.lineTo(x - 7, y - 21); c.stroke();
  c.beginPath(); c.moveTo(x + 3, y); c.lineTo(x + 7, y - 20); c.stroke();
  c.fillStyle = '#212226';
  rr(c, x - 11, y - 6, 22, 20, 8); c.fill();
  c.fillStyle = '#2f3036';
  ellipse(c, x + 8, y + 2, 5, 4); c.fill();
}

function facePath(c, fx, fy) {
  c.beginPath();
  c.moveTo(fx, fy - 26);
  c.bezierCurveTo(fx + 17, fy - 26, fx + 27, fy - 15, fx + 27, fy + 1);
  c.bezierCurveTo(fx + 27, fy + 13, fx + 21, fy + 21, fx + 12, fy + 25.5);
  c.quadraticCurveTo(fx, fy + 30, fx - 12, fy + 25.5);
  c.bezierCurveTo(fx - 21, fy + 21, fx - 27, fy + 13, fx - 27, fy + 1);
  c.bezierCurveTo(fx - 27, fy - 15, fx - 17, fy - 26, fx, fy - 26);
  c.closePath();
}

// ふつうの目（うるうる）。sg：-1=向かって左の目
function drawEye(c, x, y, sg, teary, t) {
  c.fillStyle = '#fff'; ellipse(c, x, y + 0.5, 5.8, 6.8); c.fill();
  const g = c.createLinearGradient(0, y - 6, 0, y + 7);
  g.addColorStop(0, '#2a1410'); g.addColorStop(0.5, '#6e3a2a'); g.addColorStop(1, '#d08a5c');
  c.fillStyle = g; ellipse(c, x + sg * 0.3, y + 1, 5, 6.2); c.fill();
  c.fillStyle = '#1a0c0a'; ellipse(c, x + sg * 0.3, y + 0.4, 2.4, 3.2); c.fill();
  // 下の照り返し
  c.fillStyle = 'rgba(255,215,175,0.55)'; ellipse(c, x + sg * 0.3, y + 4.6, 2.8, 1.3); c.fill();
  // ハイライト
  c.fillStyle = '#fff';
  ellipse(c, x - 1.6, y - 2.2, 2.1, 2.5); c.fill();
  ellipse(c, x + 2, y + 2.8, 1, 1); c.fill();
  if (teary) {
    const w = Math.sin(t * 9 + sg) * 0.4;
    ellipse(c, x + 1.6, y - 3 + w, 1.1, 1.1); c.fill();
    c.fillStyle = 'rgba(160,215,255,0.8)'; ellipse(c, x, y + 5.2, 5.6, 2.2); c.fill();
    c.fillStyle = 'rgba(255,255,255,0.9)'; ellipse(c, x - 2, y + 4.8, 1.6, 0.7); c.fill();
  }
  // 上まつげ（目じりが少し下がる）
  drawLash(c, x, y, sg);
}

function drawLash(c, x, y, sg) {
  c.strokeStyle = '#24130f'; c.lineCap = 'round'; c.lineJoin = 'round';
  c.lineWidth = 2.4;
  c.beginPath();
  c.moveTo(x - sg * 6.2, y - 4.4);
  c.quadraticCurveTo(x - sg * 0.5, y - 9, x + sg * 6.4, y - 3);
  c.lineTo(x + sg * 8, y - 4.6);
  c.stroke();
  c.lineWidth = 1.3;
  c.beginPath(); c.moveTo(x + sg * 5.6, y - 4.6); c.lineTo(x + sg * 7.4, y - 7); c.stroke();
  // 下まつげ
  c.strokeStyle = 'rgba(60,30,25,0.6)'; c.lineWidth = 0.9;
  c.beginPath(); c.moveTo(x + sg * 1.5, y + 7.6); c.lineTo(x + sg * 4.6, y + 6.4); c.stroke();
}

function drawHead(c, fx, fy, expr, t) {
  const ey = fy + 6, ex = 11;

  // 頭（後ろの髪のかたまり）
  c.fillStyle = HAIR;
  ellipse(c, fx, fy - 5, 32, 31); c.fill();

  // 顔
  facePath(c, fx, fy);
  let g = c.createRadialGradient(fx - 4, fy + 2, 4, fx, fy + 2, 30);
  g.addColorStop(0, '#fff0e4'); g.addColorStop(1, '#f7d6c3');
  c.fillStyle = g; c.fill();

  // 絶望：おでこに青い影とたて線
  if (expr === 'despair') {
    c.save(); facePath(c, fx, fy); c.clip();
    g = c.createLinearGradient(0, fy - 26, 0, fy + 2);
    g.addColorStop(0, 'rgba(70,90,200,0.55)'); g.addColorStop(1, 'rgba(70,90,200,0)');
    c.fillStyle = g; c.fillRect(fx - 30, fy - 30, 60, 34);
    c.restore();
  }

  // 頬
  const blush = expr === 'strain' ? 0.75 : expr === 'tense' ? 0.62 : 0.5;
  for (const sg of [-1, 1]) {
    g = c.createRadialGradient(fx + sg * 16, fy + 14, 0, fx + sg * 16, fy + 14, 7.5);
    g.addColorStop(0, `rgba(255,120,140,${blush})`); g.addColorStop(1, 'rgba(255,120,140,0)');
    c.fillStyle = g; ellipse(c, fx + sg * 16, fy + 14, 8, 5); c.fill();
    c.strokeStyle = `rgba(230,80,100,${blush * 0.8})`; c.lineWidth = 0.9; c.lineCap = 'round';
    for (let k = -1; k <= 1; k++) {
      const x = fx + sg * 16 + k * 2.6;
      c.beginPath(); c.moveTo(x + 1, fy + 12.3); c.lineTo(x - 1, fy + 15.3); c.stroke();
    }
  }

  // 目
  for (const sg of [-1, 1]) {
    const x = fx + sg * ex;
    if (expr === 'strain') {
      // ＞＜
      c.strokeStyle = '#24130f'; c.lineWidth = 2.6; c.lineCap = 'round'; c.lineJoin = 'round';
      c.beginPath();
      c.moveTo(x + sg * 5, ey - 4.5); c.lineTo(x - sg * 3.5, ey + 0.5); c.lineTo(x + sg * 5, ey + 5);
      c.stroke();
    } else if (expr === 'panic') {
      const j = Math.sin(t * 47 + sg) * 0.5;
      c.fillStyle = '#fff'; ellipse(c, x, ey + 0.5, 6, 7); c.fill();
      c.strokeStyle = '#24130f'; c.lineWidth = 1.1; c.stroke();
      c.fillStyle = '#3a1f18'; ellipse(c, x + j, ey + 1, 2.2, 2.7); c.fill();
      c.fillStyle = '#fff'; ellipse(c, x + j - 0.7, ey, 0.8, 0.8); c.fill();
      drawLash(c, x, ey, sg);
    } else {
      drawEye(c, x, ey, sg, expr === 'despair', t);
    }
  }

  // 涙
  if (expr === 'despair') {
    c.fillStyle = 'rgba(140,205,255,0.85)';
    for (const sg of [-1, 1]) {
      const x = fx + sg * (ex + 1.5), y0 = ey + 7;
      const len = 13 + Math.sin(t * 6 + sg) * 2;
      c.beginPath();
      c.moveTo(x - 1.6, y0); c.lineTo(x + 1.6, y0);
      c.quadraticCurveTo(x + 2.4, y0 + len * 0.6, x + 1.4, y0 + len);
      c.lineTo(x - 1.4, y0 + len);
      c.quadraticCurveTo(x - 2.4, y0 + len * 0.6, x - 1.6, y0);
      c.fill();
      ellipse(c, x, y0 + len + 1.5, 2.2, 2.6); c.fill();
    }
  }

  // 鼻
  c.fillStyle = 'rgba(205,130,115,0.6)'; ellipse(c, fx + 0.5, fy + 15.5, 0.9, 0.7); c.fill();

  // 口
  const my = fy + 19.5;
  if (expr === 'smile') {
    // 困り笑い（小さく開いた口）
    c.fillStyle = '#a8384a';
    c.beginPath(); c.moveTo(fx - 4.5, my); c.quadraticCurveTo(fx, my + 1.2, fx + 4.5, my); c.quadraticCurveTo(fx + 3, my + 6.5, fx, my + 6.5); c.quadraticCurveTo(fx - 3, my + 6.5, fx - 4.5, my); c.fill();
    c.fillStyle = '#f08a98'; ellipse(c, fx, my + 4.8, 2.4, 1.4); c.fill();
  } else if (expr === 'strain') {
    c.fillStyle = '#fff'; rr(c, fx - 5.5, my - 0.5, 11, 5.5, 2.5); c.fill();
    c.strokeStyle = '#a0505a'; c.lineWidth = 0.9; rr(c, fx - 5.5, my - 0.5, 11, 5.5, 2.5); c.stroke();
    c.beginPath(); c.moveTo(fx - 5.5, my + 2.2); c.lineTo(fx + 5.5, my + 2.2); c.stroke();
  } else if (expr === 'tense') {
    // むぐっ（口をきゅっと結ぶ）
    c.strokeStyle = '#a0505a'; c.lineWidth = 1.5; c.lineCap = 'round';
    c.beginPath(); c.moveTo(fx - 4, my + 2.5); c.quadraticCurveTo(fx - 2, my + 0.6, fx, my + 2.2); c.quadraticCurveTo(fx + 2, my + 3.8, fx + 4, my + 1.8); c.stroke();
  } else if (expr === 'panic') {
    c.strokeStyle = '#a0505a'; c.lineWidth = 1.5; c.lineCap = 'round'; c.lineJoin = 'round';
    c.beginPath(); c.moveTo(fx - 5, my + 2);
    for (let k = 1; k <= 4; k++) c.lineTo(fx - 5 + k * 2.5, my + 2 + (k % 2 ? -1.8 : 0));
    c.stroke();
  } else {
    c.fillStyle = '#7a2f3a';
    c.beginPath(); c.moveTo(fx - 5, my + 1); c.quadraticCurveTo(fx, my - 1.5, fx + 5, my + 1); c.quadraticCurveTo(fx + 4, my + 8, fx, my + 8); c.quadraticCurveTo(fx - 4, my + 8, fx - 5, my + 1); c.fill();
    c.fillStyle = '#e07a88'; ellipse(c, fx, my + 6.3, 2.8, 1.5); c.fill();
  }

  // 横の髪（顔の両側に長くたれる）
  c.fillStyle = HAIR;
  for (const sg of [-1, 1]) {
    c.beginPath();
    c.moveTo(fx + sg * 22, fy - 16);
    c.quadraticCurveTo(fx + sg * 34, fy + 10, fx + sg * 31, fy + 42);
    c.lineTo(fx + sg * 26, fy + 32);
    c.lineTo(fx + sg * 23, fy + 38);
    c.quadraticCurveTo(fx + sg * 26, fy + 8, fx + sg * 19, fy - 6);
    c.closePath();
    c.fill();
  }

  // 前髪
  const pts = [[29, 3], [24, -13], [19, -6], [13, -16], [8, -9], [2, -17], [-3, -8], [-9, -16], [-15, -7], [-20, -14], [-25, -5], [-27, -12], [-29, 3]];
  c.fillStyle = HAIR;
  c.beginPath();
  c.moveTo(fx + 31, fy + 4);
  c.lineTo(fx + pts[0][0], fy + pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const tip = y1 > y0;
    const cpx = tip ? x0 : x1;
    c.quadraticCurveTo(fx + cpx, fy + (y0 + y1) / 2, fx + x1, fy + y1);
  }
  c.lineTo(fx - 31, fy + 4);
  c.bezierCurveTo(fx - 33, fy - 30, fx - 16, fy - 37, fx, fy - 37);
  c.bezierCurveTo(fx + 16, fy - 37, fx + 33, fy - 30, fx + 31, fy + 4);
  c.closePath();
  c.fill();
  // 髪のつや（天使の輪）
  c.strokeStyle = 'rgba(255,225,205,0.3)'; c.lineWidth = 3; c.lineCap = 'round';
  c.beginPath(); c.arc(fx, fy - 4, 27, Math.PI * 1.18, Math.PI * 1.42); c.stroke();
  c.beginPath(); c.arc(fx, fy - 4, 27, Math.PI * 1.55, Math.PI * 1.78); c.stroke();
  // 毛束の線
  c.strokeStyle = 'rgba(0,0,0,0.22)'; c.lineWidth = 0.9;
  for (const [x, y] of [[13, -16], [2, -17], [-9, -16], [-20, -14]]) {
    c.beginPath(); c.moveTo(fx + x * 0.6, fy - 30); c.quadraticCurveTo(fx + x * 0.9, fy - 24, fx + x, fy + y - 1); c.stroke();
  }

  // 困り眉（前髪の上に透けて見える。内側が上がる）
  const lift = { smile: 2.2, tense: 3.2, strain: 3.6, panic: 4.2, despair: 4.8 }[expr] || 2.2;
  for (const sg of [-1, 1]) {
    const x = fx + sg * ex;
    const brow = () => {
      c.beginPath();
      c.moveTo(x + sg * 7, ey - 9);
      c.quadraticCurveTo(x + sg * 1, ey - 11.5 - lift * 0.4, x - sg * 5.5, ey - 11 - lift);
    };
    c.lineCap = 'round';
    brow(); c.strokeStyle = 'rgba(255,236,224,0.65)'; c.lineWidth = 4.2; c.stroke();
    brow(); c.strokeStyle = '#4a2a22'; c.lineWidth = 1.9; c.stroke();
  }
  if (expr === 'despair') {
    c.strokeStyle = 'rgba(70,90,200,0.6)'; c.lineWidth = 1.1;
    for (let k = 0; k < 5; k++) { c.beginPath(); c.moveTo(fx - 8 + k * 4, fy - 16); c.lineTo(fx - 8 + k * 4, fy - 9); c.stroke(); }
  }

  // ふわふわの耳あて
  c.strokeStyle = '#e8819b'; c.lineWidth = 4.2; c.lineCap = 'round';
  c.beginPath(); c.arc(fx, fy + 1, 31.5, Math.PI * 1.04, Math.PI * 1.96); c.stroke();
  c.strokeStyle = 'rgba(255,255,255,0.45)'; c.lineWidth = 1.2;
  c.beginPath(); c.arc(fx, fy + 0.5, 31.5, Math.PI * 1.3, Math.PI * 1.5); c.stroke();
  for (const sg of [-1, 1]) {
    const mx = fx + sg * 31, my2 = fy + 3;
    c.fillStyle = '#f6b8c8';
    for (let k = 0; k < 9; k++) {
      const a = (k / 9) * Math.PI * 2;
      ellipse(c, mx + Math.cos(a) * 8.5, my2 + Math.sin(a) * 8.5, 3.6, 3.6); c.fill();
    }
    ellipse(c, mx, my2, 9.5, 9.5); c.fill();
    c.fillStyle = '#fbd7e1'; ellipse(c, mx - 1.5, my2 - 1.5, 6.5, 6.5); c.fill();
    c.fillStyle = 'rgba(255,255,255,0.8)'; ellipse(c, mx - 3, my2 - 3.5, 2.2, 1.6); c.fill();
  }

  // 汗
  if (expr === 'strain' || expr === 'panic' || expr === 'tense') {
    const drop = (sx, sy, s) => {
      c.beginPath(); c.moveTo(sx, sy - 6 * s); c.quadraticCurveTo(sx + 5 * s, sy + 2 * s, sx, sy + 3 * s); c.quadraticCurveTo(sx - 5 * s, sy + 2 * s, sx, sy - 6 * s);
      c.fillStyle = 'rgba(140,205,255,0.95)'; c.fill();
      c.strokeStyle = 'rgba(60,120,200,0.6)'; c.lineWidth = 0.8; c.stroke();
      c.fillStyle = '#fff'; ellipse(c, sx - 1 * s, sy - 0.5 * s, 0.9 * s, 1.3 * s); c.fill();
    };
    drop(fx + 21, fy - 12 + Math.sin(t * 7) * 1.5, 1.1);
    if (expr === 'panic') drop(fx - 22, fy - 8 + Math.sin(t * 7 + 1) * 1.5, 0.8);
  }
}

// ===================================================================
// 描画：UI
// ===================================================================
function drawGripMeter(c, h, mode) {
  if (h.dropped) return;
  const f0 = fistPositions(h)[0];
  const f = toScreen(f0.x, f0.y);
  const side = mode !== 'both' && f.x < CX ? -1 : 1;   // 手の外側に出す
  const x = f.x + side * 28 * viewZ() - 4, y = f.y - 22, hh = 44, w = 8;
  c.fillStyle = 'rgba(0,0,0,0.45)';
  rr(c, x - 2, y - 2, w + 4, hh + 4, 4); c.fill();
  let col = '#5ee07a';
  if (h.crushing) col = '#ff4b3e';
  else if (h.slipping) col = (Math.floor(G.time * 10) % 2) ? '#4aa3ff' : '#a8d4ff';
  c.fillStyle = col;
  const fh = hh * h.grip;
  rr(c, x, y + hh - fh, w, Math.max(0.1, fh), 2.5); c.fill();
}

function drawViewfinder(c) {
  c.strokeStyle = 'rgba(255,255,255,0.85)';
  c.lineWidth = 3;
  c.lineCap = 'square';
  const m = 14, x0 = m, y0 = 82, x1 = W - m, y1 = H - 46, l = 22;
  [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]].forEach(([x, y, sx, sy]) => {
    c.beginPath(); c.moveTo(x, y + sy * l); c.lineTo(x, y); c.lineTo(x + sx * l, y); c.stroke();
  });
  // ピント枠
  c.lineWidth = 1.2;
  c.strokeStyle = 'rgba(255,255,255,0.4)';
  c.strokeRect(CX - 10, 330 - 10, 20, 20);
}

function drawCameraIcon(c, x, y, s) {
  c.save();
  c.translate(x, y); c.scale(s, s);
  c.fillStyle = '#2a2d35';
  rr(c, -22, -14, 44, 30, 6); c.fill();
  rr(c, -8, -19, 16, 7, 2); c.fill();
  c.fillStyle = '#5b6070'; c.beginPath(); c.arc(0, 1, 11, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#9fc0ea'; c.beginPath(); c.arc(0, 1, 6.5, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#fff'; c.beginPath(); c.arc(-2, -1, 2, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#ffe250'; rr(c, 12, -10, 6, 4, 1); c.fill();
  c.restore();
}

function drawIntroPanel(c) {
  const t = G.phaseT;
  const a = Math.min(1, t * 5);
  c.globalAlpha = a;
  c.fillStyle = 'rgba(10,15,20,0.82)';
  rr(c, 28, 214, W - 56, 150, 18); c.fill();
  if (t < 1.1) {
    const pop = 1 + Math.max(0, 0.25 - t) * 1.2;
    c.save(); c.translate(CX, 268); c.scale(pop, pop);
    txt(c, '釣れたー！', 0, 0, 38, { color: '#fff', stroke: '#2f63d6', sw: 8 });
    c.restore();
    txt(c, 'タチウオ、ゲット！', CX, 326, 15, { color: '#ffe250' });
  } else {
    const pop = 1 + Math.max(0, 1.35 - t) * 1.2;
    drawCameraIcon(c, CX, 252, 1.4 * pop);
    if (t > 2.0 && t < 2.15) {
      const g = c.createRadialGradient(CX, 248, 0, CX, 248, 50);
      g.addColorStop(0, 'rgba(255,255,255,0.95)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g; c.fillRect(CX - 50, 198, 100, 100);
    }
    txt(c, '記念写真 撮るよー！', CX, 306, 26, { color: '#fff', stroke: '#e06a2c', sw: 6 });
    txt(c, 'シャッターが切れるまで、きれいに持っていよう', CX, 340, 12, { color: 'rgba(255,255,255,0.85)', weight: 700 });
  }
  c.globalAlpha = 1;
}

function drawGuides(c) {
  c.save();
  if (fpActive()) applyFP(c); else applyMirror(c);
  for (const h of G.holders) drawGuide(c, h);
  c.restore();
  // ラベル
  G.holders.forEach((h, i) => {
    if (!h.guide || h.dropped) return;
    const p = toScreen(h.guide.nodes[0].x, h.guide.nodes[0].y);
    const off = h.headOff;
    let label, col;
    if (h.aligned) { label = 'ピッタリ！'; col = '#7dffa6'; }
    else if (off > 0) { label = '▲ もうちょい上'; col = '#ffe250'; }
    else { label = '▼ もうちょい下'; col = '#ffe250'; }
    const lx = G.holders.length === 2 ? p.x + (p.x < CX ? -6 : 6) : p.x;
    txt(c, label, clamp(lx, 50, W - 50), p.y - 14, 12, { color: col, stroke: 'rgba(0,0,0,0.6)', sw: 3 });
  });
}

function drawBubble(c, text, big) {
  const w = big ? 120 : Math.min(300, 40 + text.length * 17), h = big ? 64 : 40;
  const x = CX - w / 2, y = 18;
  c.fillStyle = 'rgba(255,255,255,0.95)';
  rr(c, x, y, w, h, 14); c.fill();
  c.beginPath(); c.moveTo(CX - 8, y + h); c.lineTo(CX + 8, y + h); c.lineTo(CX, y + h + 9); c.fill();
  txt(c, text, CX, y + h / 2 + 1, big ? 42 : 18, { color: big ? '#e2452e' : '#222' });
}

function drawShotUI(c) {
  const st = STAGES[G.stageIdx];
  const active = G.phase === 'ready' || G.phase === 'countdown';

  if (!fpActive()) drawViewfinder(c);
  if (active) drawGuides(c);

  // ステージ表示
  txt(c, `STAGE ${G.stageIdx + 1}/${STAGES.length}`, 18, H - 26, 11, { align: 'left', color: 'rgba(255,255,255,0.85)', stroke: 'rgba(0,0,0,0.5)', sw: 3 });
  const sizes = st.fish.map((s) => CONFIG.fish[s].label).join('と');
  const wIcon = { clear: '晴れ', rain: '雨', wind: '風' }[st.weather];
  txt(c, `${sizes} ／ ${wIcon}`, W - 18, H - 26, 11, { align: 'right', color: 'rgba(255,255,255,0.85)', stroke: 'rgba(0,0,0,0.5)', sw: 3 });

  // 吹き出し
  if (G.phase === 'receive') drawBubble(c, 'はい、持ってー', false);
  else if (G.phase === 'ready') drawBubble(c, G.holders.some((h) => h.dropped) ? 'あーっ！' : 'はい、上げてー！', false);
  else if (G.phase === 'countdown') drawBubble(c, String(Math.max(1, 3 - Math.floor(G.phaseT))), true);

  if (G.phase === 'intro') drawIntroPanel(c);

  // ステージ名（受け取り中）
  if (G.phase === 'receive' || (G.phase === 'ready' && G.phaseT < 0.4)) {
    const a = G.phase === 'receive' ? Math.min(1, G.phaseT * 4) : 1 - G.phaseT / 0.4;
    c.globalAlpha = a;
    c.fillStyle = 'rgba(0,0,0,0.45)';
    c.fillRect(0, 380, W, 74);
    txt(c, `STAGE ${G.stageIdx + 1}`, CX, 400, 14, { color: '#ffe250' });
    txt(c, st.title, CX, 428, 26, { stroke: 'rgba(0,0,0,0.6)', sw: 5 });
    c.globalAlpha = 1;
  }

  // ヒント
  if (G.phase !== 'countdown') {
    c.fillStyle = 'rgba(0,0,0,0.5)';
    rr(c, 14, H - 72, W - 28, 28, 8); c.fill();
    txt(c, (viewMode === 'tp' && st.hintTp) || st.hint, CX, H - 58, 12, { weight: 700 });
  }
  if (st.mode === 'dual') {
    c.strokeStyle = 'rgba(255,255,255,0.18)';
    c.setLineDash([4, 6]);
    c.lineWidth = 1;
    c.beginPath(); c.moveTo(CX, 90); c.lineTo(CX, H - 80); c.stroke();
    c.setLineDash([]);
  }

  for (const h of G.holders) drawGripMeter(c, h, st.mode);

  // 握っていないときの促し
  if (G.phase === 'receive' || G.phase === 'ready') {
    for (const h of G.holders) {
      if (!h.dropped && h.grip < 0.08 && !h.pressing && Math.floor(G.time * 3) % 2 === 0) {
        const p = toScreen(h.hand.x, h.hand.y);
        txt(c, '押してにぎって！', p.x, p.y + 30 + 16 * viewZ(), 13, { color: '#ffe250', stroke: 'rgba(0,0,0,0.6)', sw: 3 });
      }
    }
  }
}

// ---- 一人称視点のときの顔ワイプ（表情で握り加減がわかる）
const WIPE = {
  smile: { bg: '#bfe3ff', label: 'いい感じ', col: '#7dffa6' },
  tense: { bg: '#ffe6a3', label: 'キツいかも', col: '#ffe250' },
  strain: { bg: '#ffb3a3', label: 'ギュッ！', col: '#ff8a7a' },
  panic: { bg: '#c9d4ff', label: 'すべる！', col: '#8fd3ff' },
  despair: { bg: '#9aa3bd', label: 'あぁ…', col: '#c9d4ff' },
};
function drawFaceWipe(c, expr) {
  const w = WIPE[expr] || WIPE.smile;
  const x = 44, y = 50, r = 32;
  const shake = expr === 'strain' || expr === 'panic' ? Math.sin(G.time * 55) * 0.8 : 0;
  c.save();
  c.fillStyle = 'rgba(0,0,0,0.28)'; ellipse(c, x + 2, y + 3, r + 3.5, r + 3.5); c.fill();
  c.fillStyle = '#fff'; ellipse(c, x, y, r + 3.5, r + 3.5); c.fill();
  c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.clip();
  c.fillStyle = w.bg; c.fillRect(x - r, y - r, r * 2, r * 2);
  c.translate(x + shake, y + 4);
  c.scale(0.84, 0.84);
  // えりとマフラー
  c.fillStyle = COAT.main; rr(c, -40, 22, 80, 40, 18); c.fill();
  c.fillStyle = '#f4ede2'; rr(c, -26, 14, 52, 22, 10); c.fill();
  c.fillStyle = '#e46f7f'; c.fillRect(-25, 28, 50, 3);
  c.scale(0.86, 0.86);
  drawHead(c, 0, -2, expr, G.time);
  c.restore();
  // 下のふちにラベル
  c.font = `900 10px ${FONT}`;
  const lw = c.measureText(w.label).width + 14;
  c.fillStyle = 'rgba(20,24,30,0.85)';
  rr(c, x - lw / 2, y + r - 9, lw, 16, 8); c.fill();
  txt(c, w.label, x, y + r - 0.5, 10, { color: w.col });
}


function drawPopups(c) {
  for (const p of G.popups) {
    const k = p.t / p.life;
    const s = p.size * (k < 0.15 ? 0.6 + k / 0.15 * 0.5 : 1.1 - (k - 0.15) * 0.15);
    c.globalAlpha = k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1;
    const q = toScreen(p.x, p.y);
    txt(c, p.text, clamp(q.x, 40, W - 40), clamp(q.y, 90, H - 90), s, { color: p.color, stroke: 'rgba(0,0,0,0.65)', sw: 4 });
  }
  c.globalAlpha = 1;
  c.fillStyle = 'rgba(200,230,255,0.85)';
  for (const s of G.splashes) { const q = toScreen(s.x, s.y); c.beginPath(); c.arc(q.x, q.y, 2.2, 0, Math.PI * 2); c.fill(); }
}

// ---- 結果の写真
function drawStickerFit(c, img, x, y, w, h) {
  const s = Math.min(w / img.width, h / img.height);
  const dw = img.width * s, dh = img.height * s;
  c.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function drawPhotoBg(c, x, y, w, h, r) {
  c.save();
  rr(c, x, y, w, h, r);
  c.clip();
  c.fillStyle = '#1e2126';
  c.fillRect(x, y, w, h);
  const g = c.createRadialGradient(x + w / 2, y + h * 0.35, 0, x + w / 2, y + h * 0.35, w * 0.8);
  g.addColorStop(0, 'rgba(70,78,88,0.9)');
  g.addColorStop(1, 'rgba(30,33,38,0)');
  c.fillStyle = g;
  c.fillRect(x, y, w, h);
  c.strokeStyle = 'rgba(255,255,255,0.06)';
  c.lineWidth = 2;
  c.beginPath(); c.ellipse(x + w / 2, y + h * 1.05, w * 0.9, h * 0.75, 0, Math.PI, Math.PI * 2); c.stroke();
  c.restore();
}

function drawPhotoCard(c) {
  const res = G.results[G.results.length - 1];
  if (!res) return;
  const k = Math.min(1, G.stateT / 0.25);
  c.fillStyle = `rgba(12,15,19,${0.96 * k})`;
  c.fillRect(0, 0, W, H);
  c.save();
  const sc = 1.08 - 0.08 * k;
  c.translate(CX, H / 2); c.scale(sc, sc); c.translate(-CX, -H / 2);
  c.globalAlpha = k;

  txt(c, `STAGE ${res.stage + 1}　${res.title}`, CX, 30, 12, { color: 'rgba(255,255,255,0.7)', weight: 700 });
  drawPhotoBg(c, 30, 48, 300, 410, 14);
  drawStickerFit(c, res.sticker, 36, 74, 288, 380);
  txt(c, res.caption, CX, 76, 28, { color: '#fff', stroke: 'rgba(0,0,0,0.75)', sw: 6 });
  drawStamp(c, 272, 404, 1, res.stamp, clamp((G.stateT - CONFIG.timing.stamp) / 0.12, 0, 1));

  // 内訳
  const items = [['きれいさ', String(res.beauty)], ['構え', Math.round(res.pose * 100) + '%'], ['安定', Math.round(res.stab * 100) + '%']];
  items.forEach(([lab, val], i) => {
    const x = 30 + i * 102;
    c.fillStyle = 'rgba(255,255,255,0.08)';
    rr(c, x, 470, 96, 40, 8); c.fill();
    txt(c, lab, x + 48, 481, 10, { color: 'rgba(255,255,255,0.65)', weight: 700 });
    txt(c, val, x + 48, 498, 17);
  });
  let line = `サイズボーナス ＋${res.bonus}`;
  if (res.blur) line += '　ブレ減点 ×0.7';
  txt(c, line, CX, 524, 11, { color: 'rgba(255,255,255,0.7)', weight: 700 });
  txt(c, `${res.score}点`, CX, 560, 36, { color: '#ffe250' });
  c.restore();

  if (G.stateT > CONFIG.timing.cardMin && Math.floor(G.time * 2.5) % 2 === 0) {
    txt(c, G.stageIdx < STAGES.length - 1 ? 'タップで次へ ▶' : 'タップで結果発表 ▶', CX, 608, 14, { color: '#fff' });
  }
}

// ---- 最終結果
function summary() {
  const rs = G.results;
  const beauty = rs.reduce((sum, r) => sum + r.score, 0);
  let clean = 0, squeezed = 0, dropped = 0, total = 0;
  for (const r of rs) for (const p of r.per) {
    total++;
    if (p.dropped) dropped++;
    else if (p.damage >= 10) squeezed++;
    else clean++;
  }
  const max = STAGES.length * 100;
  const bRank = beauty >= max * 0.85 ? 'タチウオ名人' : beauty >= max * 0.62 ? '腕利きの釣り人' : beauty >= max * 0.35 ? '見習い釣り人' : 'ヌルヌルに完敗';
  return { beauty, clean, squeezed, dropped, total, bRank };
}

function toFinal() {
  G.state = 'final';
  G.stateT = 0;
  G.share = { sum: summary(), blob: null, canvas: null };
  try {
    const cv = makeShareCanvas();
    G.share.canvas = cv;
    cv.toBlob((b) => { if (G.share) G.share.blob = b; }, 'image/png');
  } catch (e) { /* noop */ }
}

function drawFinal(c) {
  const sm = G.share ? G.share.sum : summary();
  c.fillStyle = '#151a20';
  c.fillRect(0, 0, W, H);
  txt(c, '釣果アルバム', CX, 36, 22, { color: '#fff' });

  const n = G.results.length;
  const slotW = 82, gap = 4, x0 = CX - (n * slotW + (n - 1) * gap) / 2;
  G.results.forEach((r, i) => {
    const x = x0 + i * (slotW + gap);
    drawPhotoBg(c, x, 60, slotW, 200, 8);
    drawStickerFit(c, r.sticker, x + 2, 64, slotW - 4, 192);
    drawStamp(c, x + slotW - 18, 238, 0.42, r.stamp);
    txt(c, r.caption, x + slotW / 2, 274, 10, { color: '#ddd', weight: 700 });
    txt(c, `${r.score}点`, x + slotW / 2, 292, 14, { color: '#ffe250' });
  });

  c.fillStyle = 'rgba(255,255,255,0.06)';
  rr(c, 20, 312, W - 40, 90, 12); c.fill();
  txt(c, '合計スコア', 36, 334, 12, { align: 'left', color: 'rgba(255,255,255,0.7)', weight: 700 });
  txt(c, `${sm.beauty}点`, 36, 370, 36, { align: 'left', color: '#ffe250' });
  txt(c, sm.bRank, W - 36, 370, 17, { align: 'right', color: '#fff' });

  const stats = [['無傷', sm.clean, '#7dffa6'], ['ギュッ', sm.squeezed, '#ff8a7a'], ['落とした', sm.dropped, '#8fd3ff']];
  stats.forEach(([lab, v, col], i) => {
    const x = 20 + i * ((W - 40) / 3 + 0);
    const w = (W - 40) / 3 - 6;
    c.fillStyle = 'rgba(255,255,255,0.06)';
    rr(c, x + (i ? 3 : 0), 412, w, 62, 10); c.fill();
    txt(c, lab, x + (i ? 3 : 0) + w / 2, 428, 11, { color: 'rgba(255,255,255,0.7)', weight: 700 });
    txt(c, `${v}匹`, x + (i ? 3 : 0) + w / 2, 454, 22, { color: col });
  });

  G.buttons = [
    { id: 'share', x: 30, y: 492, w: W - 60, h: 46, label: '結果をシェア', bg: '#111', fg: '#fff', border: '#fff' },
    { id: 'save', x: 30, y: 546, w: (W - 68) / 2, h: 40, label: '画像を保存', bg: '#2a313a', fg: '#fff' },
    { id: 'retry', x: 38 + (W - 68) / 2, y: 546, w: (W - 68) / 2, h: 40, label: 'もう一回', bg: '#e06a2c', fg: '#fff' },
  ];
  for (const b of G.buttons) {
    c.fillStyle = b.bg;
    rr(c, b.x, b.y, b.w, b.h, 12); c.fill();
    if (b.border) { c.strokeStyle = b.border; c.lineWidth = 1.5; c.stroke(); }
    txt(c, b.label, b.x + b.w / 2, b.y + b.h / 2 + 1, b.id === 'share' ? 17 : 15, { color: b.fg });
  }
  txt(c, '#タチウオギュッ', CX, 612, 12, { color: 'rgba(255,255,255,0.5)', weight: 700 });
}

// ---- タイトル
function makeDemo() {
  const a = makeHolder(4, CX - 54, 1, 1, -0.05);
  const b = makeHolder(4, CX + 54, 1, 1, 0.05);
  a.hand.y = a.hand.target = 236;
  b.hand.y = b.hand.target = 244;
  b.damage = 55;
  for (const h of [a, b]) {
    resetNodes(h);
    for (let i = 0; i < 240; i++) updateHolder(h, CONFIG.dt, { slip: false, damage: false, thrash: null, windAx: 0, mu: 1 });
  }
  return [a, b];
}

function drawTitle(c) {
  const sceneHolders = G.demo;
  c.save();
  c.translate(0, 62);
  drawCharacter(c, { holders: sceneHolders, mode: 'dual', t: G.time, expr: 'smile' });
  c.restore();
  drawWeatherFx(c);

  const g = c.createLinearGradient(0, 0, 0, 200);
  g.addColorStop(0, 'rgba(10,20,30,0.75)'); g.addColorStop(1, 'rgba(10,20,30,0)');
  c.fillStyle = g; c.fillRect(0, 0, W, 200);
  txt(c, 'タチウオ記念撮影', CX, 30, 15, { color: '#fff', stroke: 'rgba(0,0,0,0.5)', sw: 4 });
  const wob = Math.sin(G.time * 3) * 0.04;
  c.save();
  c.translate(CX, 76); c.scale(1 + wob, 1 - wob);
  txt(c, 'ギュッ', 0, 0, 56, { color: '#fff', stroke: '#e06a2c', sw: 11 });
  c.restore();

  c.fillStyle = 'rgba(10,15,20,0.78)';
  rr(c, 24, 440, W - 48, 128, 14); c.fill();
  const lines = [
    ['押す', 'にぎる（ギュー）'],
    ['離す', 'ゆるめる'],
    ['押したまま上下', '高さを変える'],
  ];
  lines.forEach(([a, b], i) => {
    txt(c, a, 120, 462 + i * 24, 14, { align: 'right', color: '#ffe250' });
    txt(c, b, 132, 462 + i * 24, 14, { align: 'left', color: '#fff', weight: 700 });
  });
  txt(c, '弱いと滑る。強いとギュッ。', CX, 542, 14, { color: '#ff9d8e' });
  const bw = 190, bx = CX - bw / 2, byy = 392;
  G.buttons = [{ id: 'view', x: bx, y: byy, w: bw, h: 34 }];
  c.fillStyle = 'rgba(10,15,20,0.78)';
  rr(c, bx, byy, bw, 34, 17); c.fill();
  c.strokeStyle = 'rgba(255,255,255,0.5)'; c.lineWidth = 1; c.stroke();
  txt(c, `視点：${viewMode === 'fp' ? '手もと' : '全身'}（タップで切替）`, CX, byy + 18, 13, { color: '#fff', weight: 700 });
  if (Math.floor(G.time * 2) % 2 === 0) txt(c, 'タップでスタート', CX, 600, 20, { color: '#fff', stroke: 'rgba(0,0,0,0.6)', sw: 5 });
}

// ---- debug
function drawDebug(c) {
  const hs = G.state === 'title' ? G.demo : G.holders;
  if (!hs) return;
  c.font = `10px monospace`;
  hs.forEach((h, i) => {
    const x = 6 + i * 178, y = 100;
    c.fillStyle = 'rgba(0,0,0,0.6)';
    c.fillRect(x, y, 172, 96);
    const bar = (yy, v, col, label) => {
      c.fillStyle = '#333'; c.fillRect(x + 50, yy, 110, 8);
      c.fillStyle = col; c.fillRect(x + 50, yy, 110 * clamp(v, 0, 1), 8);
      c.fillStyle = '#fff'; c.textAlign = 'left'; c.textBaseline = 'top';
      c.fillText(`${label} ${v.toFixed(2)}`, x + 4, yy - 1);
    };
    bar(y + 6, h.grip, '#5ee07a', 'grip');
    // need / crushLine の目印
    c.fillStyle = '#4aa3ff'; c.fillRect(x + 50 + 110 * clamp(h.need, 0, 1) - 1, y + 3, 2, 14);
    c.fillStyle = '#ff4b3e'; c.fillRect(x + 50 + 110 * h.spec.crushLine - 1, y + 3, 2, 14);
    bar(y + 20, h.need, '#4aa3ff', 'need');
    bar(y + 34, h.spec.crushLine, '#ff4b3e', 'crush');
    bar(y + 48, h.damage / 100, '#ff8a7a', 'dmg');
    c.fillStyle = '#fff';
    c.fillText(`s ${h.s.toFixed(2)} mu ${(h.mu || 0).toFixed(2)} body ${(h.bodyT || 0).toFixed(2)}`, x + 4, y + 62);
    c.fillText(`acc ${h.accUp.toFixed(1)} sway ${h.swayLoad.toFixed(1)} thr ${h.thrashLoad.toFixed(1)}`, x + 4, y + 76);
  });
}

// ===================================================================
// メインの描画
// ===================================================================
function render() {
  const s = view.dpr * view.scale;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#151c23';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(s, 0, 0, s, view.ox * view.dpr, view.oy * view.dpr);
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();

  if (G.state === 'final') {
    drawFinal(ctx);
  } else {
    if (fpActive()) {
      // 一人称は寄りの背景（カメラマンの立つ岸壁が近い）
      ctx.save();
      ctx.translate(CX, 470); ctx.scale(1.8, 1.8); ctx.translate(-CX, -500);
      drawStaticBg(ctx, G.weather);
      drawClouds(ctx);
      ctx.restore();
    } else {
      ctx.drawImage(getBg(G.weather, s), 0, 0, W, H);
      drawClouds(ctx);
    }
    if (G.state === 'title') {
      drawTitle(ctx);
    } else {
      const st = STAGES[G.stageIdx];
      if (fpActive()) drawFPScene(ctx, st);
      else drawCharacter(ctx, sceneFor(G.holders, st.mode, G.time));
      drawWeatherFx(ctx);
      drawPopups(ctx);
      if (G.state === 'shot') drawShotUI(ctx);
      if (fpActive() && G.state === 'shot' && G.phase !== 'intro') drawFaceWipe(ctx, personExpr(G.holders));
      if (G.state === 'shutter') drawBubble(ctx, 'カシャ！', false);
      if (G.state === 'photo') drawPhotoCard(ctx);
    }
  }

  if (G.flash > 0) {
    ctx.fillStyle = `rgba(255,255,255,${G.flash})`;
    ctx.fillRect(0, 0, W, H);
  }
  if (DEBUG) drawDebug(ctx);
  ctx.restore();
}

// ===================================================================
// シェア
// ===================================================================
function shareText() {
  const sm = G.share ? G.share.sum : summary();
  return `タチウオ記念撮影ゲーム「ギュッ」\nスコア ${sm.beauty}点【${sm.bRank}】\n無傷のタチウオ ${sm.clean}/${sm.total}匹\n#タチウオギュッ`;
}

function shareURL() {
  return location.origin + location.pathname;
}

function makeShareCanvas() {
  const SW = 1080, SH = 1350;
  const cv = makeCanvas(SW, SH);
  const c = cv.getContext('2d');
  const sm = summary();
  c.fillStyle = '#151a20';
  c.fillRect(0, 0, SW, SH);
  txt(c, 'タチウオ記念撮影ゲーム', SW / 2, 56, 34, { color: 'rgba(255,255,255,0.8)' });
  txt(c, 'ギュッ', SW / 2, 128, 92, { color: '#fff', stroke: '#e06a2c', sw: 16 });

  // いちばんいい写真を大きく（顔とタチウオのアップ）
  const rs = G.results;
  let best = rs[rs.length - 1];
  for (const r of rs) if (best && r.score > best.score) best = r;
  if (best) {
    const bx = 80, by = 190, bw = SW - 160, bh = 520;
    drawPhotoBg(c, bx, by, bw, bh, 28);
    const img = best.sticker;
    const sx = img.width * 0.04, sw = img.width * 0.92, sh = sw * bh / bw;
    c.save();
    rr(c, bx, by, bw, bh, 28); c.clip();
    c.drawImage(img, sx, img.height * 0.015, sw, sh, bx, by, bw, bh);
    c.restore();
    txt(c, best.caption, bx + 40, by + 54, 46, { align: 'left', color: '#fff', stroke: 'rgba(0,0,0,0.75)', sw: 10 });
    txt(c, `STAGE ${best.stage + 1}　${best.score}点`, bx + 40, by + bh - 40, 32, { align: 'left', color: '#ffe250', stroke: 'rgba(0,0,0,0.7)', sw: 8 });
    drawStamp(c, bx + bw - 110, by + bh - 110, 2.4, best.stamp);
  }

  // 全部の写真
  const n = rs.length;
  const slotW = 190, gap = 30, x0 = SW / 2 - (n * slotW + (n - 1) * gap) / 2;
  rs.forEach((r, i) => {
    const x = x0 + i * (slotW + gap);
    drawPhotoBg(c, x, 740, slotW, 300, 16);
    drawStickerFit(c, r.sticker, x + 6, 746, slotW - 12, 288);
    drawStamp(c, x + slotW - 34, 1000, 0.9, r.stamp);
    txt(c, r.caption, x + slotW / 2, 1066, 22, { color: '#fff' });
    txt(c, `${r.score}点`, x + slotW / 2, 1102, 30, { color: '#ffe250' });
  });

  // 合計
  c.fillStyle = 'rgba(255,255,255,0.07)';
  rr(c, 80, 1140, SW - 160, 140, 24); c.fill();
  txt(c, '合計スコア', 120, 1176, 26, { align: 'left', color: 'rgba(255,255,255,0.7)' });
  txt(c, `${sm.beauty}点`, 120, 1236, 64, { align: 'left', color: '#ffe250' });
  txt(c, sm.bRank, SW - 120, 1184, 40, { align: 'right', color: '#fff' });
  txt(c, `無傷 ${sm.clean}　ギュッ ${sm.squeezed}　落とした ${sm.dropped}`, SW - 120, 1242, 26, { align: 'right', color: 'rgba(255,255,255,0.75)' });
  txt(c, '#タチウオギュッ', SW / 2, 1316, 30, { color: 'rgba(255,255,255,0.5)' });
  return cv;
}

function doShare() {
  const text = shareText();
  const url = shareURL();
  try {
    if (G.share && G.share.blob && navigator.canShare && navigator.share) {
      const file = new File([G.share.blob], 'tachiuo-gyutto.png', { type: 'image/png' });
      const data = { files: [file], text: `${text}\n${url}` };
      if (navigator.canShare(data)) {
        navigator.share(data).catch(() => {});
        return;
      }
    }
  } catch (e) { /* フォールバックへ */ }
  const intent = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
  const win = window.open(intent, '_blank');
  if (!win) location.href = intent;
}

function saveImage() {
  if (!G.share || !G.share.canvas) return;
  try {
    const a = document.createElement('a');
    a.href = G.share.canvas.toDataURL('image/png');
    a.download = 'tachiuo-gyutto.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch (e) { /* noop */ }
}

// ===================================================================
// OGP画像（tools/ogp.html から呼ぶ）
// ===================================================================
function renderOGP(cv) {
  cv.width = 1200; cv.height = 630;
  const c = cv.getContext('2d');
  const g = c.createLinearGradient(0, 0, 1200, 630);
  g.addColorStop(0, '#1b2a36'); g.addColorStop(1, '#0f151b');
  c.fillStyle = g; c.fillRect(0, 0, 1200, 630);
  const rg = c.createRadialGradient(330, 300, 0, 330, 300, 420);
  rg.addColorStop(0, 'rgba(90,110,130,0.55)'); rg.addColorStop(1, 'rgba(90,110,130,0)');
  c.fillStyle = rg; c.fillRect(0, 0, 1200, 630);

  const demo = makeDemo();
  demo[1].damage = 70;
  demo[1].grip = 0.95;
  demo[1].crushing = true;
  const S = 2;
  const layer = renderCharacterLayer({ holders: demo, mode: 'dual', t: 0.3, expr: 'strain' }, S, false);
  const st = makeSticker(layer, S);
  drawStickerFit(c, st, 70, 10, 520, 610);

  txt(c, 'タチウオ記念撮影ゲーム', 870, 150, 42, { color: '#ffffff' });
  txt(c, 'ギュッ', 870, 290, 170, { color: '#fff', stroke: '#e06a2c', sw: 26 });
  txt(c, '弱いと滑る。強いとギュッ。', 870, 430, 40, { color: '#ff9d8e' });
  txt(c, 'シャッターまでの3秒を耐えろ！', 870, 490, 32, { color: 'rgba(255,255,255,0.8)', weight: 700 });
  txt(c, '#タチウオギュッ', 870, 566, 30, { color: 'rgba(255,255,255,0.5)' });
}

window.TachiuoGyutto = { renderOGP, CONFIG, STAGES, _internal: { G, update, startGame, nextStage, renderCharacterLayer, makeDemo, drawHead } };

// ===================================================================
// 起動
// ===================================================================
function resize() {
  const cw = canvas.clientWidth || window.innerWidth;
  const ch = canvas.clientHeight || window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = Math.round(cw * dpr);
  canvas.height = Math.round(ch * dpr);
  const scale = Math.min(cw / W, ch / H);
  view = { dpr, cw, ch, scale, ox: (cw - W * scale) / 2, oy: (ch - H * scale) / 2 };
  for (const k of Object.keys(bgCache)) delete bgCache[k];
}

function boot() {
  if (!canvas || window.TACHIUO_NO_START) return;
  resize();
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 200));
  canvas.addEventListener('pointerdown', onDown, { passive: false });
  canvas.addEventListener('pointermove', onMove, { passive: false });
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault());

  setWeather('clear');
  G.demo = makeDemo();
  if (params.get('autostart') === '1') startGame();
  const ff = parseFloat(params.get('ff') || '0');
  for (let t = 0; t < ff; t += CONFIG.dt) update(CONFIG.dt);

  let last = performance.now(), acc = 0;
  const frame = (now) => {
    let d = (now - last) / 1000;
    last = now;
    if (d > 0.25) d = 0.25;
    acc += d;
    while (acc >= CONFIG.dt) { update(CONFIG.dt); acc -= CONFIG.dt; }
    render();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot();
})();
