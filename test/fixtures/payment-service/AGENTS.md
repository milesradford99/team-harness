# Conventions for payment-service

- Go, standard library only. Nothing to download.
- The API is in `payments.go`. Its caller is order-service, a separate repository.
- When you change logic, add a test. Commit only when `go test ./...` passes, and run `gofmt -w .` first.
- Commit messages say what changed and why. Name a bug fix branch `fix/<short description>`.
