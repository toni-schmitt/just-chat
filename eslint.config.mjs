import js from '@eslint/js';
import eslintComments from '@eslint-community/eslint-plugin-eslint-comments';
import prettierConfig from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['dist/**', '.tsbuild/**', '.local/**', 'release/**', 'node_modules/**', 'design/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      '@eslint-community/eslint-comments': eslintComments,
    },
    rules: {
      '@eslint-community/eslint-comments/no-use': ['error', { allow: [] }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-expect-error': true,
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-check': false,
        },
      ],
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
    },
  },
  {
    files: ['src/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:*'],
              message: 'src/shared must stay runtime-agnostic (no node:* imports).',
            },
            {
              group: ['electron'],
              message: 'src/shared must stay runtime-agnostic (no electron imports).',
            },
            {
              group: [
                '../desktop/*',
                '../preload/*',
                '../renderer/*',
                '../../test/*',
                '../../scripts/*',
              ],
              message: 'src/shared cannot import from runtime-specific layers.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/renderer/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:*'],
              message: 'src/renderer runs in Chromium and cannot import node:*.',
            },
            {
              group: ['electron'],
              message: 'src/renderer runs in Chromium and cannot import electron.',
            },
            {
              group: ['../desktop/*', '../preload/*', '../../test/*', '../../scripts/*'],
              message: 'src/renderer may only import from src/renderer and src/shared.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/desktop/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../renderer/*', '../preload/*', '../../scripts/*'],
              message: 'src/desktop cannot import from renderer, preload, or scripts.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/preload/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../desktop/*', '../renderer/*', '../../test/*', '../../scripts/*'],
              message: 'src/preload may only import from src/preload, src/shared, and electron.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['scripts/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../src/renderer/*', '../src/preload/*', '../src/desktop/*'],
              message: 'scripts must not import app runtime modules directly.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['scripts/build.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.property.name='toString']",
          message:
            'Bundle injected scripts with esbuild instead of generating code with toString().',
        },
      ],
    },
  },
  {
    // These files hand scripts to provider pages and widget frames.
    files: ['src/desktop/main.ts', 'src/desktop/widget-frames.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.property.name='toString'][arguments.length=0]",
          message:
            'Inject the script that esbuild bundled instead of the text of a function. Use String() for other values.',
        },
      ],
    },
  },
  {
    files: ['eslint.config.mjs'],
    ...tseslint.configs.disableTypeChecked,
  },
  prettierConfig,
);
