const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === "class") e.className = v; else if (k.startsWith("on")) e[k] = v; else if (k === "disabled") e.disabled = !!v; else e.setAttribute(k, v); } for (const c of kids.flat()) if (c != null) e.append(c.nodeType ? c : document.createTextNode(String(c))); return e; };
const api = async (path, opts) => { const r = await fetch(path, opts); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j; };
const post = (path, body) => api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function mulberry(seed) { let a = seed | 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** WebAudio 효과음 + 간단한 앰비언트 BGM. 외부 파일 없이 전부 합성. */
const Snd = (() => {
  let ctx = null, master = null, muted = false, timer = null, step = 0;
  try { muted = localStorage.getItem("sw.mute") === "1"; } catch {}
  const init = () => { if (ctx) return; ctx = new (window.AudioContext || window.webkitAudioContext)(); master = ctx.createGain(); master.gain.value = muted ? 0 : 0.6; master.connect(ctx.destination); };
  const tone = (f, d = 0.12, type = "square", v = 0.12, slide = 0) => {
    if (!ctx || muted) return; const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t); if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, f + slide), t + d);
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.001, t + d); o.connect(g).connect(master); o.start(t); o.stop(t + d);
  };
  const noise = (d = 0.25, v = 0.2, cutoff = 1200) => {
    if (!ctx || muted) return; const n = Math.floor(ctx.sampleRate * d), buf = ctx.createBuffer(1, n, ctx.sampleRate), data = buf.getChannelData(0);
    for (let i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(); f.type = "lowpass"; f.frequency.value = cutoff; g.gain.value = v;
    s.buffer = buf; s.connect(f).connect(g).connect(master); s.start();
  };
  const sfx = {
    click: () => tone(660, 0.05, "square", 0.06), build: () => { noise(0.18, 0.25, 500); tone(110, 0.2, "sawtooth", 0.1, -50); },
    coin: () => { tone(880, 0.07, "triangle", 0.1); setTimeout(() => tone(1320, 0.1, "triangle", 0.1), 70); },
    laser: () => tone(1400, 0.12, "sawtooth", 0.05, -1000), boom: () => { noise(0.45, 0.4, 700); tone(80, 0.3, "sine", 0.2, -40); },
    hurt: () => { noise(0.25, 0.3, 900); tone(200, 0.2, "sawtooth", 0.1, -120); }, alarm: () => { tone(520, 0.18, "square", 0.08); setTimeout(() => tone(390, 0.22, "square", 0.08), 190); },
    win: () => [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone(f, 0.25, "triangle", 0.12), i * 120)),
    lose: () => [392, 330, 262, 196].forEach((f, i) => setTimeout(() => tone(f, 0.35, "sawtooth", 0.1), i * 180)),
    tick: () => tone(300 + Math.random() * 400, 0.03, "square", 0.04), pop: () => tone(500, 0.08, "sine", 0.1, 400),
    shoot: () => tone(900, 0.06, "square", 0.04, -500), hit: () => tone(180, 0.05, "square", 0.05), dash: () => noise(0.15, 0.15, 3000), splash: () => noise(0.3, 0.12, 2200),
  };
  const themes = { ice: { root: 55, scale: [0, 3, 7, 10, 12], bpm: 84, wave: "sine" }, ember: { root: 49, scale: [0, 1, 5, 7, 8], bpm: 120, wave: "sawtooth" }, tide: { root: 46, scale: [0, 2, 3, 7, 9], bpm: 64, wave: "triangle" } };
  const music = (name) => {
    clearInterval(timer); const th = themes[name]; if (!th) return;
    timer = setInterval(() => {
      if (!ctx || muted) return; const n = th.scale[(step * 3 + (step >> 2)) % th.scale.length]; const f = th.root * Math.pow(2, n / 12);
      if (step % 4 === 0) tone(f, 60 / th.bpm * 3.6, th.wave, 0.05);
      if (step % 2 === 1 || Math.random() < 0.3) tone(f * 4, 0.3, "sine", 0.018);
      step++;
    }, 60000 / th.bpm / 2);
  };
  const toggle = () => { init(); muted = !muted; try { localStorage.setItem("sw.mute", muted ? "1" : "0"); } catch {} if (master) master.gain.value = muted ? 0 : 0.6; return muted; };
  const button = () => { const b = el("button", { class: "sndbtn", title: "소리 켜기/끄기" }, muted ? "🔇" : "🔊"); b.onclick = () => { b.textContent = toggle() ? "🔇" : "🔊"; }; return b; };
  addEventListener("storage", (e) => { if (e.key === "sw.mute") { muted = e.newValue === "1"; if (master) master.gain.value = muted ? 0 : 0.6; } });
  addEventListener("pointerdown", init, { once: true }); addEventListener("keydown", init, { once: true });
  return { sfx: new Proxy(sfx, { get: (t, k) => (...a) => { try { t[k](...a); } catch {} } }), music, button, tone, noise };
})();

/** 입장 시드가 있으면 색(색상 회전), 입자, 배경음을 시드로 통째로 바꾼다 (theme.js). */
const Skin = (() => {
  if (!window.Theme || !window.__seed) return null;
  const TH = Theme.make(window.__seed), r = Theme.mulberry(window.__seed ^ 77), spin = Math.floor(r() * 360), sat = 0.85 + r() * 0.5;
  Theme.apply(TH); const root = document.documentElement.style;
  root.setProperty("--accent", TH.palette.accent);
  const st = document.createElement("style"); st.textContent = `canvas { filter: hue-rotate(${spin}deg) saturate(${sat.toFixed(2)}); } body { background: linear-gradient(${TH.palette.bg0}, ${TH.palette.bg1}) fixed !important; }`; document.head.appendChild(st);
  const ov = document.createElement("canvas"); ov.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;filter:none;background:transparent;border:0;border-radius:0;margin:0"; ov.width = innerWidth; ov.height = innerHeight;
  const start = () => { document.body.appendChild(ov); const g = ov.getContext("2d"), P = Theme.particles(TH, ov.width, ov.height); let last = performance.now(); (function f(t) { g.clearRect(0, 0, ov.width, ov.height); P.draw(g, t - last, t); last = t; requestAnimationFrame(f); })(last); };
  if (document.body) start(); else addEventListener("DOMContentLoaded", start);
  const player = Theme.bgm(TH), baseMusic = Snd.music;
  Snd.music = () => { player.start(); };
  addEventListener("sw-mute-change", () => {});
  return { TH, player };
})();

const baseCss = `
  :root { --bg:#0e1420; --panel:#17202f; --fg:#e6ecf5; --muted:#8a97ab; --line:#2a3750; --accent:#5aa2ff; --ok:#4ade80; --bad:#f87171; --warn:#fbbf24; }
  * { box-sizing: border-box; } body { font: 15px/1.5 system-ui, sans-serif; margin: 0; background: var(--bg); color: var(--fg); }
  a { color: var(--accent); } .muted { color: var(--muted); font-size: 13px; } .err { color: var(--bad); } .good { color: var(--ok); } .warn { color: var(--warn); }
  button { font: inherit; color: var(--fg); background: #0b111c; border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; cursor: pointer; text-align: left; transition: transform .1s, border-color .15s, box-shadow .15s; }
  button:hover:not(:disabled) { border-color: var(--accent); transform: translateY(-1px); box-shadow: 0 4px 14px #0008; } button:active:not(:disabled) { transform: scale(.97); } button:disabled { opacity: .4; cursor: default; }
  button.primary { background: var(--accent); color: #04101f; border-color: var(--accent); font-weight: 700; text-align: center; }
  .sndbtn { position: fixed; top: 8px; right: 8px; z-index: 50; padding: 4px 8px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .fade-in { animation: fadein .5s both; } @keyframes fadein { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
`;
document.head.append(el("style", {}, baseCss));
document.body.append(Snd.button());
