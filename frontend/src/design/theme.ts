// Light, dark or the device's choice. The choice is kept in localStorage
// and shown as data-theme on <html>, which src/design/tokens.css reads.

export type ThemeChoice = "auto" | "light" | "dark";

export const THEME_CHOICES: readonly ThemeChoice[] = ["auto", "light", "dark"];

export const THEME_LABELS: Record<ThemeChoice, string> = {
  auto: "Som enheten",
  light: "Ljust",
  dark: "Mörkt",
};

const STORAGE_KEY = "theme";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function readTheme(store: Store | undefined = globalThis.localStorage): ThemeChoice {
  const saved = store?.getItem(STORAGE_KEY);
  return saved === "light" || saved === "dark" ? saved : "auto";
}

/** Saves the choice and applies it to `root` (<html>). */
export function applyTheme(
  choice: ThemeChoice,
  root: Pick<HTMLElement, "dataset"> | undefined = globalThis.document?.documentElement,
  store: Store | undefined = globalThis.localStorage,
): void {
  if (choice === "auto") {
    store?.removeItem(STORAGE_KEY);
    if (root) delete root.dataset.theme;
  } else {
    store?.setItem(STORAGE_KEY, choice);
    if (root) root.dataset.theme = choice;
  }
}

/** The choice after `choice`, for a button that steps through them. */
export function nextTheme(choice: ThemeChoice): ThemeChoice {
  return THEME_CHOICES[(THEME_CHOICES.indexOf(choice) + 1) % THEME_CHOICES.length] ?? "auto";
}
