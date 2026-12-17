# Contributing

## Running the Tests

The unit tests use Vitest, with small test doubles for `vscode` and `vscode-languageclient` in `test/doubles/`. From the repository root:

```bash
pnpm --filter @agentscript/vscode test
pnpm --filter @agentscript/vscode test:coverage # writes coverage/lcov.info
```

The root `pnpm test` and `pnpm test:coverage` also run them.

## Smoke Test

`pnpm run prepackage` ends with a smoke test of the staged language server. It starts `staging/dist/server.mjs` from a temp directory with no `node_modules`, opens a sample `.agent` file with a deliberate error, and fails if the diagnostic for that error doesn't come back within 30 seconds. To rerun it on its own after staging, run `pnpm run smoke`.
