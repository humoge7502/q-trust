import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // The API tests start real HTTP listeners and sometimes wait on mocked
    // chain timers. A loaded developer machine (or a parallel test run) can
    // exceed Vitest's default 5 s even though the code is correct; a model
    // training run on the same box is enough to do it. Keep the test itself
    // bounded, but do not turn CPU contention into a false bug.
    testTimeout: 60_000,
    hookTimeout: 90_000,
    // Bound worker fan-out: 60+ test files each import the Fastify server;
    // unbounded forks contend for CPU (especially on 2-core CI runners and
    // loaded dev machines) and turn correct tests into import timeouts.
    maxWorkers: 4,
    // D-01 test isolation: never read/write an ambient Postgres tenant snapshot
    // from unit tests, regardless of what PG env vars exist in the shell/CI.
    // QTRUST_PG_URL is pinned to the empty string (not removed): config.ts uses
    // `process.env.QTRUST_PG_URL ?? process.env.DATABASE_URL`, and empty string
    // is non-nullish, so a shell-provided DATABASE_URL cannot leak into tests.
    env: {
      QTRUST_TENANT_PERSISTENCE: "0",
      QTRUST_PG_URL: "",
      // Importing src/server.ts must not start its standalone bootstrap: every
      // suite drives the app through Fastify's inject(), and letting each
      // worker bind 0.0.0.0:3001 makes runs fail with EADDRINUSE/process.exit
      // depending on worker scheduling.
      QTRUST_STANDALONE: "0",
    },
  },
});
