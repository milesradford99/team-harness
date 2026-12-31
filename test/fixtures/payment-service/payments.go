package main

import (
	"encoding/json"
	"log"
	"net/http"
	"sync"
)

// ChargeRequest is a request to charge an order.
type ChargeRequest struct {
	OrderID string `json:"orderId"`
	// In cents
	Amount int64 `json:"amount"`
}

// Payment is a completed charge.
type Payment struct {
	OrderID     string `json:"orderId"`
	AmountCents int64  `json:"amountCents"`
	Status      string `json:"status"`
}

// Server keeps payments in memory.
type Server struct {
	mu       sync.Mutex
	payments map[string]Payment
}

// NewServer returns the HTTP handler: POST /payments charges, GET /payments/<order ID> looks up a payment.
func NewServer() http.Handler {
	s := &Server{payments: map[string]Payment{}}
	mux := http.NewServeMux()
	mux.HandleFunc("/payments", s.charge)
	mux.HandleFunc("/payments/", s.get)
	return mux
}

func (s *Server) charge(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req ChargeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		log.Printf("ERROR invalid request: %v", err)
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	if req.OrderID == "" || req.Amount <= 0 {
		http.Error(w, "orderId and a positive amount are required", http.StatusBadRequest)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	// An order is charged only once.
	p, ok := s.payments[req.OrderID]
	if !ok {
		p = Payment{OrderID: req.OrderID, AmountCents: req.Amount, Status: "paid"}
		s.payments[req.OrderID] = p
		log.Printf("INFO charged order=%s amountCents=%d", p.OrderID, p.AmountCents)
	}
	writeJSON(w, p)
}

func (s *Server) get(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.payments[r.URL.Path[len("/payments/"):]]
	if !ok {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	writeJSON(w, p)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("ERROR write response: %v", err)
	}
}
