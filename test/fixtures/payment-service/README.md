# payment-service

Payment service (a small demo):

- `POST /payments` charges an order, with the body `{"orderId": "ORD-0001", "amount": …}`. An order is charged only once.
- `GET /payments/<order ID>` returns how much was charged.

```
go test ./...   # run the tests
go run .        # serve on port 8080; set PORT to change it
```
