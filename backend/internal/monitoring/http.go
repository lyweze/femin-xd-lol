package monitoring

import (
	"net/http"
	"strconv"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
)

var (
	requests = promauto.NewCounterVec(prometheus.CounterOpts{Name: "femin_http_requests_total", Help: "Completed requests by ServeMux pattern and status."}, []string{"route", "code"})
	duration = promauto.NewHistogramVec(prometheus.HistogramOpts{Name: "femin_http_duration_seconds", Help: "Handler time including response transfer.", Buckets: []float64{.005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5, 10, 30, 60, 300}}, []string{"route"})
	sent     = promauto.NewCounterVec(prometheus.CounterOpts{Name: "femin_http_response_bytes_total", Help: "Body bytes written by handlers."}, []string{"route"})
	active   = promauto.NewGauge(prometheus.GaugeOpts{Name: "femin_http_in_flight", Help: "Requests currently executing."})
)

type response struct {
	http.ResponseWriter
	code, bytes int
}

func (w *response) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *response) WriteHeader(code int) {
	if w.code == 0 && code >= 200 {
		w.code = code
	}
	w.ResponseWriter.WriteHeader(code)
}
func (w *response) Write(p []byte) (int, error) {
	if w.code == 0 {
		w.code = http.StatusOK
	}
	n, err := w.ResponseWriter.Write(p)
	w.bytes += n
	return n, err
}

// Wrap the mux inside ClientIP, which clones the request before routing.
func HTTP(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		active.Inc()
		defer active.Dec()
		out := &response{ResponseWriter: w}
		completed := false
		defer func() {
			route := r.Pattern
			if route == "" {
				route = "unmatched"
			}
			if !completed {
				out.code = http.StatusInternalServerError
			} else if out.code == 0 {
				out.code = http.StatusOK
			}
			requests.WithLabelValues(route, strconv.Itoa(out.code)).Inc()
			duration.WithLabelValues(route).Observe(time.Since(start).Seconds())
			sent.WithLabelValues(route).Add(float64(out.bytes))
		}()
		next.ServeHTTP(out, r)
		completed = true
	})
}
