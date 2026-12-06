import { useCallback, useEffect, useState } from "react";

export type ThemeMode = "system" | "light" | "dark";

const STORAGE_KEY = "rvc-theme";
const QUERY = "(prefers-color-scheme: dark)";

function readStored(): ThemeMode {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") return stored;
  } catch {
    /* localStorage can be unavailable in private mode */
  }
  return "system";
}

function apply(mode: ThemeMode): boolean {
  const prefersDark = window.matchMedia(QUERY).matches;
  const dark = mode === "dark" || (mode === "system" && prefersDark);
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";
  return dark;
}

/**
 * Theme follows the device by default ("system") and remembers an explicit
 * choice. The inline script in index.html applies the same value before first
 * paint, so this hook only has to keep the DOM in sync afterwards.
 */
export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(readStored);
  const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains("dark"));

  useEffect(() => {
    setIsDark(apply(mode));
  }, [mode]);

  useEffect(() => {
    const media = window.matchMedia(QUERY);
    const onChange = () => {
      if (mode === "system") setIsDark(apply("system"));
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [mode]);

  const choose = useCallback((next: ThemeMode) => {
    setMode(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* the choice still applies for this session */
    }
  }, []);

  return { mode, isDark, setMode: choose };
}
