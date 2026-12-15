import http from "node:http";
import { readFile, realpath } from "node:fs/promises";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  host: { type: "string", default: "127.0.0.1" },
  port: { type: "string", default: "4173" },
} });
const root = await realpath(dirname(fileURLToPath(new URL("../index.html", import.meta.url))));
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".md": "text/plain; charset=utf-8",
};
const publicFiles = new Set(["index.html", "sw.js", "robots.txt", "sitemap.xml"]);
function isPublic(path) {
  const [directory] = path.split("/");
  return !path.includes("\\") && !path.split("/").some((part) => part.startsWith(".")) &&
    (publicFiles.has(path) || ["src", "docs"].includes(directory));
}

http.createServer(async (req, res) => {
  try {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD" }).end();
      return;
    }
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const path = pathname.slice(1) + (pathname.endsWith("/") ? "index.html" : "");
    if (!isPublic(path)) {
      res.writeHead(404).end("Not found");
      return;
    }
    const target = await realpath(resolve(root, path));
    if (!isPublic(relative(root, target).split(sep).join("/"))) {
      res.writeHead(404).end("Not found");
      return;
    }
    const content = await readFile(target);
    res.writeHead(200, {
      "content-type": types[extname(target)] || "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    }).end(req.method === "HEAD" ? undefined : content);
  } catch {
    res.writeHead(404).end("Not found");
  }
}).listen(Number(values.port), values.host, () => {
  const host = values.host.includes(":") ? `[${values.host}]` : values.host;
  console.log(`PatchScope ready at http://${host}:${values.port}/`);
});
