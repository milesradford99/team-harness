// Payment service (a small demo): records how much each order was charged. Standard library only.
package main

import (
	"log"
	"net/http"
	"os"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	log.Printf("payment-service listening on port %s", port)
	log.Fatal(http.ListenAndServe("127.0.0.1:"+port, NewServer()))
}
