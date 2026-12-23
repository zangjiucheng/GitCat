// Reactive Tama portrait accessor. `bridge.TAMA_IMG` is a plain JS binding
// reassigned by legacy/main.ts on winter theme or skin changes, so Svelte
// templates reading `bridge.TAMA_IMG.xxx` directly freeze on whichever outfit
// was active when the modal first mounted. Bumping `rev` on `tama-outfit`
// makes every `<img src={tamaImg("happy")}>` update live.
import * as bridge from "../legacy/bridge";

let rev = $state(0);
if (typeof window !== "undefined") {
  window.addEventListener("tama-outfit", () => {
    rev++;
  });
}

export function tamaImg(pose: string): string {
  void rev;
  if (typeof bridge.tamaPose === "function") return (bridge.tamaPose as (k: string) => string)(pose) ?? "";
  return (bridge.TAMA_IMG as Record<string, string> | undefined)?.[pose] ?? "";
}
