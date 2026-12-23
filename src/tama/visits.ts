import { t } from "@/i18n/i18n.svelte.ts";
import { expression, blinkAt, discovery, fit, gazeAt, idleAt, walkFrame, type Point } from "./behavior";
import { gitReaction, nap } from "./portrait";
import type { Pose, renderer } from "./renderer";

export type Stop = { x: number; y: number; sha: string; subject: string; current: () => boolean };

// A graph stop is a transient annotation. Losing the row must never move
// the companion. All positions below are viewport coordinates.
export function installVisits(
  graph: HTMLElement, button: HTMLButtonElement, pick: (manual: boolean) => Stop | null,
  enabled: () => boolean,
) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const home = document.getElementById("tamaNook")!;
  const body = document.body;
  const layer = document.createElement("div");
  layer.className = "tama-trip";
  layer.setAttribute("aria-hidden", "true");
  const figure = document.createElement("canvas");
  figure.width = 174;
  figure.height = 224;
  const bubble = document.createElement("div");
  const remark = document.createElement("strong");
  const commit = document.createElement("span");
  bubble.append(remark, commit);
  const dot = document.createElement("i");
  layer.append(figure, bubble, dot);

  let draw: Awaited<ReturnType<typeof renderer>> | undefined;
  let pos: Point = { x: 0, y: 0 };
  let trip: { from: Point; to: Point; start: number; duration: number; returning: boolean } | undefined;
  let held: { id: number; source: HTMLElement; start: Point; offset: Point; moved: boolean } | undefined;
  let stop: Stop | null = null;
  let reading = 0, resting = 0, lastInput = performance.now(), timer = 0;
  let walkRequest = 0;
  function unschedule() {
    window.clearTimeout(timer);
    cancelAnimationFrame(walkRequest);
    walkRequest = 0;
  }
  let nextWalk = lastInput + 18000;
  let cursor = { x: 0, y: 0, at: -Infinity };

  const clamp = (p: Point) => fit(p, innerWidth, innerHeight);
  function dock() {
    const r = home.getBoundingClientRect();
    return clamp({ x: r.left+r.width/2-43.5, y: r.bottom-112 });
  }
  function available() {
    return home.dataset.ready && body.classList.contains("tama-model") && !body.classList.contains("tama-off");
  }
  function label(away: boolean) {
    const key = away ? "tamagallery.home" : "tamagallery.visit";
    button.dataset.i18nTitle = button.dataset.i18nAria = key;
    button.title = t(key);
    button.setAttribute("aria-label", button.title);
  }
  function reset() {
    unschedule();
    trip = held = undefined;
    stop = null;
    layer.remove();
    body.classList.remove("tama-away");
    home.dispatchEvent(new Event("tama-return"));
    label(false);
    nextWalk = performance.now()+30000;
  }
  function show() {
    if (layer.isConnected) return;
    pos = dock();
    nap(false);
    body.append(layer);
    body.classList.add("tama-away");
    label(true);
  }
  function paint(phase: string, pose: Pose, yaw = -8) {
    if (layer.dataset.phase !== phase) layer.dataset.phase = phase;
    figure.style.transform = "translate3d("+pos.x+"px,"+pos.y+"px,0)";
    if (!draw?.(figure, yaw, { ...pose, full: true })) reset();
  }
  function tick() {
    unschedule();
    if (!layer.isConnected) return;
    if (!available()) return reset();
    if (document.hidden || !document.hasFocus()) return;
    const now = performance.now();
    if (stop && !stop.current()) stop = null;
    if (held) return;
    let delay = 220;
    if (trip) {
      const u = reduce.matches ? 1 : (now-trip.start)/trip.duration;
      const frame = walkFrame(trip.from, trip.to, u);
      pos = clamp(frame);
      if (u < 1) {
        paint(trip.returning ? "return" : "approach", { step: frame.step }, frame.yaw);
        if (trip) walkRequest = requestAnimationFrame(tick);
        return;
      }
      if (trip.returning) return reset();
      trip = undefined;
      reading = now+2600;
      resting = now;
    }
    if (stop && now < reading) {
      paint("inspect", { lens: 1, tilt: -.08, lookX: -.25 }, -16);
    } else {
      stop = null;
      const age = now-resting;
      const watching = !reduce.matches && now-cursor.at < 1500;
      const gaze = gazeAt(cursor.x-pos.x-43.5, cursor.y-pos.y-32, 112);
      const reaction = gitReaction();
      const gesture = reaction !== "rest" ? expression(reaction, 0, 0) : reduce.matches ? undefined : watching
        ? { lookX: gaze.x, lookY: gaze.y, tilt: -.06*gaze.x }
        : idleAt(age, Math.floor(age/49000));
      const blink = reduce.matches ? 0 : blinkAt((age+700)%4700);
      const pose = reduce.matches ? gesture ?? {} : { ...gesture, blink: Math.max(blink, gesture?.blink ?? 0),
        breath: .014*(1-Math.cos(age*.0015)) };
      paint("rest", pose, -8+(gesture?.turn ?? 0));
      if (reaction === "rest" && (watching || blink || gesture)) delay = 60;
      if (reduce.matches) return;
    }
    timer = window.setTimeout(tick, delay);
  }
  function walk(to: Point, returning = false) {
    const distance = Math.hypot(to.x-pos.x, to.y-pos.y);
    trip = { from: pos, to: clamp(to), start: performance.now(),
      duration: Math.min(3800, 520+distance*2.7), returning };
    nextWalk = trip.start+trip.duration+12000+Math.random()*15000;
    tick();
  }
  function recall() {
    if (!layer.isConnected || held) return;
    stop = null;
    walk(dock(), true);
  }
  function explore(manual: boolean) {
    if (!draw || held || trip || !available()) return;
    const target = manual || Math.random()<.35 ? pick(manual) : null;
    show();
    stop = target;
    if (!target) {
      // Prefer the edges and avoid landing on the pointer.
      let to = { x: Math.random()*(innerWidth-87), y: innerHeight-120 };
      if (Math.random()<.5) to = { x: innerWidth-95, y: 50+Math.random()*(innerHeight-170) };
      if (Math.hypot(to.x-pos.x,to.y-pos.y)<160 || Math.hypot(to.x-cursor.x,to.y-cursor.y)<145)
        to.x = to.x > innerWidth/2 ? 12 : innerWidth-100;
      walk(to);
      return;
    }
    const bounds = graph.getBoundingClientRect();
    const x = bounds.left+target.x, y = bounds.top+target.y;
    const left = x-9;
    const top = Math.max(0, Math.min(innerHeight-118, y-78));
    remark.textContent = t(`tamagallery.${discovery(target.subject)}`);
    commit.textContent = target.sha + " · " + target.subject;
    const flip = left+320 > innerWidth;
    bubble.style.left = flip ? "" : left+75+"px";
    bubble.style.right = flip ? innerWidth-left+"px" : "";
    bubble.style.maxWidth = Math.min(240, flip ? left : innerWidth-left-75)+"px";
    bubble.style.top = top+6+"px";
    dot.style.left = x+"px";
    dot.style.top = y+"px";
    walk({ x: left, y: top });
  }

  // Warm only after the portrait has loaded the shared renderer.
  const ready = new MutationObserver(load);
  function load() {
    if (!home.dataset.ready) return;
    ready.disconnect();
    void import("./renderer").then(m => m.renderer()).then(render => { draw = render; });
  }
  ready.observe(home, { attributes: true, attributeFilter: ["data-ready"] });
  load();
  button.addEventListener("click", e => {
    e.stopPropagation();
    if (layer.isConnected) recall();
    else explore(true);
  });

  let tapped = false;
  figure.addEventListener("dblclick", e => {
    e.stopPropagation();
    if (tapped) recall();
  });
  for (const source of [home, figure]) {
    source.addEventListener("pointerdown", e => {
      if (!draw || held || !e.isPrimary || e.button !== 0 || (source === home && e.shiftKey)) return;
      const r = source.getBoundingClientRect();
      held = { id: e.pointerId, source, start: { x: e.clientX, y: e.clientY },
        offset: { x: (e.clientX-r.left)*87/r.width, y: (e.clientY-r.top)*112/r.height }, moved: false };
      source.setPointerCapture(e.pointerId);
      unschedule();
    });
    source.addEventListener("pointermove", e => {
      if (!held || held.source !== source || held.id !== e.pointerId) return;
      if (!held.moved && Math.hypot(e.clientX-held.start.x,e.clientY-held.start.y)<=4) return;
      held.moved = true;
      trip = undefined;
      stop = null;
      show();
      pos = clamp({ x: e.clientX-held.offset.x, y: e.clientY-held.offset.y });
      paint("carry", reduce.matches ? {} : { wave: .68, cheek: .66, ears: .14, step: .52, tilt: .08 });
    });
    function drop(e: PointerEvent) {
      if (!held || held.id !== e.pointerId || held.source !== source) return;
      const moved = held.moved;
      tapped = !moved && source === figure && e.type === "pointerup";
      held = undefined;
      if (!layer.isConnected) return;
      if (moved && Math.hypot(pos.x-dock().x,pos.y-dock().y)<48) return reset();
      resting = performance.now();
      nextWalk = resting+24000;
      if (!moved && source === figure && e.type === "pointerup") {
        trip = undefined;
        stop = null;
        if (!reduce.matches) {
          paint("pet", { smile: .9, ears: .14, tilt: .11 });
          timer = window.setTimeout(tick, 850);
          return;
        }
      }
      tick();
    }
    source.addEventListener("pointerup", drop);
    source.addEventListener("lostpointercapture", drop);
    source.addEventListener("pointercancel", drop);
  }

  function input() {
    lastInput = performance.now();
    nap(false);
  }
  window.addEventListener("pointermove", e => {
    input();
    cursor = { x: e.clientX, y: e.clientY, at: lastInput };
  }, { passive: true });
  window.addEventListener("keydown", e => {
    input();
    if (e.key === "Escape" && !document.querySelector(".scrim.on")) recall();
  });
  for (const event of ["pointerdown","wheel","focus"]) {
    window.addEventListener(event, input, { capture: true, passive: true });
  }
  window.addEventListener("resize", () => {
    pos = clamp(pos);
    trip = undefined;
    stop = null;
    tick();
  });
  window.addEventListener("focus", tick);
  window.addEventListener("tama-outfit", tick);
  document.addEventListener("visibilitychange", tick);
  reduce.addEventListener("change", tick);
  new MutationObserver(() => {
    if (layer.isConnected && !available()) reset();
  }).observe(body, { attributes: true, attributeFilter: ["class"] });

  window.setInterval(() => {
    if (!available() || held || trip || document.hidden || !document.hasFocus()) return;
    const now = performance.now();
    if (now >= nextWalk && !reduce.matches && enabled() && gitReaction() === "rest"
        && !document.querySelector(".scrim.on, .graph-stale, .ref-pop, .term-drawer.on")
        && !document.activeElement?.matches("input,textarea,[contenteditable=true]")) {
      explore(false);
    } else if (!layer.isConnected && now-lastInput>45000 && !reduce.matches) nap(true);
  }, 2000);
}
