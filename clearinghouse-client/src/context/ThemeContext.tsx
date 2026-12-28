import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

export type NchicTheme = "sovereign-light" | "sovereign-dark";

const STORAGE_KEY = "nchic_theme";

type ThemeContextValue = {
  theme: NchicTheme;
  isLight: boolean;
  setTheme: (next: NchicTheme) => void;
  toggleTheme: () => void;
};

const DEFAULT_CONTEXT: ThemeContextValue = {
  theme: "sovereign-light",
  isLight: true,
  setTheme: () => {},
  toggleTheme: () => {},
};

const ThemeContext = createContext<ThemeContextValue>(DEFAULT_CONTEXT);

function readStoredTheme(): NchicTheme {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "sovereign-dark" || saved === "sovereign-light") {
      return saved;
    }
  } catch {
    // Ignore storage errors (private browsing / restricted sandboxes)
  }
  return "sovereign-light";
}

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [theme, setThemeState] = useState<NchicTheme>(() => readStoredTheme());

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  const setTheme = useCallback((next: NchicTheme) => {
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((current) =>
      current === "sovereign-light" ? "sovereign-dark" : "sovereign-light",
    );
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      isLight: theme === "sovereign-light",
      setTheme,
      toggleTheme,
    }),
    [theme, setTheme, toggleTheme],
  );

  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
};

export function useNchicTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
