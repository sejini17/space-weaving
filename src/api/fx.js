// 공용 연출 도구: 효과음(WebAudio), 떠오르는 글자, 파티클, 흔들림, 타자기, 숫자 카운트, 번쩍임.
// 모든 화면이 <script src="/fx.js">로 불러 쓴다. 외부 에셋 없음.
(function () {
  const css = `
  @keyframes fx-float { 0% { opacity: 0; transform: translate(-50%, 0) scale(.6); } 15% { opacity: 1; transform: translate(-50%, -8px) scale(1.15); } 100% { opacity: 0; transform: translate(-50%, -64px) scale(1); } }
  @keyframes fx-shake { 0%,100% { transform: translate(0,0); } 20% { transform: translate(-7px,3px) rotate(-.4deg); } 40% { transform: translate(6px,-4px) rotate(.4deg); } 60% { transform: translate(-5px,-2px); } 80% { transform: translate(4px,3px); } }
  @keyframes fx-pop { 0% { transform: scale(.4); opacity: 0; } 60% { transform: scale(1.12); opacity: 1; } 100% { transform: scale(1); } }
  @keyframes fx-pulse { 0%,100% { box-shadow: 0 0 0 0 rgba(122,162,255,.55); } 50% { box-shadow: 0 0 0 9px rgba(122,162,255,0); } }
  @keyframes fx-fade { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
  @keyframes fx-bob { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
  @keyframes fx-flash { 0% { opacity: .75; } 100% { opacity: 0; } }
  @keyframes fx-twinkle { 0%,100% { opacity: .25; } 50% { opacity: 1; } }
  @keyframes fx-slide-in { from { opacity: 0; transform: translateX(-24px); } to { opacity: 1; transform: none; } }
  .fx-float { position: fixed; z-index: 9999; pointer-events: none; font-weight: 800; font-size: 20px; text-shadow: 0 2px 6px rgba(0,0,0,.7); white-space: nowrap; animation: fx-float 1.25s ease-out forwards; }
  .fx-good { color: #4ade80; } .fx-bad { color: #f87171; } .fx-warn { color: #fbbf24; } .fx-info { color: #7aa2ff; }
  .fx-shake { animation: fx-shake .45s ease-in-out; }
  .fx-pop { animation: fx-pop .35s ease-out both; }
  .fx-pulse { animation: fx-pulse 1.3s infinite; }
  .fx-fade { animation: fx-fade .35s ease-out both; }
  .fx-bob { animation: fx-bob 2.4s ease-in-out infinite; }
  .fx-slide { animation: fx-slide-in .4s ease-out both; }
  .fx-flash { position: fixed; inset: 0; z-index: 9998; pointer-events: none; animation: fx-flash .6s ease-out forwards; }
  .fx-particle { position: fixed; z-index: 9999; pointer-events: none; will-change: transform, opacity; }
  .fx-ripple { position: absolute; border-radius: 50%; background: rgba(255,255,255,.35); transform: scale(0); animation: fx-ripple .5s ease-out forwards; pointer-events: none; }
  @keyframes fx-ripple { to { transform: scale(3.2); opacity: 0; } }
  .fx-press { transition: transform .08s; } .fx-press:active:not(:disabled) { transform: scale(.94); }
  .fx-caret::after { content: "▍"; margin-left: 1px; animation: fx-twinkle .7s infinite; }
  #fx-mute { position: fixed; right: 10px; bottom: 10px; z-index: 10000; width: 38px; height: 38px; border-radius: 50%; border: 1px solid rgba(255,255,255,.25); background: rgba(10,14,24,.8); color: #fff; font-size: 18px; cursor: pointer; padding: 0; }
  `;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  };
  let muted = store.get("sw.mute") === "1";
  let ctx = null;
  const ac = () => {
    if (muted) return null;
    try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === "suspended") ctx.resume(); } catch { return null; }
    return ctx;
  };
  function tone(freq, dur, { type = "sine", vol = 0.12, at = 0, slide = 0 } = {}) {
    const c = ac(); if (!c) return;
    const t0 = c.currentTime + at, o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t0);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol, t0 + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(c.destination); o.start(t0); o.stop(t0 + dur + 0.02);
  }
  function noise(dur, { vol = 0.15, at = 0, lp = 1800 } = {}) {
    const c = ac(); if (!c) return;
    const n = Math.floor(c.sampleRate * dur), buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = buf; f.type = "lowpass"; f.frequency.value = lp; g.gain.value = vol;
    s.connect(f).connect(g).connect(c.destination); s.start(c.currentTime + at);
  }
  const SFX = {
    click: () => tone(520, 0.06, { type: "square", vol: 0.05 }),
    blip: () => tone(700 + Math.random() * 200, 0.03, { type: "square", vol: 0.025 }),
    ok: () => { tone(523, 0.12, { type: "triangle" }); tone(784, 0.18, { type: "triangle", at: 0.09 }); },
    chime: () => { [659, 880, 1175].forEach((f, i) => tone(f, 0.28, { type: "sine", at: i * 0.1, vol: 0.1 })); },
    bad: () => { tone(180, 0.22, { type: "sawtooth", vol: 0.09, slide: -80 }); tone(140, 0.28, { type: "sawtooth", vol: 0.08, at: 0.12, slide: -60 }); },
    coin: () => { tone(988, 0.07, { type: "square", vol: 0.06 }); tone(1319, 0.2, { type: "square", vol: 0.06, at: 0.07 }); },
    build: () => { noise(0.12, { vol: 0.2, lp: 900 }); tone(220, 0.1, { type: "square", vol: 0.08, at: 0.05 }); tone(330, 0.16, { type: "triangle", vol: 0.1, at: 0.14 }); },
    whoosh: () => noise(0.5, { vol: 0.12, lp: 2600 }),
    step: () => tone(120 + Math.random() * 30, 0.05, { type: "triangle", vol: 0.05 }),
    heart: () => { tone(440, 0.1, { type: "sine" }); tone(660, 0.22, { type: "sine", at: 0.08 }); },
    alarm: () => { for (let i = 0; i < 3; i++) tone(i % 2 ? 640 : 880, 0.16, { type: "square", vol: 0.08, at: i * 0.18 }); },
    laser: () => tone(1500, 0.18, { type: "sawtooth", vol: 0.06, slide: -1200 }),
    boom: () => { noise(0.55, { vol: 0.32, lp: 700 }); tone(70, 0.4, { type: "sine", vol: 0.2, slide: -40 }); },
    fanfare: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.25, { type: "triangle", at: i * 0.13, vol: 0.12 })); tone(1047, 0.6, { type: "triangle", at: 0.55, vol: 0.12 }); },
    sad: () => { [392, 349, 311, 262].forEach((f, i) => tone(f, 0.4, { type: "triangle", at: i * 0.22, vol: 0.1 })); },
    drum: () => { tone(90, 0.16, { type: "sine", vol: 0.25, slide: -40 }); },
  };

  const rectOf = (a) => {
    if (!a) return { x: innerWidth / 2, y: innerHeight / 2 };
    if (typeof a.x === "number") return a;
    const r = a.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  function float(anchor, text, cls = "good") {
    const p = rectOf(anchor), e = document.createElement("div");
    e.className = `fx-float fx-${cls}`; e.textContent = text;
    e.style.left = p.x + (Math.random() * 24 - 12) + "px"; e.style.top = p.y + "px";
    document.body.appendChild(e); setTimeout(() => e.remove(), 1300);
  }
  function burst(anchor, { emoji = "✨", n = 12, spread = 90, life = 800, color } = {}) {
    const p = rectOf(anchor);
    for (let i = 0; i < n; i++) {
      const e = document.createElement("div");
      e.className = "fx-particle";
      if (color) { e.style.cssText += `width:7px;height:7px;border-radius:50%;background:${color};`; } else e.textContent = emoji;
      e.style.left = p.x + "px"; e.style.top = p.y + "px"; e.style.fontSize = 12 + Math.random() * 12 + "px";
      document.body.appendChild(e);
      const a = Math.random() * Math.PI * 2, d = spread * (0.4 + Math.random() * 0.6);
      e.animate([{ transform: "translate(-50%,-50%) scale(1)", opacity: 1 }, { transform: `translate(calc(-50% + ${Math.cos(a) * d}px), calc(-50% + ${Math.sin(a) * d - 20}px)) scale(.3) rotate(${Math.random() * 180}deg)`, opacity: 0 }], { duration: life * (0.7 + Math.random() * 0.6), easing: "cubic-bezier(.2,.7,.3,1)" }).onfinish = () => e.remove();
    }
  }
  function shake(el) { if (!el) return; el.classList.remove("fx-shake"); void el.offsetWidth; el.classList.add("fx-shake"); setTimeout(() => el.classList.remove("fx-shake"), 500); }
  function pop(el) { if (!el) return; el.classList.remove("fx-pop"); void el.offsetWidth; el.classList.add("fx-pop"); }
  function flash(color = "#fff") { const e = document.createElement("div"); e.className = "fx-flash"; e.style.background = color; document.body.appendChild(e); setTimeout(() => e.remove(), 650); }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // 타자기: 글자를 하나씩 찍고 사이사이 소리를 낸다. 눌러서 건너뛸 수 있다. html이 아니라 일반 텍스트 전용.
  function type(el, text, { speed = 22, sound = true } = {}) {
    return new Promise((resolve) => {
      el.textContent = ""; el.classList.add("fx-caret");
      let i = 0, done = false;
      const finish = () => { if (done) return; done = true; clearInterval(t); el.textContent = text; el.classList.remove("fx-caret"); el.removeEventListener("click", finish); resolve(); };
      const t = setInterval(() => {
        i++; el.textContent = text.slice(0, i);
        if (sound && i % 3 === 0 && text[i - 1] !== " ") SFX.blip();
        if (i >= text.length) finish();
      }, speed);
      el.addEventListener("click", finish);
    });
  }
  // 숫자가 from에서 to로 올라가거나 내려간다.
  function count(el, from, to, ms = 500, fmt = (v) => String(v)) {
    if (from === to) { el.textContent = fmt(to); return Promise.resolve(); }
    return new Promise((resolve) => {
      const t0 = performance.now();
      const step = (t) => { const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(Math.round(from + (to - from) * e)); if (k < 1) requestAnimationFrame(step); else resolve(); };
      requestAnimationFrame(step);
    });
  }
  // 모든 버튼에 눌림 효과, 물결, 클릭음. 원하지 않는 버튼은 data-nofx를 붙인다.
  function autoButtons() {
    document.addEventListener("pointerdown", (e) => {
      const b = e.target.closest && e.target.closest("button, .fx-btn");
      if (!b || b.disabled || b.hasAttribute("data-nofx") || b.id === "fx-mute") return;
      b.classList.add("fx-press");
      SFX.click();
      const r = b.getBoundingClientRect(), s = Math.max(r.width, r.height), d = document.createElement("span");
      d.className = "fx-ripple"; d.style.width = d.style.height = s / 2 + "px";
      d.style.left = e.clientX - r.left - s / 4 + "px"; d.style.top = e.clientY - r.top - s / 4 + "px";
      const pos = getComputedStyle(b).position; if (pos === "static") b.style.position = "relative";
      b.style.overflow = "hidden"; b.appendChild(d); setTimeout(() => d.remove(), 520);
    }, true);
    const m = document.createElement("button");
    m.id = "fx-mute"; m.setAttribute("data-nofx", ""); m.title = "소리 켜기/끄기"; m.textContent = muted ? "🔇" : "🔊";
    m.onclick = () => { muted = !muted; store.set("sw.mute", muted ? "1" : "0"); m.textContent = muted ? "🔇" : "🔊"; if (!muted) SFX.chime(); window.dispatchEvent(new CustomEvent("fx-mute", { detail: muted })); };
    document.body.appendChild(m);
  }
  // 별이 반짝이는 배경 레이어.
  function stars(host, n = 60) {
    const c = document.createElement("div");
    c.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none;";
    for (let i = 0; i < n; i++) {
      const s = document.createElement("i");
      const sz = 1 + Math.random() * 2;
      s.style.cssText = `position:absolute;left:${Math.random() * 100}%;top:${Math.random() * 100}%;width:${sz}px;height:${sz}px;border-radius:50%;background:#fff;animation:fx-twinkle ${2 + Math.random() * 4}s ${Math.random() * 3}s infinite;`;
      c.appendChild(s);
    }
    host.prepend(c); return c;
  }
  window.FX = { sfx: (n) => (SFX[n] || SFX.click)(), tone, noise, float, burst, shake, pop, flash, wait, type, count, autoButtons, stars, get muted() { return muted; } };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoButtons); else autoButtons();
})();
