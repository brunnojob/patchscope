# Run PatchScope before each commit

These recipes review staged changes in a Git pre-commit hook and stop the commit
on a high or critical finding. They need Git, Node.js 22 or later and a
`package.json`. After installation the check runs offline, with no login or CI.

Install the published CLI in the repository you want to protect:

```sh
npm install --save-dev --save-exact patchscope@2.1.0
```

`--no-install` in the recipes makes npx use that copy and never download one.

## Husky

Install and set up [Husky](https://typicode.github.io/husky/):

```sh
npm install --save-dev husky
npx husky init
```

`husky init` creates `.husky/pre-commit` with `npm test` in it. Add this line, or
replace the file's content with it:

```sh
npx --no-install patchscope --staged --fail-on high
```

Commit `.husky/pre-commit` and `package.json`. Husky's `prepare` script sets up
the hook for teammates when they run `npm install`.

## Lefthook

Install [Lefthook](https://lefthook.dev/):

```sh
npm install --save-dev lefthook
```

Add this to `lefthook.yml`:

```yaml
pre-commit:
  commands:
    patchscope:
      run: npx --no-install patchscope --staged --fail-on high
```

Then turn it on:

```sh
npx lefthook install
```

## Plain Git hook

Without a hook manager, save this as `.git/hooks/pre-commit`:

```sh
#!/bin/sh
exec npx --no-install patchscope --staged --fail-on high
```

On macOS and Linux, make it executable:

```sh
chmod +x .git/hooks/pre-commit
```

Git does not commit files in `.git/hooks`, so each clone needs its own copy.

## Check that it works

Stage a file with a made-up token and try to commit it:

```sh
printf 'const token = "ghp_%s";\n' aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4 > patchscope-check.js
git add patchscope-check.js
git commit -m "Check the hook"
```

PatchScope reports `A possible credential was added` and Git stops the commit.
Remove the file afterwards:

```sh
git rm -f patchscope-check.js
```

Change `high` to `critical` to stop only on critical findings. Use
`git commit --no-verify` to skip the hook once.
