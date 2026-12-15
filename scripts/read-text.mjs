import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";

export async function readText(stream, limit, label) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw new Error(`${label} exceeds ${limit.toLocaleString("en-US")} bytes.`);
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function readTextFile(path, limit, label) {
  const file = await stat(path);
  if (!file.isFile()) throw new Error(`${label} must be a regular file.`);
  if (file.size > limit) throw new Error(`${label} exceeds ${limit.toLocaleString("en-US")} bytes.`);
  return readText(createReadStream(path), limit, label);
}
