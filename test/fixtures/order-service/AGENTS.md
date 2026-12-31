# Conventions for order-service

- TypeScript. Node 22.18 or later runs the `.ts` files directly. There are no third-party dependencies, so no `npm install`.
- Pagination is in `listOrders` in `src/orders.ts`; the HTTP entry point is `src/server.ts`. Page numbers start at 1.
- Charging is in `src/payment.ts`, which calls payment-service, a separate repository.
- When you change logic, add a test. Commit only when `npm test` passes.
- Commit messages say what changed and why. Name a bug fix branch `fix/<short description>`.
