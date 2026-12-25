# Changelog

## Unreleased

- Pinned CI and generated PR workflows. Restricted token-bearing requests to the GitHub.com API.
- Hardened UTF-8, path, policy, cache and report handling. Added per-line and path limits.
- Made clearing a review cancel pending imports and discard derived UI content.
- Stopped `destructive-sql` from flagging the `truncate` CSS class and prose. A lowercase `truncate` without `TABLE` is now checked only in `.sql` files.
