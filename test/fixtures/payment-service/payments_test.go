package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func post(h http.Handler, body string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/payments", strings.NewReader(body)))
	return w
}

func TestChargeAndGet(t *testing.T) {
	s := NewServer()
	if w := post(s, `{"orderId":"ORD-0001","amount":1000}`); w.Code != http.StatusOK {
		t.Fatalf("charge returned %d: %s", w.Code, w.Body)
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/payments/ORD-0001", nil))
	if !strings.Contains(w.Body.String(), `"amountCents":1000`) {
		t.Fatalf("wrong payment found: %s", w.Body)
	}
}

func TestChargeOnce(t *testing.T) {
	s := NewServer()
	post(s, `{"orderId":"ORD-0001","amount":1000}`)
	if w := post(s, `{"orderId":"ORD-0001","amount":2000}`); !strings.Contains(w.Body.String(), `"amountCents":1000`) {
		t.Fatalf("the same order was charged twice: %s", w.Body)
	}
}

func TestRejectMissingOrder(t *testing.T) {
	if w := post(NewServer(), `{"amount":1000}`); w.Code != http.StatusBadRequest {
		t.Fatalf("a missing order ID should return 400, got %d", w.Code)
	}
}
