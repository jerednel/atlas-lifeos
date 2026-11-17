// The "alive" bits: a wireframe globe (Atlas carries the world) and an oscilloscope line.
// Both read a shared mood: idle breathes, thinking spins and orbits, talking drives the wave,
// a new signal sends out a pulse ring, and waiting for approval turns amber.
// Performance: lines are batched into a few paths per frame (not one stroke per segment), glow is
// applied once per path, frames are capped (30 fps busy, 15 fps idle), and drawing stops while
// the window is hidden.
window.core = (function () {
  const mood = { state: "idle", energy: 0, pulses: [] };
  // Colours come from the theme tokens (style.css) and refresh when the theme changes.
  let PH = "61,255,143", AMBER = "255,201,77";
  const readTheme = () => { PH = window.theme?.token("--ph-rgb") || PH; AMBER = window.theme?.token("--amber-rgb") || AMBER; };
  readTheme();
  addEventListener("atlas:theme", readTheme);
  const TILT = 0.38, SEG = 40, LATS = [-3, -2, -1, 0, 1, 2, 3], MERIDIANS = 16;

  function fit(canvas) {
    const r = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return [ctx, r.width, r.height];
  }

  // Precompute unit-sphere points once; each frame only rotates them.
  const rings = [];
  for (const k of LATS) {
    const lat = (k * Math.PI) / 8, pts = [];
    for (let i = 0; i <= SEG; i++) pts.push([lat, (i / SEG) * Math.PI * 2]);
    rings.push(pts);
  }
  for (let k = 0; k < MERIDIANS; k++) {
    const lon = (k * Math.PI) / 8, pts = [];
    for (let i = 0; i <= SEG / 2; i++) pts.push([-Math.PI / 2 + (i / (SEG / 2)) * Math.PI, lon]);
    rings.push(pts);
  }

  let rot = 0, t = 0;
  function drawGlobe(canvas) {
    const [ctx, w, h] = fit(canvas);
    const cx = w / 2, cy = h / 2 - 8, col = mood.state === "waiting" ? AMBER : PH;
    const R = Math.min(w, h) * 0.33 * (1 + Math.sin(t * 1.3) * 0.015 + mood.energy * 0.03);
    ctx.clearRect(0, 0, w, h);

    const halo = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.5);
    halo.addColorStop(0, `rgba(${col},${0.10 + mood.energy * 0.12})`);
    halo.addColorStop(1, `rgba(${col},0)`);
    ctx.fillStyle = halo; ctx.fillRect(0, 0, w, h);

    // Split every segment into a front path and a back path, then stroke each once.
    const front = new Path2D(), back = new Path2D();
    const cosT = Math.cos(TILT), sinT = Math.sin(TILT);
    for (const ring of rings) {
      let px, py, pz;
      ring.forEach(([lat, lon], i) => {
        const cl = Math.cos(lat), x = cl * Math.sin(lon + rot), y = Math.sin(lat), z = cl * Math.cos(lon + rot);
        const sx = cx + x * R, sy = cy - (y * cosT - z * sinT) * R, sz = y * sinT + z * cosT;
        if (i) { const p = (pz + sz) / 2 > 0 ? front : back; p.moveTo(px, py); p.lineTo(sx, sy); }
        px = sx; py = sy; pz = sz;
      });
    }
    ctx.lineWidth = 0.7; ctx.strokeStyle = `rgba(${col},.16)`; ctx.stroke(back);
    ctx.lineWidth = 1.2; ctx.strokeStyle = `rgba(${col},.85)`;
    ctx.shadowColor = `rgba(${col},.8)`; ctx.shadowBlur = 6;
    ctx.stroke(front);

    // orbit ring with satellites
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(-0.35);
    ctx.shadowBlur = 0; ctx.strokeStyle = `rgba(${col},.35)`; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(0, 0, R * 1.38, R * 0.42, 0, 0, Math.PI * 2); ctx.stroke();
    const sats = mood.state === "thinking" ? 3 : 1;
    ctx.fillStyle = `rgba(${col},1)`;
    for (let s = 0; s < sats; s++) {
      const a = t * (mood.state === "thinking" ? 2.4 : 0.5) + (s * Math.PI * 2) / sats;
      ctx.beginPath(); ctx.arc(Math.cos(a) * R * 1.38, Math.sin(a) * R * 0.42, 3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();

    // pulse rings from new signals
    mood.pulses = mood.pulses.filter((p) => p < 1);
    ctx.lineWidth = 2;
    mood.pulses.forEach((p, i) => {
      ctx.strokeStyle = `rgba(${col},${1 - p})`;
      ctx.beginPath(); ctx.arc(cx, cy, R * (1 + p * 0.9), 0, Math.PI * 2); ctx.stroke();
      mood.pulses[i] = p + 0.025;
    });

    // corner brackets and readouts, for instrument feel
    ctx.strokeStyle = `rgba(${PH},.5)`; ctx.lineWidth = 1.5;
    const b = 14;
    ctx.beginPath();
    [[4, 4, 1, 1], [w - 4, 4, -1, 1], [4, h - 4, 1, -1], [w - 4, h - 4, -1, -1]].forEach(([x, y, dx, dy]) => {
      ctx.moveTo(x + dx * b, y); ctx.lineTo(x, y); ctx.lineTo(x, y + dy * b);
    });
    ctx.stroke();
    ctx.fillStyle = `rgba(${PH},.55)`; ctx.font = "11px 'Share Tech Mono', monospace";
    ctx.fillText(`ROT ${((rot * 180) / Math.PI % 360).toFixed(0).padStart(3, "0")}°`, 10, 22);
    ctx.fillText(`NRG ${(mood.energy * 100).toFixed(0).padStart(3, "0")}`, w - 62, 22);
  }

  const wave = [];
  function drawWave(canvas) {
    const [ctx, w, h] = fit(canvas);
    ctx.clearRect(0, 0, w, h);
    const col = mood.state === "waiting" ? AMBER : PH;
    ctx.strokeStyle = `rgba(${PH},.08)`; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x < w; x += 16) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    ctx.stroke();
    const amp = 2 + mood.energy * (h * 0.42);
    wave.push(Math.sin(t * 9) * amp * (0.5 + Math.random() * 0.5) + Math.sin(t * 2.1) * 2);
    while (wave.length > w / 3) wave.shift();
    ctx.strokeStyle = `rgba(${col},.95)`; ctx.lineWidth = 1.5; ctx.shadowColor = `rgba(${col},.9)`; ctx.shadowBlur = 6;
    ctx.beginPath();
    wave.forEach((v, i) => { const x = w - (wave.length - i) * 3; i ? ctx.lineTo(x, h / 2 + v) : ctx.moveTo(x, h / 2 + v); });
    ctx.stroke(); ctx.shadowBlur = 0;
  }

  let last = 0;
  function loop(now) {
    requestAnimationFrame(loop);
    if (document.hidden) return;
    const fps = mood.state === "idle" && mood.energy < 0.05 && !mood.pulses.length ? 15 : 30;
    if (now - last < 1000 / fps) return;
    const dt = Math.min(0.2, (now - last) / 1000);
    last = now;
    t += dt;
    const speed = { thinking: 1.1, talking: 0.6, waiting: 0.3 }[mood.state] ?? 0.18; // radians per second
    rot += speed * dt;
    const target = { idle: 0.02, thinking: 0.35, talking: 0.25, waiting: 0.15 }[mood.state] ?? 0;
    mood.energy += (target - mood.energy) * Math.min(1, dt * 2.4);
    const g = document.getElementById("globe"), wv = document.getElementById("wave");
    if (g && g.offsetParent) drawGlobe(g);
    if (wv && wv.offsetParent) drawWave(wv);
  }
  requestAnimationFrame(loop);

  return {
    set(state) { mood.state = state; },
    pulse() { mood.pulses.push(0); },
    kick(n = 0.15) { mood.energy = Math.min(1, mood.energy + n); }, // each streamed chunk nudges the wave
  };
})();
