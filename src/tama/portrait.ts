import "./portrait.css";

// A Svelte action also used by the legacy sidebar. CSS hides the canvas
// for skins and serious mode, so neither loads WebGL or the mesh at boot.
export function portrait(canvas: HTMLCanvasElement) {
  let angle = -8;
  let origin = 0;
  let frame = 0;
  let visible = false;
  let pointer: number | null = null;

  async function paint() {
    try {
      const render = await (await import("./renderer")).renderer();
      if (!visible) return;
      if (!render(canvas, angle)) throw new Error("Tama context lost");
      if (!canvas.dataset.ready) {
        canvas.dataset.ready = "true";
        canvas.tabIndex = 0;
      }
      canvas.setAttribute("aria-valuenow", String(angle));
    } catch {
      // The static Blender render remains visible without GPU support.
      observer.disconnect();
      canvas.removeAttribute("data-ready");
      canvas.setAttribute("role", "img");
      canvas.removeAttribute("aria-valuemin");
      canvas.removeAttribute("aria-valuemax");
      canvas.removeAttribute("aria-valuenow");
      canvas.tabIndex = -1;
    }
  }
  function turn(next: number) {
    const value = Math.round(((next % 360) + 540) % 360 - 180);
    if (angle === value) return;
    angle = value;
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; void paint(); });
  }
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible && !canvas.dataset.ready) void paint();
  });
  observer.observe(canvas);

  canvas.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0 || !canvas.dataset.ready) return;
    pointer = e.pointerId;
    origin = angle - e.clientX;
    canvas.setPointerCapture(pointer);
  };
  canvas.onpointermove = e => { if (e.pointerId === pointer) turn(origin + e.clientX); };
  canvas.onlostpointercapture = () => { pointer = null; };
  canvas.ondblclick = () => turn(-8);
  canvas.onkeydown = e => {
    const step = { ArrowLeft: -10, ArrowRight: 10, ArrowUp: 10, ArrowDown: -10 }[e.key];
    if (e.altKey || e.metaKey || e.ctrlKey || (step == null && e.key !== "Home")) return;
    e.preventDefault();
    e.stopPropagation();
    turn(step == null ? -8 : angle + step);
  };
  return {
    destroy() {
      visible = false;
      observer.disconnect();
      cancelAnimationFrame(frame);
      canvas.onpointerdown = canvas.onpointermove = canvas.onlostpointercapture = null;
      canvas.ondblclick = canvas.onkeydown = null;
    },
  };
}
