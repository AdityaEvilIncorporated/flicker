import { globSync } from 'node:fs';
import { dirname } from 'node:path';
import js from '@eslint/js';
import hooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const typedDirs = [
  ...new Set(
    globSync('{apps,docks,packages}/*/tsconfig*.json', { cwd: import.meta.dirname })
      .map((file) => dirname(file))
      .filter((dir) => dir !== 'packages/config'),
  ),
].sort();

export default tseslint.config(
  {
    ignores: [
      'tmp/**',
      '.wrangler/**',
      '**/dist/**',
      '**/node_modules/**',
      'tools/manifest-lint/__fixtures__/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  { files: ['**/*.mjs'], languageOptions: { globals: globals.node } },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': hooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error' },
  },
  ...typedDirs.map((dir) => ({
    // A call to another dock, or a query, that nobody waits for may not be saved (T-064).
    // One config per package keeps each TypeScript program small so linting scales with the docks.
    files: [`${dir}/**/*.{ts,tsx}`],
    languageOptions: {
      parserOptions: {
        project: [`${dir}/tsconfig*.json`],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    // Drizzle's queries are thenables, and never run unless someone waits for them.
    rules: { '@typescript-eslint/no-floating-promises': ['error', { checkThenables: true }] },
  })),
  {
    // Proven code, kept as it was written (packages/money/README.md).
    files: ['packages/money/src/carried/**'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
  // A dock may never import another dock (Rule 2). AST check in tools/manifest-lint also catches relative paths.
  {
    files: ['docks/**/*.{ts,tsx,mts,cts,js,mjs,cjs,jsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@flicker/dock-*', '!@flicker/dock-sdk', '!@flicker/dock-sdk/*'],
              message: 'A dock must never import another dock (Rule 2).',
            },
            {
              group: ['**/docks/**'],
              message: 'A dock must never import another dock by path (Rule 2).',
            },
          ],
        },
      ],
    },
  },
  // Raw console output can leak what people typed (L-039). Use the safe logger from T-005.
  { files: ['{apps,packages,docks}/**/*.{ts,tsx}'], rules: { 'no-console': 'error' } },
);
