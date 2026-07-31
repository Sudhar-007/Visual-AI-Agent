import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.js'],
    environment: 'node',
    // Integration tests talk to Postgres over the network.
    testTimeout: 20_000,
    hookTimeout: 30_000,
    // Each file gets its own module registry, so the pg pool and the provider
    // circuit breaker cannot leak state between suites.
    isolate: true,
    // Integration suites share one database, and the analysis worker claims the
    // oldest pending frame across *all* devices by design — one worker serves
    // every enrolled browser. Running files in parallel would let one suite
    // claim another's frames.
    fileParallelism: false,
    reporters: 'verbose',
  },
});
