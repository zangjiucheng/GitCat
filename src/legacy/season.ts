// The Christmas easter egg's calendar, and the little it has to remember.
//
// The winter theme is temporary by design: from 10 December to 15 January Tama
// offers it and Settings lists it. Outside that window the code stays but
// nothing reaches it, and a saved "winter" reads back as the theme it replaced
// (see loadSettings()). It returns by itself the next December.
//
// Kept in its own storage key so removing the feature never touches
// gitcat.settings. Dates are the user's local calendar.

const KEY = "gitcat.winter";

interface WinterMemory {
  // The season (its December's year) whose invitation was already answered.
  answered?: string;
  // The theme to go back to when winter is switched off or the season ends.
  previous?: string;
}

/** The current season, named after its December ("2026" runs into January 2027), or null. */
export function christmasSeason(now: Date = new Date()): string | null {
  const month = now.getMonth(), day = now.getDate();
  if (month === 11 && day >= 10) return String(now.getFullYear());
  if (month === 0 && day <= 15) return String(now.getFullYear() - 1);
  return null;
}

function recall(): WinterMemory {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function remember(partial: WinterMemory): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...recall(), ...partial }));
  } catch {
    // Storage disabled: the invitation may repeat next launch, nothing worse.
  }
}

/** True once per season, until the invitation is answered either way. */
export function shouldInvite(now: Date = new Date()): boolean {
  const season = christmasSeason(now);
  return season !== null && recall().answered !== season;
}

export function answerInvite(now: Date = new Date()): void {
  const season = christmasSeason(now);
  if (season) remember({ answered: season });
}

export function rememberTheme(mode: string): void {
  if (mode !== "winter") remember({ previous: mode });
}

export function themeBeforeWinter(): "system" | "light" | "dark" {
  const p = recall().previous;
  return p === "system" || p === "light" ? p : "dark";
}
