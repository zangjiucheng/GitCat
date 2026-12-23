// Winter mode snowfall — a single ambient canvas, created lazily on first
// enable and removed on disable. Pure flake maths lives below the DOM part so
// it is unit-testable without a canvas 2D context (jsdom has none).

export interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  sway: number;
  phase: number;
  alpha: number;
}

export function makeFlakes(count: number, width: number, height: number, rand: () => number = Math.random): Flake[] {
  return Array.from({ length: Math.max(0, count) }, () => ({
    x: rand() * width,
    y: rand() * height,
    r: 0.8 + rand() * 1.9,
    vy: 14 + rand() * 26, // px/s
    sway: 8 + rand() * 16, // px/s horizontal drift amplitude
    phase: rand() * Math.PI * 2,
    alpha: 0.14 + rand() * 0.34, // faint: it falls across commit text
  }));
}

export function flakeCountForArea(width: number, height: number): number {
  // One flake per ~14k px², capped so a large 4K window stays calm.
  return Math.min(140, Math.max(0, Math.round((width * height) / 14000)));
}

// Advance flakes by dt seconds, wrapping at the edges. Mutates in place.
export function stepFlakes(flakes: Flake[], dt: number, width: number, height: number, time: number): void {
  if (dt <= 0) return;
  for (const f of flakes) {
    f.y += f.vy * dt;
    f.x += Math.sin(time * 0.9 + f.phase) * f.sway * dt;
    if (f.y > height + f.r) {
      f.y = -f.r;
      f.x = ((f.x % width) + width) % width;
    }
    if (f.x < -f.r) f.x = width + f.r;
    else if (f.x > width + f.r) f.x = -f.r;
  }
}

export interface WinterSnow {
  setEnabled(on: boolean): void;
  destroy(): void;
}

export function installWinterSnow(): WinterSnow {
  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  let flakes: Flake[] = [];
  let raf = 0;
  let last = 0;
  let enabled = false;
  let reduced = false;

  function resize() {
    if (!canvas || !ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);
    canvas.style.width = `${window.innerWidth}px`;
    canvas.style.height = `${window.innerHeight}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    flakes = makeFlakes(flakeCountForArea(window.innerWidth, window.innerHeight), window.innerWidth, window.innerHeight);
  }

  function draw() {
    if (!ctx) return;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    ctx.fillStyle = "#FFF6E8"; // lamplit, not blue-white
    for (const f of flakes) {
      ctx.globalAlpha = f.alpha;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function loop(now: number) {
    if (!enabled) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    stepFlakes(flakes, dt, window.innerWidth, window.innerHeight, now / 1000);
    draw();
    raf = requestAnimationFrame(loop);
  }

  function start() {
    if (enabled) return;
    enabled = true;
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.id = "winterSnow";
      canvas.className = "winter-snow";
      canvas.setAttribute("aria-hidden", "true");
      document.body.appendChild(canvas);
    }
    ctx = canvas.getContext("2d");
    if (!ctx) {
      enabled = false;
      canvas.remove();
      canvas = null;
      return;
    }
    reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    resize();
    if (reduced) {
      draw(); // one static frame: winter, without motion
      return;
    }
    last = 0;
    raf = requestAnimationFrame(loop);
  }

  function stop() {
    if (!enabled) return;
    enabled = false;
    cancelAnimationFrame(raf);
    raf = 0;
    canvas?.remove();
    canvas = null;
    ctx = null;
    flakes = [];
  }

  function onResize() {
    if (enabled) {
      resize();
      if (reduced) draw();
    }
  }
  function onVisibility() {
    if (!enabled || reduced) return;
    if (document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else if (!raf) {
      last = 0;
      raf = requestAnimationFrame(loop);
    }
  }
  window.addEventListener("resize", onResize);
  document.addEventListener("visibilitychange", onVisibility);

  return {
    setEnabled(on: boolean) {
      if (on) start();
      else stop();
    },
    destroy() {
      stop();
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
