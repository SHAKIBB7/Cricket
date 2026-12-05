import { defineConfig, configDefaults } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./src/__tests__/setup.ts'],
    // Firestore emulator rules tests live outside the app suite —
    // they need Java + the firebase emulator (see rules-tests/README.md).
    exclude: [...configDefaults.exclude, 'rules-tests/**'],
    // Wave P (audit #28): coverage gate for src/domain ONLY,
    // measured 2026-12-05 at lines 93.72 / statements 93.72 /
    // functions 96.42 / branches 84.51 — thresholds sit just below
    // the measured values so the gate is honest, not aspirational.
    // Coverage is opt-in (`npm run test:coverage`); the default
    // `npm test` path never collects it, and CI is unchanged.
    coverage: {
      provider: 'v8',
      enabled: false,
      include: ['src/domain/**'],
      reporter: ['text-summary'],
      thresholds: {
        lines: 93,
        statements: 93,
        functions: 95,
        branches: 83,
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
