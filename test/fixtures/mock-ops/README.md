# mock-ops

A mock operations platform (for demos): search logs, read and change feature flags, list and create releases. Every request needs a token.

```
OPS_TOKEN=demo npm start     # serve on port 9090; set TLS_CERT and TLS_KEY to use HTTPS
npm test
curl -H 'Authorization: Bearer demo' 'http://127.0.0.1:9090/services/payment-service/logs?level=error'
```

To connect it to Team Harness, replace `hosts` in `access.json` with the real address, then run `team-harness connect access.json`.
