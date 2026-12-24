import { watch } from "node:fs";

const debounceDelay = 200;

export const isGitPath = (path) => path.split(/[\\/]/).includes(".git");

// Calls review() now and after each burst of file changes under root, never
// twice at the same time. Resolves only when the watcher fails.
export function watchRepository(root, review) {
  return new Promise((_, reject) => {
    let timer;
    let running = false;
    let changed = false;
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
    watch(root, { recursive: true }, (event, path) => {
      // A null path means that the platform did not say what changed.
      if (path !== null && isGitPath(path)) return;
      clearTimeout(timer);
      timer = setTimeout(() => run().catch(reject), debounceDelay);
    }).on("error", reject);
    run().catch(reject);
  });
}
