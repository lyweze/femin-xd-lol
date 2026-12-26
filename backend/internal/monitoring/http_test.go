package monitoring

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/prometheus/client_golang/prometheus/promhttp"
	"github.com/stretchr/testify/require"
)

func TestHTTPMetrics(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /tracks/{id}", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write([]byte("mp3"))
	})
	handler := HTTP(mux)
	for path, status := range map[string]int{"/tracks/private-id?key=private-value": 206, "/private-path": 404} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		require.Equal(t, status, w.Code)
		if status == 206 {
			require.Equal(t, "mp3", w.Body.String())
		}
	}
	w := httptest.NewRecorder()
	promhttp.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	data := w.Body.String()
	require.NotContains(t, data, "private-")
	require.Contains(t, data, `femin_http_requests_total{code="206",route="GET /tracks/{id}"}`)
	require.Contains(t, data, `femin_http_requests_total{code="404",route="unmatched"}`)
	require.Contains(t, data, `femin_http_response_bytes_total{route="GET /tracks/{id}"}`)
	require.Contains(t, data, "femin_http_in_flight 0\n")
}
