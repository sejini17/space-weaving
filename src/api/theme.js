// 시드 하나로 행성의 겉모습(색, 하늘, 지형, 입자, 초상 스타일)과 배경음 구성을 만든다.
// 같은 시드는 같은 테마다. 모든 화면이 <script src="/theme.js">로 불러 쓴다. 외부 에셋 없음.
(function () {
  const mulberry = (seed) => { let a = seed | 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
  const hashStr = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; };
  const hsl = (h, s, l) => { h = ((h % 360) + 360) % 360; const a = (s / 100) * Math.min(l / 100, 1 - l / 100), f = (n) => { const k = (n + h / 30) % 12, c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); return Math.round(255 * c).toString(16).padStart(2, "0"); }; return `#${f(0)}${f(8)}${f(4)}`; };
  const pick = (r, a) => a[Math.floor(r() * a.length)];
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mix = (a, b, k) => { const x = rgb(a), y = rgb(b); return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, "0")).join(""); };

  const SKIES = ["stars", "aurora", "dust", "storm", "nebula", "moons", "ringed"];
  const TERRAINS = ["dunes", "peaks", "crystals", "mesas", "waves", "ruins", "spires", "mushrooms"];
  const PARTICLES = ["snow", "sand", "ember", "spore", "rain", "bubble", "ash", "petal"];
  const ACCESSORIES = ["visor", "antenna", "scarf", "mask", "horns", "halo", "none"];
  const FRAMES = ["round", "hex", "square", "diamond"];
  const SCALES = { minorPent: [0, 3, 5, 7, 10], majorPent: [0, 2, 4, 7, 9], dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10], lydian: [0, 2, 4, 6, 7, 9, 11], whole: [0, 2, 4, 6, 8, 10], hirajoshi: [0, 2, 3, 7, 8], insen: [0, 1, 5, 7, 10] };
  const WAVES = ["sine", "triangle", "square", "sawtooth"];
  const BASSES = ["drone", "pulse", "arp", "walk"];

  function make(seed, kind) {
    seed = Math.floor(Number(seed)) || 1;
    const r = mulberry(seed ^ 0x5bd1e995), h = r() * 360, sat = 38 + r() * 40;
    const sky = pick(r, SKIES), terrain = pick(r, TERRAINS), particle = pick(r, PARTICLES);
    const dark = 7 + r() * 8;
    const palette = {
      bg0: hsl(h, sat * 0.8, dark), bg1: hsl(h + 18, sat, dark + 14 + r() * 10), ground: hsl(h + 8, sat * 0.6, 14 + r() * 12), ground2: hsl(h - 10, sat * 0.7, 22 + r() * 12),
      accent: hsl(h + 150 + r() * 60, 70 + r() * 20, 58 + r() * 10), accent2: hsl(h + 30 + r() * 40, 70, 62), fog: hsl(h + 10, sat * 0.6, 40), text: hsl(h, 25, 92), glow: hsl(h + 60, 85, 65),
    };
    const alien = r() < 0.3;
    const portrait = {
      frame: pick(r, FRAMES), accessory: pick(r, ACCESSORIES), cloth: hsl(h + 180 + r() * 40, 45, 45), alien,
      skins: alien ? [hsl(h + 140, 45, 62), hsl(h + 200, 40, 66), hsl(h + 260, 40, 68)] : ["#f1c9a5", "#d9a77a", "#b98259", "#8d5a3b"],
      hair: [hsl(h + 20, 35, 22), hsl(h + 60, 30, 70), hsl(h + 180, 50, 35), "#2b2118", "#d8d8d8"],
    };
    const scaleName = pick(r, Object.keys(SCALES)), scale = SCALES[scaleName], motif = [];
    let deg = Math.floor(r() * scale.length); for (let i = 0; i < 6 + Math.floor(r() * 3); i++) { deg = Math.max(0, Math.min(scale.length - 1, deg + Math.floor(r() * 5) - 2)); motif.push(deg); }
    const bgm = {
      root: 55 * Math.pow(2, Math.floor(r() * 12) / 12) * (r() < 0.3 ? 2 : 1), scaleName, scale, bpm: 54 + Math.floor(r() * 80), wave: pick(r, WAVES), bass: pick(r, BASSES), motif,
      leadOct: pick(r, [2, 4, 4, 8]), rest: 0.15 + r() * 0.4, perc: r() < 0.5, pad: pick(r, WAVES),
    };
    const t = { seed, kind: kind || "", hue: h, sky, terrain, particle, palette, portrait, bgm, dark: palette.bg0 };
    t.label = `${{ stars: "별무리", aurora: "오로라", dust: "먼지", storm: "폭풍", nebula: "성운", moons: "쌍둥이 달", ringed: "고리" }[sky]} 하늘 · ${{ dunes: "사구", peaks: "산봉우리", crystals: "수정", mesas: "고원", waves: "물결", ruins: "폐허", spires: "첨탑", mushrooms: "버섯숲" }[terrain]} · ${scaleName}`;
    return t;
  }

  // CSS 변수로 쓰면 어떤 화면이든 테마 색을 입을 수 있다.
  function apply(t, root = document.documentElement) {
    const p = t.palette;
    for (const [k, v] of Object.entries({ "t-bg0": p.bg0, "t-bg1": p.bg1, "t-ground": p.ground, "t-accent": p.accent, "t-accent2": p.accent2, "t-text": p.text, "t-glow": p.glow })) root.style.setProperty("--" + k, v);
    return t;
  }

  // ---- 장면 그림 ----
  function scene(t, tag, uid = "") {
    tag = String(tag || ""); const p = t.palette, r = mulberry(t.seed ^ hashStr(tag + uid)), id = "s" + hashStr(tag + t.seed + uid);
    const indoor = /reactor|room/.test(tag);
    let s = `<defs><linearGradient id="g${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.bg0}"/><stop offset="1" stop-color="${indoor ? mix(p.bg1, p.ground, 0.5) : p.bg1}"/></linearGradient></defs><rect width="400" height="140" fill="url(#g${id})"/>`;
    if (!indoor) {
      if (t.sky === "stars" || t.sky === "moons" || t.sky === "ringed") for (let i = 0; i < 26; i++) s += `<circle cx="${r() * 400}" cy="${r() * 80}" r="${0.5 + r() * 1.3}" fill="#fff" opacity="${0.4 + r() * 0.5}"/>`;
      if (t.sky === "moons") s += `<circle cx="${60 + r() * 80}" cy="${22 + r() * 18}" r="${14 + r() * 8}" fill="${mix(p.fog, "#fff", 0.6)}" opacity=".9"/><circle cx="${240 + r() * 100}" cy="${30 + r() * 20}" r="${8 + r() * 6}" fill="${mix(p.accent2, "#fff", 0.5)}" opacity=".85"/>`;
      if (t.sky === "ringed") { const cx = 250 + r() * 100, cy = 34 + r() * 14; s += `<circle cx="${cx}" cy="${cy}" r="22" fill="${p.accent2}" opacity=".9"/><ellipse cx="${cx}" cy="${cy}" rx="44" ry="8" fill="none" stroke="${p.glow}" stroke-width="3" opacity=".7" transform="rotate(-14 ${cx} ${cy})"/>`; }
      if (t.sky === "aurora") for (let i = 0; i < 3; i++) s += `<path d="M0 ${30 + i * 14} Q100 ${r() * 40} 200 ${30 + i * 12} T400 ${28 + i * 14}" fill="none" stroke="${i % 2 ? p.accent : p.glow}" stroke-width="${10 + r() * 8}" opacity=".28" stroke-linecap="round"/>`;
      if (t.sky === "dust") for (let i = 0; i < 6; i++) s += `<ellipse cx="${r() * 400}" cy="${50 + r() * 50}" rx="${70 + r() * 80}" ry="${10 + r() * 14}" fill="${p.fog}" opacity=".18"/>`;
      if (t.sky === "storm") { for (let i = 0; i < 7; i++) s += `<ellipse cx="${r() * 400}" cy="${r() * 50}" rx="${50 + r() * 60}" ry="${12 + r() * 12}" fill="${mix(p.bg0, "#000", 0.3)}" opacity=".85"/>`; const x = 80 + r() * 240; s += `<path d="M${x} 20 l-8 26 l10 0 l-9 30" fill="none" stroke="${p.glow}" stroke-width="2" opacity=".8"/>`; }
      if (t.sky === "nebula") for (let i = 0; i < 4; i++) s += `<circle cx="${r() * 400}" cy="${r() * 80}" r="${30 + r() * 40}" fill="${i % 2 ? p.accent : p.accent2}" opacity=".12"/>`;
      s += terrainSvg(t, r) ;
      s += propsSvg(t, tag, r);
    } else {
      s += `<rect y="104" width="400" height="36" fill="${p.ground}"/>`;
      for (let i = 0; i < 6; i++) s += `<rect x="${20 + i * 66}" y="${r() * 16}" width="${4 + r() * 6}" height="${70 + r() * 20}" fill="${mix(p.ground2, p.bg0, 0.4)}"/>`;
      const cx = 140 + r() * 120; s += `<circle cx="${cx}" cy="68" r="38" fill="${p.glow}" opacity=".22"/><circle cx="${cx}" cy="68" r="24" fill="${p.accent2}"/><circle cx="${cx}" cy="68" r="11" fill="#fff" opacity=".9"/>`;
      s += `<g stroke="${mix(p.fog, "#000", 0.2)}" stroke-width="3">` + Array.from({ length: 4 }, (_, i) => `<path d="M${40 + i * 90} 104 v-${24 + r() * 26}"/>`).join("") + `</g>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" class="scene" viewBox="0 0 400 140" role="img" aria-label="${tag}">${s}</svg>`;
  }
  function terrainSvg(t, r) {
    const p = t.palette; let s = `<rect y="108" width="400" height="32" fill="${p.ground}"/>`, back = "", front = "";
    const n = 8 + Math.floor(r() * 5);
    for (let i = 0; i < n; i++) {
      const x = (i / n) * 420 - 10 + r() * 20, w = 36 + r() * 50, hh = 18 + r() * 38;
      if (t.terrain === "dunes") back += `<path d="M${x - w} 110 Q${x} ${110 - hh} ${x + w} 110z" fill="${mix(p.ground2, p.bg1, 0.3)}"/>`;
      else if (t.terrain === "peaks") back += `<path d="M${x - w} 110 L${x} ${108 - hh * 1.6} L${x + w} 110z" fill="${mix(p.ground2, p.bg1, 0.4)}"/><path d="M${x - w * 0.2} ${108 - hh * 1.2} L${x} ${108 - hh * 1.6} L${x + w * 0.2} ${108 - hh * 1.2}z" fill="${mix(p.fog, "#fff", 0.6)}" opacity=".8"/>`;
      else if (t.terrain === "crystals") back += `<path d="M${x - 8} 110 L${x - 4} ${108 - hh} L${x + 2} ${108 - hh * 1.4} L${x + 10} 110z" fill="${p.accent}" opacity=".55"/>`;
      else if (t.terrain === "mesas") back += `<rect x="${x - w / 2}" y="${108 - hh}" width="${w}" height="${hh + 2}" fill="${mix(p.ground2, p.bg1, 0.35)}"/><rect x="${x - w / 2}" y="${108 - hh}" width="${w}" height="4" fill="${p.accent2}" opacity=".5"/>`;
      else if (t.terrain === "waves") back += `<path d="M${x - w} 112 Q${x - w / 2} ${100 - hh / 2} ${x} 112 T${x + w} 112" fill="none" stroke="${mix(p.accent, p.bg1, 0.4)}" stroke-width="4" opacity=".7"/>`;
      else if (t.terrain === "ruins") back += `<rect x="${x - 7}" y="${108 - hh}" width="14" height="${hh + 2}" fill="${mix(p.ground2, p.bg1, 0.3)}"/><rect x="${x - 11}" y="${108 - hh - 5}" width="22" height="6" fill="${mix(p.ground2, p.bg1, 0.3)}"/>`;
      else if (t.terrain === "spires") back += `<path d="M${x - 6} 110 L${x} ${106 - hh * 2} L${x + 6} 110z" fill="${mix(p.ground2, p.bg1, 0.45)}"/><circle cx="${x}" cy="${106 - hh * 2}" r="2.5" fill="${p.glow}"/>`;
      else back += `<rect x="${x - 2}" y="${108 - hh * 0.6}" width="4" height="${hh * 0.6 + 2}" fill="${mix(p.ground2, "#fff", 0.2)}"/><ellipse cx="${x}" cy="${108 - hh * 0.6}" rx="${w / 3}" ry="${hh / 3}" fill="${i % 2 ? p.accent : p.accent2}" opacity=".7"/>`;
    }
    front = `<path d="M0 126 Q100 ${116 + r() * 6} 200 124 T400 122 V140 H0z" fill="${p.ground2}" opacity=".7"/>`;
    return s + back + front;
  }
  function propsSvg(t, tag, r) {
    const p = t.palette; let s = "";
    if (/village/.test(tag)) {
      for (let i = 0; i < 4; i++) { const x = 30 + i * 80 + r() * 20, w = 24 + r() * 20, hh = 20 + r() * 26;
        s += i % 2 ? `<path d="M${x} 110 a${w / 2} ${w / 2} 0 0 1 ${w} 0z" fill="${mix(p.fog, p.ground2, 0.3)}"/>` : `<rect x="${x}" y="${110 - hh}" width="${w}" height="${hh}" fill="${mix(p.fog, p.ground2, 0.4)}"/><rect x="${x - 2}" y="${108 - hh}" width="${w + 4}" height="4" fill="${p.accent2}"/>`;
        s += `<rect x="${x + 4}" y="${100 - r() * 6}" width="4" height="5" fill="${p.glow}" opacity=".9"/>`; }
      s += `<circle cx="${340 + r() * 30}" cy="44" r="5" fill="${p.glow}"/><path d="M360 44 L320 30 L320 58z" fill="${p.glow}" opacity=".2"/>`;
    } else if (/forest/.test(tag)) {
      for (let i = 0; i < 9; i++) { const x = 16 + i * 44 + r() * 12, ht = 36 + r() * 36, c = i % 2 ? p.accent : p.accent2;
        if (t.terrain === "crystals") s += `<path d="M${x - 6} 112 L${x - 2} ${112 - ht} L${x + 3} ${112 - ht * 0.7} L${x + 8} 112z" fill="${c}" opacity=".85"/>`;
        else if (t.terrain === "mushrooms") s += `<rect x="${x - 2}" y="${112 - ht * 0.6}" width="4" height="${ht * 0.6}" fill="${p.ground2}"/><ellipse cx="${x}" cy="${112 - ht * 0.6}" rx="${12 + r() * 6}" ry="8" fill="${c}"/>`;
        else s += `<rect x="${x}" y="${112 - ht}" width="6" height="${ht}" fill="${mix(p.ground2, "#000", 0.3)}"/><circle cx="${x + 3}" cy="${112 - ht}" r="${14 + (i % 3) * 4}" fill="${c}" opacity=".85"/><circle cx="${x + 3}" cy="${112 - ht}" r="3" fill="${p.glow}"/>`; }
    }
    return s;
  }

  // ---- 초상 ----
  function portrait(t, tag, name) {
    tag = String(tag || ""); const pt = t.portrait, h = hashStr(tag + name + t.seed), r = mulberry(h);
    const skin = pt.skins[h % pt.skins.length], female = /female/.test(tag), child = /child/.test(tag), elder = /elder/.test(tag);
    const hair = elder ? "#d8d8d8" : pt.hair[(h >> 3) % pt.hair.length], bg = hsl(t.hue + (h % 80) - 40, 35, 30), cloth = mix(pt.cloth, hsl(h % 360, 50, 45), 0.35);
    const hairShape = female || child ? `<path d="M18 36 q0 -22 22 -22 q22 0 22 22 v14 h-8 v-12 h-28 v12 h-8z" fill="${hair}"/>` : `<path d="M20 34 q2 -18 20 -18 q18 0 20 18 q-10 -8 -40 0z" fill="${hair}"/>`;
    const eyes = pt.alien ? `<circle cx="34" cy="41" r="3" fill="#fff"/><circle cx="46" cy="41" r="3" fill="#fff"/><circle cx="34" cy="41" r="1.4" fill="#111"/><circle cx="46" cy="41" r="1.4" fill="#111"/>` : `<circle cx="35" cy="41" r="1.8" fill="#222"/><circle cx="45" cy="41" r="1.8" fill="#222"/>`;
    const acc = { visor: `<rect x="26" y="36" width="28" height="9" rx="4" fill="${t.palette.accent}" opacity=".7"/>`, antenna: `<path d="M40 24 V10" stroke="${t.palette.accent2}" stroke-width="2"/><circle cx="40" cy="9" r="3" fill="${t.palette.glow}"/>`, scarf: `<path d="M24 56 q16 12 32 0 v8 q-16 10 -32 0z" fill="${t.palette.accent2}"/>`, mask: `<path d="M28 44 h24 v10 q-12 6 -24 0z" fill="${t.palette.accent}" opacity=".85"/>`, horns: `<path d="M26 22 l-8 -12 l12 6z M54 22 l8 -12 l-12 6z" fill="${t.palette.accent2}"/>`, halo: `<ellipse cx="40" cy="12" rx="14" ry="4" fill="none" stroke="${t.palette.glow}" stroke-width="2"/>`, none: "" }[pt.accessory];
    const extra = /smuggler/.test(tag) ? `<path d="M22 30 h36 v6 h-36z" fill="#444"/>` : /engineer/.test(tag) ? `<circle cx="33" cy="40" r="6" fill="none" stroke="#9fd" stroke-width="2"/><circle cx="47" cy="40" r="6" fill="none" stroke="#9fd" stroke-width="2"/>` : elder ? `<path d="M30 56 q10 12 20 0 q-10 6 -20 0z" fill="#e8e8e8"/>` : "";
    const clip = { round: `<circle cx="40" cy="40" r="40"/>`, hex: `<polygon points="40,0 75,20 75,60 40,80 5,60 5,20"/>`, square: `<rect width="80" height="80" rx="10"/>`, diamond: `<polygon points="40,0 80,40 40,80 0,40"/>` }[pt.frame];
    const cid = "c" + h;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80" role="img" aria-label="${name}"><defs><clipPath id="${cid}">${clip}</clipPath></defs><g clip-path="url(#${cid})"><rect width="80" height="80" fill="${bg}"/><path d="M8 80 q4 -22 32 -22 q28 0 32 22z" fill="${cloth}"/>${hairShape}<circle cx="40" cy="${child ? 42 : 40}" r="${child ? 13 : 15}" fill="${skin}"/>${hairShape.includes("v14") ? `<path d="M26 34 q14 -12 28 0 v-4 q-14 -14 -28 0z" fill="${hair}"/>` : ""}${eyes}<path d="M36 48 q4 3 8 0" stroke="#7a3b2e" stroke-width="1.6" fill="none"/>${extra}${acc}</g></svg>`;
  }

  // ---- 입자(캔버스 배경) ----
  function particles(t, w, h) {
    const r = mulberry(t.seed ^ 0x1234), type = t.particle, n = 60, P = [];
    const col = { snow: "#ffffff", sand: t.palette.accent2, ember: "#ff8a3d", spore: t.palette.accent, rain: t.palette.fog, bubble: "#bfe9ff", ash: "#9a9a9a", petal: t.palette.accent2 }[type];
    for (let i = 0; i < n; i++) P.push({ x: r() * w, y: r() * h, s: 0.4 + r() * 1, p: r() * 6 });
    return {
      type,
      draw(g, dt, time) {
        g.save(); g.fillStyle = col; g.strokeStyle = col;
        for (const q of P) {
          const k = dt / 16;
          if (type === "snow") { q.y += q.s * 0.8 * k; q.x += Math.sin(time / 900 + q.p) * 0.3; g.globalAlpha = 0.7; g.fillRect(q.x, q.y, 2, 2); }
          else if (type === "sand") { q.x += q.s * 3 * k; q.y += Math.sin(time / 500 + q.p) * 0.2; g.globalAlpha = 0.35; g.fillRect(q.x, q.y, 3, 1); }
          else if (type === "ember") { q.y -= q.s * 1.1 * k; q.x += Math.sin(time / 400 + q.p) * 0.4; g.globalAlpha = 0.4 + 0.5 * Math.abs(Math.sin(time / 300 + q.p)); g.fillRect(q.x, q.y, 2, 2); }
          else if (type === "spore") { q.y -= q.s * 0.25 * k; q.x += Math.sin(time / 1200 + q.p) * 0.4; g.globalAlpha = 0.3 + 0.4 * Math.abs(Math.sin(time / 700 + q.p)); g.beginPath(); g.arc(q.x, q.y, 1.5 + q.s, 0, 6.28); g.fill(); }
          else if (type === "rain") { q.y += q.s * 9 * k; q.x -= 1.5 * k; g.globalAlpha = 0.35; g.beginPath(); g.moveTo(q.x, q.y); g.lineTo(q.x - 2, q.y - 8); g.stroke(); }
          else if (type === "bubble") { q.y -= q.s * 0.7 * k; q.x += Math.sin(time / 600 + q.p) * 0.5; g.globalAlpha = 0.5; g.beginPath(); g.arc(q.x, q.y, 2 + q.s * 2, 0, 6.28); g.stroke(); }
          else if (type === "ash") { q.y += q.s * 0.5 * k; q.x += Math.sin(time / 800 + q.p) * 0.6; g.globalAlpha = 0.45; g.fillRect(q.x, q.y, 2, 3); }
          else { q.y += q.s * 0.6 * k; q.x += Math.sin(time / 700 + q.p) * 0.9; g.globalAlpha = 0.65; g.beginPath(); g.ellipse(q.x, q.y, 3, 1.6, time / 500 + q.p, 0, 6.28); g.fill(); }
          if (q.y > h + 10) q.y = -10; if (q.y < -10) q.y = h + 10; if (q.x > w + 10) q.x = -10; if (q.x < -10) q.x = w + 10;
        }
        g.restore();
      },
    };
  }

  // ---- 배경음: 시드가 음계, 빠르기, 음색, 베이스, 선율을 정한다 ----
  function bgm(t) {
    const B = t.bgm; let ctx = null, timer = null, step = 0, on = false;
    const isMuted = () => { try { if (window.FX && FX.muted) return true; return localStorage.getItem("sw.mute") === "1"; } catch { return false; } };
    const r = mulberry(t.seed ^ 0xabcdef);
    const note = (f, d, type, v, at = 0) => {
      if (!ctx || isMuted()) return; const t0 = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type; o.frequency.value = f; g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(v, t0 + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
      o.connect(g).connect(ctx.destination); o.start(t0); o.stop(t0 + d + 0.05);
    };
    const tick = (v) => { if (!ctx || isMuted()) return; const n = ctx.sampleRate * 0.04, buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n); const s = ctx.createBufferSource(), g = ctx.createGain(); g.gain.value = v; s.buffer = buf; s.connect(g).connect(ctx.destination); s.start(); };
    const freq = (deg, oct) => B.root * oct * Math.pow(2, B.scale[((deg % B.scale.length) + B.scale.length) % B.scale.length] / 12 + Math.floor(deg / B.scale.length));
    const beat = 60 / B.bpm;
    function loop() {
      if (!on) return;
      const bar = Math.floor(step / 8), s = step % 8;
      if (s === 0) { note(B.root * 2, beat * 8, B.pad, 0.035); note(B.root * 3, beat * 8, B.pad, 0.02); }
      if (B.bass === "drone") { if (s === 0) note(B.root, beat * 8, "triangle", 0.06); }
      else if (B.bass === "pulse") { if (s % 2 === 0) note(B.root, beat * 0.8, "triangle", 0.05); }
      else if (B.bass === "arp") { note(freq([0, 2, 4, 2][s % 4] + (bar % 2) * 1, 1), beat * 0.5, "triangle", 0.04); }
      else { if (s % 2 === 0) note(freq(B.motif[(bar + s) % B.motif.length] - 3, 1), beat * 0.9, "triangle", 0.05); }
      if (r() > B.rest) { const deg = B.motif[(step + bar) % B.motif.length] + (bar % 4 === 3 ? 1 : 0); note(freq(deg, B.leadOct), beat * (0.6 + r() * 1.2), B.wave, 0.03); }
      if (B.perc && (s === 0 || s === 4 || (s % 2 === 1 && r() < 0.3))) tick(s === 0 ? 0.08 : 0.04);
      step++;
      timer = setTimeout(loop, (beat / 2) * 1000);
    }
    return {
      get on() { return on; },
      start() { if (on || isMuted()) return false; try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); ctx.resume(); } catch { return false; } on = true; step = 0; loop(); return true; },
      stop() { on = false; clearTimeout(timer); },
    };
  }

  window.Theme = { make, apply, scene, portrait, particles, bgm, mix, hsl, mulberry, hashStr };
})();
