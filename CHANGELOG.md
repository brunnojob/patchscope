# Changelog

## Unreleased

- Added `hook install` and `hook uninstall` for a local pre-commit check of staged changes.
- Added pre-commit recipes for Husky, Lefthook and plain Git hooks.
- Added `--format github` and a quiet terminal output mode for CI.
- Added `--copy` to copy the Markdown report to the clipboard.
- Added `--demo` to review the built-in sample offline.
- Added `--watch` to review unstaged changes again whenever a file changes.
- Added a `world-writable` rule for `chmod 777` and `chmod a+rwx` in shell scripts, Dockerfiles and workflows.
- Pinned CI and generated PR workflows. Restricted token-bearing requests to the GitHub.com API.
- Hardened UTF-8, path, policy, cache and report handling. Added per-line and path limits.
- Made clearing a review cancel pending imports and discard derived UI content.
- Stopped `destructive-sql` from flagging the `truncate` CSS class and prose. Bare lowercase `truncate` is checked in SQL files and recognizable SQL calls and tags.
