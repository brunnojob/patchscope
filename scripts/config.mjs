import { configLimit, validateConfig } from "../src/config.js";
import { readTextFile } from "./read-text.mjs";

export const configName = ".patchscoperc.json";
export { configLimit };

export function parseConfig(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Configuration contains invalid JSON.");
  }
  return validateConfig(value);
}

export async function loadConfig(path, { optional = false } = {}) {
  if (!path) return validateConfig();
  try {
    return parseConfig(await readTextFile(path, configLimit, "Configuration"));
  } catch (error) {
    if (optional && error.code === "ENOENT") return validateConfig();
    throw error;
  }
}
