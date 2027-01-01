export const DEFAULT_APP_VERSION = "2.0.1-rc.2";

const rawEnvVersion =
  typeof import.meta !== "undefined" && import.meta.env?.VITE_APP_VERSION
    ? String(import.meta.env.VITE_APP_VERSION).trim().replace(/^v/i, "")
    : "";

export const APP_VERSION = rawEnvVersion || DEFAULT_APP_VERSION;
export const APP_VERSION_LABEL = `v${APP_VERSION}`;
export const APP_RELEASE_EDITION = "Enterprise Hospital Suite";
