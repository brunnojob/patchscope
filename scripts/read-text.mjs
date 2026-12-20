import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export function decodeText(buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    throw new Error("Expected UTF-8 text.");
  }
}

export function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Invalid JSON response.");
  }
}

export async function readText(stream, limit, label) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    const buffer = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw new Error(`${label} exceeds ${limit.toLocaleString("en-US")} bytes.`);
    chunks.push(buffer);
  }
  return decodeText(Buffer.concat(chunks, size));
}

// Windows short names can expand without traversing a link. Check each component instead.
export async function directDirectory(path) {
  for (let dir = resolve(path); dir !== dirname(dir); dir = dirname(dir)) {
    const entry = await lstat(dir);
    if (entry.isDirectory()) continue;
    if (process.platform === "darwin" && ["/var", "/tmp", "/etc"].includes(dir) &&
        await realpath(dir) === "/private" + dir) continue;
    return false;
  }
  return true;
}

export async function readTextFile(path, limit, label) {
  if (/^(?:[a-z]:[^\\/]|[\\/]{2})|(?:^|[\\/])\.\.(?:[\\/]|$)|[\r\n\0]/i.test(path))
    throw new Error("Unsafe input path.");
  const full = resolve(path);
  const file = await lstat(full);
  if (!await directDirectory(dirname(full)))
    throw new Error("Symbolic directory links are not supported.");
  if (!file.isFile()) throw new Error(`${label} must be a regular file.`);
  if (file.size > limit) throw new Error(`${label} exceeds ${limit.toLocaleString("en-US")} bytes.`);
  return readText(createReadStream(full), limit, label);
}
