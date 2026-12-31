# order-service

Order service (a small demo):

- `GET /orders?page=1&pageSize=20` lists orders in pages, newest first.
- `POST /orders/<order ID>/pay` charges an order through the payment service. `PAYMENT_URL` sets its address.

```
npm test        # run the tests
npm start       # serve on port 3000
```
