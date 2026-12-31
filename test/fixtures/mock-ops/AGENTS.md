# Conventions for mock-ops

- TypeScript. Node 22.18 or later runs the `.ts` files directly. There are no third-party dependencies.
- The API is in `src/app.ts`; the demo data is in `src/data.ts`.
- `access.json` connects it to Team Harness. When you change the API, update it too.
- When you change logic, add a test. Commit only when `npm test` passes.
