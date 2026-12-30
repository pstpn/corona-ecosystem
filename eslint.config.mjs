import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: ['build/**', 'dist/**', '**/node_modules/**'],
  },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2024 },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      'no-implicit-coercion': ['error', { allow: ['!!'] }],
      'no-var': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },
  {
    files: ['**/*.{mjs,cjs}', 'bench/rtc-client.js'],
    languageOptions: { globals: globals.node },
  },
  {
    // These scripts also execute callbacks in browser pages.
    files: ['{bench,tests,scripts}/*.cjs', 'bench/rtc-client.js', 'desktop/bridge.cjs'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['entry/*.js'],
    languageOptions: { sourceType: 'script', globals: globals.browser },
  },
  {
    files: ['web/sw.js', 'web/speech/worker.js'],
    languageOptions: { sourceType: 'script', globals: globals.serviceworker },
  },
];
