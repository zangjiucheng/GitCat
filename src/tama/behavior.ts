import type { Pose } from "./renderer";

// A Git operation takes priority over a pointer gesture.
export type Reaction = "rest" | "watch" | "pet" | "wink" | "inspect" | "cheer" | "concern"
  | "greeting" | "thinking" | "working" | "sleep";
export function reactionFor(status: string): Reaction {
  switch (status) {
    case "celebrate": case "rescue": return "cheer";
    case "greeting": case "thinking": case "sleep": return status;
    case "working": case "syncing": return "working";
    case "danger": case "confused": case "warn": return "concern";
    default: return "rest";
  }
}

export function expression(state: Reaction, x: number, y: number): Pose | undefined {
  switch (state) {
    case "watch": return { lookX: x, lookY: y, tilt: -.066*x, ears: .04*y };
    case "pet": return { smile: .90, tilt: .11, ears: .16 };
    case "wink": return { wink: .90, tilt: -.09, wave: 1, ears: .092, wrist: -.22 };
    case "inspect": return { lens: 1, tilt: -.032, lookX: .071 };
    case "greeting": return { wave: 1, tilt: .036, wrist: -.16, smile: .90, ears: .055 };
    case "thinking": return { think: 1, tilt: .026, lookX: -.22, lookY: -.2, nod: -.015, ears: -.19 };
    case "working": return { blink: .16, nod: .092, lookY: .53, ears: -.058 };
    case "cheer": return { smile: .90, tilt: -.059, ears: .14 };
    case "concern": return { worry: .79, tilt: .067, lookY: -.38 };
    case "sleep": return { blink: .925, nod: .158, tilt: -.107, ears: -.168 };
    case "rest": return undefined;
  }
}

// Interpolate from the last visible pose, so an interrupt does not reset
// the arms, head or eyelids to neutral for a frame.
const channels = ["lookX","lookY","tilt","smile","wink","ears","lens","wave","worry",
  "think","blink","nod","breath","wrist","fold","cheek","turn"] as const;
export function transition(from: Pose | undefined, to: Pose | undefined, progress: number) {
  if (progress >= 1) return to;
  const t = progress * progress * (3 - 2*progress);
  const pose: Pose = {};
  for (const key of channels) {
    const a = from?.[key] ?? 0, b = to?.[key] ?? 0;
    if (a || b) pose[key] = a + (b-a)*t;
  }
  return pose;
}

// Leave long gaps for the shared breath cache. Each gesture starts and
// ends at rest. The eyes lead the turn, and the hands settle last.
function pulse(ms: number, start: number, rise: number, hold: number, fall: number) {
  const t = Math.max(0, Math.min(1, (ms-start)/rise, (start+rise+hold+fall-ms)/fall));
  return t*t*(3-2*t);
}

// Screen y increases downwards. The shader works in head space, y up.
// A soft radius keeps nearby movements precise and distant diagonals
// directional instead of flattening the entire graph into one corner.
export function gazeAt(dx: number, dy: number, height: number) {
  const r = Math.hypot(Math.max(48, height*.55), dx, dy);
  return { x: Math.round(16*dx/r)/16, y: -Math.round(16*dy/r)/16 };
}

export function idleAt(elapsed: number, variant = 0): Pose | undefined {
  const t = elapsed % 49000;
  const glance = pulse(t, 6000, 360, 780, 560);
  const peek = pulse(t, 30100, 440, 620, 620);
  if (glance || peek) {
    const side = glance ? 1 : -1;
    const start = glance ? 6000 : 30100;
    return {
      lookX: side*.62*(glance+peek),
      tilt: -side*.074*pulse(t, start+130, 460, 480, 600),
      ears: .13*pulse(t, start+60, 190, 65, 360),
    };
  }
  // A curious turn and a slow two-paw stretch alternate between rests.
  if (variant % 2 === 0) {
    const stretch = pulse(t, 21900, 1050, 820, 1170);
    if (stretch) {
      const reach = pulse(t, 22060, 1080, 560, 1020);
      return {
        wave: stretch, cheek: .91*reach, wrist: -.28*reach,
        smile: .88*reach, nod: -.105*reach, ears: -.11*stretch,
        tilt: .085*reach, turn: -7*stretch,
      };
    }
  } else {
    const turn = pulse(t, 21100, 890, 1240, 1070);
    if (turn) return {
      turn: 31*turn, lookX: .82*turn, tilt: -.08*turn,
      ears: .15*pulse(t, 21900, 180, 80, 350),
      nod: -.076*pulse(t, 21400, 740, 870, 930),
    };
  }
  const fold = pulse(t, 14100, 840, 1060, 960);
  if (fold && variant % 2) return {
    wave: .9*fold, wrist: .28*fold, turn: 9*fold,
    lookX: .83*fold, lookY: -.48*fold, nod: .083*fold, tilt: -.094*fold,
  };
  if (fold) return {
    fold, nod: .065*fold, lookY: -.44*fold,
    tilt: .052*fold, ears: -.061*fold,
  };
  const cheek = pulse(t, 40000, 870, 1240, 950);
  if (cheek) {
    const lean = pulse(t, 40550, 520, 820, 600);
    return {
      cheek, tilt: .108*lean, nod: .068*lean, ears: -.12*lean,
      blink: .91*lean,
    };
  }
}

// One short closing motion and a slightly longer opening motion.
export function blinkAt(ms: number) {
  if (ms < 0 || ms >= 200) return 0;
  return .94 * Math.min(1, ms/65, (200-ms)/105);
}


export function discovery(subject: string) {
  if (/^(fix|fixes|hotfix|bugfix)\b|^修复/i.test(subject)) return "foundFix";
  if (/^merge\b|^合并/i.test(subject)) return "foundMerge";
  if (/^(feat|add)\b|^新增/i.test(subject)) return "foundFeature";
  return "foundClue";
}

export type Point = { x: number; y: number };
export function fit(point: Point, width: number, height: number) {
  return {
    x: Math.max(0, Math.min(width-87, point.x)),
    y: Math.max(0, Math.min(height-112, point.y)),
  };
}

export function walkFrame(from: Point, to: Point, progress: number) {
  const t = Math.max(0, Math.min(1, progress));
  const dx = to.x-from.x, dy = to.y-from.y;
  const distance = Math.hypot(dx, dy);
  const u = t*t*(3-2*t);
  const stride = Math.sin(Math.PI*t)*Math.min(1, distance/45);
  const step = Math.sin(2*Math.PI*u*distance/96)*stride;
  return {
    x: from.x+dx*u, y: from.y+dy*u-Math.abs(step)*3,
    step, yaw: -8+stride*68*dx/Math.max(1,distance),
  };
}
