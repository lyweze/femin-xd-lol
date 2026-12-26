package debugserver

import (
	"context"
	_ "embed"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"go.uber.org/zap"
)

//go:embed business.sql
var businessSQL string

// Isolate expensive aggregates from operational scrapes. Drop the entire
// sample on failure so a broken query cannot masquerade as an empty catalog.
func business(pool *pgxpool.Pool) http.Handler {
	busy := make(chan struct{}, 1)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case busy <- struct{}{}:
			defer func() { <-busy }()
		default:
			http.Error(w, "busy", http.StatusServiceUnavailable)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		rows, err := pool.Query(ctx, businessSQL)
		var values map[string]any
		if err == nil {
			values, err = pgx.CollectExactlyOneRow(rows, pgx.RowToMap)
		}
		if err != nil {
			zap.L().Error("business metrics query", zap.Error(err))
			http.Error(w, "snapshot unavailable", http.StatusServiceUnavailable)
			return
		}
		registry := prometheus.NewRegistry()
		for key, value := range values {
			n, ok := value.(int64)
			if !ok {
				http.Error(w, "unexpected metric type", http.StatusInternalServerError)
				return
			}
			g := prometheus.NewGauge(prometheus.GaugeOpts{Name: "femin_" + key, Help: "PostgreSQL snapshot: " + key})
			g.Set(float64(n))
			registry.MustRegister(g)
		}
		promhttp.HandlerFor(registry, promhttp.HandlerOpts{}).ServeHTTP(w, r)
	})
}

func metrics(args *NewArgs) http.Handler {
	reg := prometheus.NewRegistry()
	for name, check := range args.HealthChecks {
		reg.MustRegister(prometheus.NewGaugeFunc(prometheus.GaugeOpts{Name: "femin_dependency_up", Help: "Most recent probe succeeded.", ConstLabels: prometheus.Labels{"dependency": name}}, func() float64 {
			ctx, cancel := context.WithTimeout(context.Background(), readyTimeout)
			defer cancel()
			if check(ctx) != nil {
				return 0
			}
			return 1
		}))
	}
	for name, pool := range args.Pools {
		labels := prometheus.Labels{"pool": name}
		for key, get := range map[string]func(*pgxpool.Stat) int32{
			"acquired": (*pgxpool.Stat).AcquiredConns, "idle": (*pgxpool.Stat).IdleConns, "max": (*pgxpool.Stat).MaxConns,
		} {
			reg.MustRegister(prometheus.NewGaugeFunc(prometheus.GaugeOpts{Name: "femin_pool_" + key, Help: "PostgreSQL pool connections: " + key, ConstLabels: labels}, func() float64 { return float64(get(pool.Stat())) }))
		}
		for key, get := range map[string]func(*pgxpool.Stat) int64{
			"acquires": (*pgxpool.Stat).AcquireCount, "empty_acquires": (*pgxpool.Stat).EmptyAcquireCount, "canceled": (*pgxpool.Stat).CanceledAcquireCount,
		} {
			reg.MustRegister(prometheus.NewCounterFunc(prometheus.CounterOpts{Name: "femin_pool_" + key + "_total", Help: "Pool operations: " + key, ConstLabels: labels}, func() float64 { return float64(get(pool.Stat())) }))
		}
	}
	return promhttp.HandlerFor(prometheus.Gatherers{prometheus.DefaultGatherer, reg}, promhttp.HandlerOpts{MaxRequestsInFlight: 2})
}
