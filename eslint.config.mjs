import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: ['node_modules/**', 'target/**'],
  },
  js.configs.recommended,
  {
    files: ['app/**/*.{js,cjs}'],
    rules: {
      // Filename and console sanitizers intentionally match control characters.
      'no-control-regex': 'off',
    },
  },
  {
    files: ['app/main.cjs', 'app/preload.cjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'commonjs',
      globals: globals.node,
    },
  },
  {
    files: ['app/ui.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ModCatalog: 'readonly',
      },
    },
  },
  {
    files: ['app/mods.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        module: 'writable',
      },
    },
  },
  {
    files: ['eslint.config.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: globals.node,
    },
  },
];
