import { readdirSync, statSync, watch } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

const debounceDelay = 200;

export const isGitPath = (path) => path.split(/[\\/]/).includes(".git");

// Calls review() now and after each burst of file changes under root, never
// twice at the same time. Resolves only when the watcher fails.
export function watchRepository(root, review) {
  return new Promise((_, reject) => {
    let timer;
    let running = false;
    let changed = false;
    const watchers = new Map();
    const watcherIdentities = new Map();
    let failed = false;
    let poller;
    function fail(error) {
      if (failed) return;
      failed = true;
      clearTimeout(timer);
      clearInterval(poller);
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
      watcherIdentities.clear();
      reject(error);
    }
    function snapshot(directory, files = new Map()) {
      let entries;
      try { entries = readdirSync(directory, { withFileTypes: true }); }
      catch { return files; }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name === ".git") continue;
        const path = join(directory, entry.name);
        try {
          const info = statSync(path);
          files.set(relative(root, path), `${info.mtimeMs}:${info.size}:${info.mode}`);
          if (entry.isDirectory()) snapshot(path, files);
        } catch {
          // Files can disappear between readdir and stat during normal edits.
        }
      }
      return files;
    }
    function startPolling() {
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
      watcherIdentities.clear();
      let previous = snapshot(root);
      poller = setInterval(() => {
        const current = snapshot(root);
        if (current.size !== previous.size || [...current].some(([path, value]) => previous.get(path) !== value)) {
          previous = current;
          clearTimeout(timer);
          timer = setTimeout(() => run().catch(fail), debounceDelay);
        }
      }, 300);
    }
    function isWithin(directory, candidate) {
      const path = relative(directory, candidate);
      return path === "" || (path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path));
    }
    function closeWatchersUnder(directory) {
      for (const [path, watcher] of watchers) {
        if (!isWithin(directory, path)) continue;
        watcher.close();
        watchers.delete(path);
        watcherIdentities.delete(path);
      }
    }
    function watchDirectory(directory) {
      if (isGitPath(relative(root, directory))) return;
      let info;
      try {
        info = statSync(directory, { bigint: true });
        if (!info.isDirectory()) {
          closeWatchersUnder(directory);
          return;
        }
      } catch {
        // A rename event can mean deletion. Drop watchers for the removed
        // directory so a later directory created at the same path is watched.
        closeWatchersUnder(directory);
        return;
      }
      const identity = info.dev + ":" + info.ino;
      if (watchers.has(directory)) {
        if (watcherIdentities.get(directory) === identity) return;
        closeWatchersUnder(directory);
      }
      let watcher;
      try {
        watcher = watch(directory, (event, filename) => {
          const changedPath = filename === null
            ? null
            : join(directory, filename.toString());
          const relativePath = changedPath === null ? null : relative(root, changedPath);
          if (relativePath !== null && isGitPath(relativePath)) return;

          // Linux does not support fs.watch({ recursive: true }). Watch each
          // directory instead and attach a watcher when a new directory appears.
          if (event === "rename" && changedPath !== null) {
            watchDirectory(changedPath);
            try {
              const entries = readdirSync(changedPath, { withFileTypes: true });
              for (const entry of entries) {
                if (entry.isDirectory() && entry.name !== ".git")
                  watchDirectory(join(changedPath, entry.name));
              }
            } catch {
              // A rename event also reports deletions; stale watchers were
              // removed by watchDirectory above.
            }
          }
          clearTimeout(timer);
          timer = setTimeout(() => run().catch(fail), debounceDelay);
        });
      } catch (error) {
        throw error;
      }
      watchers.set(directory, watcher);
      watcherIdentities.set(directory, identity);
      watcher.on("error", (error) => {
        if (error.code === "ENOSPC" || error.code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") startPolling();
        else fail(error);
      });
      let entries;
      try {
        entries = readdirSync(directory, { withFileTypes: true });
      } catch {
        closeWatchersUnder(directory);
        return;
      }
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name !== ".git")
          watchDirectory(join(directory, entry.name));
      }
    }
    async function run() {
      if (running) {
        changed = true;
        return;
      }
      running = true;
      do {
        changed = false;
        await review();
      } while (changed);
      running = false;
    }
    // Watch before the first review, so that no change is missed in between.
    try {
      watchDirectory(root);
    } catch (error) {
      if (error.code === "ENOSPC" || error.code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") startPolling();
      else fail(error);
    }
    run().catch(reject);
  });
}
