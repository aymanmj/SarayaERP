import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider, useNchicTheme } from "./ThemeContext";

const Probe = () => {
  const { theme, isLight, toggleTheme } = useNchicTheme();
  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <span data-testid="is-light">{String(isLight)}</span>
      <button type="button" onClick={toggleTheme}>
        toggle
      </button>
    </div>
  );
};

describe("ThemeContext (NCHIC dual theme)", () => {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };

  beforeEach(() => {
    store.clear();
    Object.defineProperty(window, "localStorage", {
      value: mockStorage,
      configurable: true,
      writable: true,
    });
    document.documentElement.removeAttribute("data-theme");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("defaults to sovereign-light and persists toggle to sovereign-dark and back", () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );

    expect(screen.getByTestId("theme")).toHaveTextContent("sovereign-light");
    expect(screen.getByTestId("is-light")).toHaveTextContent("true");
    expect(document.documentElement.getAttribute("data-theme")).toBe(
      "sovereign-light",
    );

    fireEvent.click(screen.getByRole("button", { name: "toggle" }));
    expect(screen.getByTestId("theme")).toHaveTextContent("sovereign-dark");
    expect(screen.getByTestId("is-light")).toHaveTextContent("false");
    expect(document.documentElement.getAttribute("data-theme")).toBe(
      "sovereign-dark",
    );
    expect(window.localStorage.getItem("nchic_theme")).toBe("sovereign-dark");

    fireEvent.click(screen.getByRole("button", { name: "toggle" }));
    expect(screen.getByTestId("theme")).toHaveTextContent("sovereign-light");
    expect(window.localStorage.getItem("nchic_theme")).toBe("sovereign-light");
  });
});
