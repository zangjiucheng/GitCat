import "./portrait.css";
import { gazeAt, idleAt, blinkAt, transition, expression, reactionFor, type Reaction } from "./behavior";
import type { Pose, renderer } from "./renderer";

const listeners = new Set<() => void>();
let activity: Reaction = "rest";
let drowsy = false;
let thinkingTimer = 0;
export function gitReaction() { return activity; }
export function nap(sleep: boolean) {
  if (drowsy === sleep) return;
  drowsy = sleep;
  if (activity === "rest") for (const notify of listeners) notify();
}
export function respondToGit(status: string) {
  const next = reactionFor(status);
  if (activity === next) return;
  clearTimeout(thinkingTimer);
  // Only the visual gesture expires. The operation, progress indicator
  // and any subsequent safety state remain owned by the Git controller.
  if (next === "thinking") {
    thinkingTimer = window.setTimeout(() => respondToGit("idle"), 4800);
  }
  activity = next;
  for (const notify of listeners) notify();
}

// A Svelte action also used by the legacy sidebar. CSS hides the canvas
// for skins and serious mode, so neither loads WebGL or the mesh at boot.
export function portrait(canvas: HTMLCanvasElement, preview: Reaction = "rest") {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const gallery = canvas.closest(".model-preview");
  let angle = -8;
  let frame = 0, beat = 0, started = performance.now();
  let previous: Pose | undefined, last: Pose | undefined;
  let changing = false;
  let blink = started + 3200 + Math.random()*2400;
  let visible = false;
  let draw: Awaited<ReturnType<typeof renderer>> | undefined;
  let pointer: { id: number; x: number; y: number; initial: number; drag: boolean; carry: boolean } | undefined;
  let state: Reaction = "rest";
  let x = 0, y = 0, end = 0;
  let variant = Math.floor(Math.random()*2);
  let tracking = 0;
  let pending: PointerEvent | undefined;

  function paint() {
    frame = 0;
    if (!visible || !draw) return;
    clearTimeout(beat);
    if (canvas.id === "tamaNook" && document.body.classList.contains("tama-away")) return;
    const now = performance.now();
    const elapsed = now - started;
    const target = expression(state, x, y);
    const animate = !reduced.matches && !document.hidden && document.hasFocus();
    const duration = state === "sleep" ? 790 : state === "watch" ? 95 : 345;
    const progress = changing && animate ? Math.min(1, elapsed/duration) : 1;
    changing = progress < 1;
    let pose = transition(previous, target, progress);
    let next = changing ? 34 : Infinity;

    if (animate && state === "greeting" && elapsed >= duration && elapsed < 1320) {
      const t = (elapsed-duration)/(1320-duration);
      pose = { ...pose, wrist: -.16 + .33*Math.sin(4*Math.PI*t)*Math.sin(Math.PI*t) };
      next = 42;
    }
    if (animate && state === "cheer" && elapsed < 770) {
      pose = { ...pose, ears: (pose?.ears ?? 0) + .095*Math.sin(Math.PI*elapsed/770) };
      next = 42;
    }
    if (animate && !changing && state === "thinking") {
      const t = elapsed-duration;
      const lean = .5-.5*Math.cos(t*.0028);
      const blink = blinkAt(t%3600-1470);
      pose = { ...pose, blink, tilt: .026+.048*lean, lookX: -.22+.37*lean,
        lookY: -.2+.51*lean, ears: -.19+.12*lean, breath: .018*lean };
      next = blink || t%3600 > 1370 && t%3600 < 1670 ? 20 : 95;
    }
    if (animate && !changing && (state === "rest" || state === "sleep")) {
      // A few samples per second suffice for a 1–2 pixel breath. Wake
      // briefly for the blink, then return to the low-frequency timer.
      const sleeping = state === "sleep";
      const period = sleeping ? 5800 : 4100;
      const t = Math.max(0, elapsed - (sleeping ? duration : 2100));
      if (t) {
        const breath = (1-Math.cos(t*2*Math.PI/period))*(sleeping ? .014 : .009);
        pose = { ...pose, breath };
      }
      next = t ? period/15 : Math.max(50, 2100-elapsed);
      if (!sleeping) {
        const gesture = idleAt(elapsed, variant + Math.floor(elapsed/49000));
        if (gesture) {
          pose = { ...pose, ...gesture };
          next = 50;
        }
        if (now >= blink+200) blink = now+3150+Math.random()*3800;
        if (now >= blink) {
          pose = { ...pose, blink: Math.max(pose?.blink ?? 0, blinkAt(now-blink)) };
          next = 28;
        } else next = Math.min(next, blink-now);
      }
    }
    last = pose;
    if (Number.isFinite(next)) beat = window.setTimeout(schedule, next);
    const ok = draw(canvas, angle + (pose?.turn ?? 0), pose, state === "sleep" && !changing);
    if (!ok) return fallback();
    canvas.dataset.reaction = state;
    if (!canvas.dataset.ready) {
      canvas.dataset.ready = "true";
      canvas.tabIndex = 0;
    }
    canvas.setAttribute("aria-valuenow", String(angle));
  }

  function fallback() {
    clearTimeout(beat);
    observer.disconnect();
    visible = false;
    canvas.removeAttribute("data-ready");
    canvas.setAttribute("role", "img");
    canvas.removeAttribute("aria-valuemin");
    canvas.removeAttribute("aria-valuemax");
    canvas.removeAttribute("aria-valuenow");
    canvas.tabIndex = -1;
  }

  function schedule() {
    if (visible && draw && !frame) frame = requestAnimationFrame(paint);
  }
  function react(next: Reaction, duration = 0) {
    clearTimeout(end);
    if (state !== next || duration) {
      clearTimeout(beat);
      previous = last;
      changing = true;
      started = performance.now();
      // Consecutive samples already spent one tick in the input queue.
      // Give that time to the blend even during continuous movement.
      if (next === "watch" && state === "watch") started -= 32;
      if (next === "rest") variant++;
      state = next;
      schedule();
    }
    if (duration) end = window.setTimeout(settle, duration);
  }
  function settle() {
    const current = drowsy && activity === "rest" ? "sleep" : activity;
    react(gallery ? preview : current);
  }
  function turn(next: number) {
    const value = Math.round(((next % 360) + 540) % 360 - 180);
    if (angle === value) return;
    angle = value;
    schedule();
  }
  function play(height: number) {
    if (!gallery && activity !== "rest") return;
    react(height < .32 ? "pet" : height > .63 ? "inspect" : "wink", 1350);
  }

  const observer = new IntersectionObserver(async ([entry]) => {
    visible = entry.isIntersecting;
    if (!visible) {
      pointer = undefined;
      clearTimeout(end);
      clearTimeout(beat);
      return;
    }
    settle();
    try {
      draw ??= await (await import("./renderer")).renderer();
      if (visible) paint();
    } catch { fallback(); }
  });
  function pause() {
    clearTimeout(beat);
    clearTimeout(tracking);
    tracking = 0;
    pending = undefined;
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function resume() {
    pause();
    if (reduced.matches && state === "watch") settle();
    if (!document.hidden) schedule();
  }
  window.addEventListener("blur", pause);
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", resume);
  reduced.addEventListener("change", resume);
  observer.observe(canvas);
  if (!gallery) listeners.add(settle);
  canvas.addEventListener("tama-return", schedule);
  // A change of outfit repaints even a still, reduced-motion portrait.
  window.addEventListener("tama-outfit", schedule);

  canvas.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0 || !canvas.dataset.ready) return;
    pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, initial: angle, drag: false, carry: canvas.id === "tamaNook" && !e.shiftKey };
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = e => {
    if (pointer?.id === e.pointerId) {
      const dx = e.clientX - pointer.x;
      if (Math.hypot(dx, e.clientY-pointer.y) > 4) pointer.drag = true;
      if (pointer.drag && !pointer.carry) { settle(); turn(pointer.initial + dx); }
      return;
    }
  };
  // Coalesce high-rate trackpad events before layout and drawing. Static
  // gallery poses stay local to the preview. Never follow a drag.
  function follow(e: PointerEvent) {
    if (!visible || !draw || pointer || e.buttons || e.pointerType === "touch"
        || reduced.matches || document.hidden || !document.hasFocus()
        || (gallery && e.target !== canvas)
        || (state !== "watch" && state !== "rest" && state !== "sleep")) return;
    if (canvas.id === "tamaNook" && document.body.classList.contains("tama-away")) return;
    pending = e;
    if (!tracking) tracking = window.setTimeout(track, 32);
  }
  function track() {
    tracking = 0;
    const e = pending;
    pending = undefined;
    if (!e || pointer || !visible || reduced.matches || !document.hasFocus()
        || (!gallery && activity !== "rest") || (state !== "watch" && state !== "rest")) return;
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const target = gazeAt(e.clientX-bounds.left-bounds.width*.5,
      e.clientY-bounds.top-bounds.height*.36, bounds.height);
    if (state === "watch" && target.x === x && target.y === y) {
      clearTimeout(end);
      end = window.setTimeout(settle, 1600);
      return;
    }
    x = target.x;
    y = target.y;
    react("watch", 1600);
  }
  function leave() {
    clearTimeout(tracking);
    tracking = 0;
    pending = undefined;
    if (!pointer && state === "watch") settle();
  }
  window.addEventListener("pointermove", follow, { capture: true, passive: true });
  const boundary = gallery ? canvas : document.documentElement;
  boundary.addEventListener("pointerleave", leave);
  canvas.onpointerup = e => {
    if (pointer?.id !== e.pointerId) return;
    if (!pointer.drag) {
      const bounds = canvas.getBoundingClientRect();
      play((pointer.y - bounds.top) / bounds.height);
    }
    pointer = undefined;
  };
  canvas.onlostpointercapture = () => { pointer = undefined; };
  canvas.ondblclick = () => { settle(); turn(-8); };
  canvas.onkeydown = e => {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const step = { ArrowLeft: -10, ArrowRight: 10, ArrowUp: 10, ArrowDown: -10 }[e.key];
    if (step == null && !["Home","Enter"," "].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (step != null || e.key === "Home") {
      settle();
      turn(step == null ? -8 : angle + step);
    } else play(e.key === " " ? .2 : .5);
  };
  return {
    update(next: Reaction) {
      preview = next;
      settle();
    },
    destroy() {
      clearTimeout(tracking);
      window.removeEventListener("pointermove", follow, true);
      boundary.removeEventListener("pointerleave", leave);
      window.removeEventListener("blur", pause);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
      reduced.removeEventListener("change", resume);
      visible = false;
      listeners.delete(settle);
      canvas.removeEventListener("tama-return", schedule);
      window.removeEventListener("tama-outfit", schedule);
      clearTimeout(beat);
      observer.disconnect();
      clearTimeout(end);
      cancelAnimationFrame(frame);
      canvas.onpointerdown = canvas.onpointermove = canvas.onlostpointercapture = null;
      canvas.onpointerup = null;
      canvas.ondblclick = canvas.onkeydown = null;
    },
  };
}
