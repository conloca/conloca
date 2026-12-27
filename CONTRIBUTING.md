# Contributing to Conloca

This repository is a copy of the place where we work. Our own changes arrive here from there, often several at once.

A person decides on every change. We cannot promise when we will answer.

## Report a bug or ask a question

Open an [issue](https://github.com/conloca/conloca/issues/new/choose) and fill in the form. Write about one thing per
issue.

Everyone can read issues and pull requests. Leave out passwords, keys and private content.

## Security problems

Please do not post a security problem in an issue or a pull request. Everyone could read it before it is fixed.
[Report it privately on GitHub](https://github.com/conloca/conloca/security/advisories/new) instead. Only the
maintainers can read it there.

## Send a pull request

- For anything bigger than a small fix, open an issue first, so that you do not work for nothing.
- Change only files in `packages`, `example` or `docs`. We cannot take changes to other files from here.
- Do not change dependencies, lock files, `patches`, scripts, workflows or `CHANGELOG.md`. We do not take such changes
  from outside. If you need one, open an issue and tell us why.
- Keep it to one thing. Say what was wrong and how you checked your change. Add a test when you fix a bug.
- Write the title so that a user understands what changes.

## Check your change

The commands below run in a shell that brings every tool in the right version. It needs Nix and devenv;
[devenv's guide](https://devenv.sh/getting-started/) installs both.

```bash
# Lint, test and build everything
tooling/devenv shell -- bun nx run-many -t lint test build

# Test or build one package, by the name of its folder in `packages`
tooling/devenv shell -- bun nx run cli:test
tooling/devenv shell -- bun nx run cli:build

# Open the editor with sample components at http://localhost:3000
tooling/devenv shell -- bun nx run cms-spa:dev
```

If a command stops because `SMOO_TYPECHECK_TSC` is missing, it ran outside this shell or the shell is out of date. Start
the shell again from the newest `main`. Installing a TypeScript compiler from npm does not help.

## What happens next

1. A person looks at your change. The tests start only after that. If you push again, a person looks again.
2. We accept it, ask you to change something, or decline it.
3. An accepted pull request ends as **Merged**. It is released with the next version.

## For maintainers

- Run `tooling/devenv shell -- smoo monorepo validate` before a release. It checks the generated files, the workflows
  and the packages as npm will get them.
- Run `tooling/devenv shell -- bun nx sync` when a check says that generated files are out of date.
- `smoo.github.runsOn` in `package.json` names the machines the workflows run on. After a change there, run
  `tooling/devenv shell -- smoo monorepo update` to write the workflows again; do not edit them by hand. Releases, and
  pull requests from forks, always run on GitHub's own machines.
