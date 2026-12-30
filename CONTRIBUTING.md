# Contributing

Start with a reproducible review problem. For a bug, provide a minimal synthetic diff, expected behavior and actual behavior. Never post private code or credentials.

For a rule, describe the exact pattern, its limitations and the useful action a reviewer should take. Include one matching fixture and one counterexample. Rules should not claim to prove a change is vulnerable or safe. [Write your first rule in 10 minutes](docs/writing-a-rule.md) walks through every file a new rule touches.

Keep generated reports free of raw code and credential values. Keep local analysis offline and avoid telemetry and runtime dependencies. Limit GitHub requests to explicitly requested remote targets. Keep pull requests focused.

```sh
npm run build
npm test
npm run test:package
```

For UI changes, test examples, filtering, file selection, clearing, downloads and a narrow viewport. Document changes to the privacy model explicitly.
