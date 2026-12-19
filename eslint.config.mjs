import { readdirSync } from 'node:fs';
import eslintPluginAstro from 'eslint-plugin-astro';
import tseslint from 'typescript-eslint';

const targets = readdirSync(`${import.meta.dirname}/targets`, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

export default [
  {
    ignores: ['node_modules/**', 'dist/**', '.astro/**'],
  },
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        window: 'readonly',
        document: 'readonly',
        console: 'readonly',
      },
    },
  },
  ...eslintPluginAstro.configs.recommended,
  {
    files: ['**/*.astro'],
    languageOptions: {
      parser: eslintPluginAstro.parser,
      parserOptions: {
        parser: '@typescript-eslint/parser',
        extraFileExtensions: ['.astro'],
      },
    },
  },
  // Type-aware rules for every target's sources. `no-misused-promises` on
  // conditionals is the one that matters: a check that became async
  // (`if (!isAllowed(request))`) is a Promise, which is always truthy, and
  // TypeScript accepts it, so the check silently passes everything. A type
  // error at the call site is the only durable guard against a dependency's
  // sync→async change.
  {
    files: ['targets/*/src/**/*.ts', 'targets/*/src/**/*.tsx'],
    plugins: { '@typescript-eslint': tseslint.plugin },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-misused-promises': ['error', { checksConditionals: true, checksVoidReturn: false }],
      '@typescript-eslint/await-thenable': 'error',
    },
  },
  // WHY: each target's tests (and stories) live in tsconfig.test.json, which
  // the solution tsconfig.json does not reference. The project service's
  // tsserver-style walk only finds tsconfig.json, so `*.test.ts(x)` under
  // src/ report "not found by the project service". Point them at the test
  // projects explicitly rather than widening the build tsconfig includes.
  // Bun-run tests (`*.bun.test.ts(x)`) are excluded from tsconfig.test.json
  // (it carries Vitest globals) and typed by a `tsconfig.<name>-test.json`
  // program of their own, so those programs are listed too.
  // One block per target: typescript-eslint builds every listed program until
  // one holds the file, so with one cross-target list a `*.bun.test.tsx` also
  // loaded every other target's test program. That pushed one target's lint
  // to 3.3 GB RSS, and a busy CI host SIGKILLed it.
  ...targets.map((target) => ({
    files: [
      `targets/${target}/src/**/*.test.ts`,
      `targets/${target}/src/**/*.test.tsx`,
      `targets/${target}/src/**/*.spec.ts`,
      `targets/${target}/src/**/*.spec.tsx`,
      `targets/${target}/src/**/*.stories.tsx`,
    ],
    plugins: { '@typescript-eslint': tseslint.plugin },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: false,
        project: [`targets/${target}/tsconfig.test.json`, `targets/${target}/tsconfig.*-test.json`],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-misused-promises': ['error', { checksConditionals: true, checksVoidReturn: false }],
      '@typescript-eslint/await-thenable': 'error',
    },
  })),
];
