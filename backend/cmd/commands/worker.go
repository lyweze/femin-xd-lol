package commands

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os/exec"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/lyweze/femin-xd-lol/backend/cmd"
	"github.com/lyweze/femin-xd-lol/backend/internal/db"
	"github.com/lyweze/femin-xd-lol/backend/internal/debugserver"
	"github.com/lyweze/femin-xd-lol/backend/internal/di"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/usecases"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/samber/do"
	"github.com/spf13/cobra"
	"go.uber.org/zap"
)

func init() { //nolint:gochecknoinits
	cmd.RootCMD.AddCommand(&cobra.Command{Use: "worker", RunE: runWorker})
}

func runWorker(command *cobra.Command, _ []string) error {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		return fmt.Errorf("worker requires ffmpeg: %w", err)
	}
	ctx, cancel := signal.NotifyContext(command.Context(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	i := do.New()
	di.Provide(i)
	db.ProvideServe(i)
	catalog.Provide(i)
	logger := di.InvokeLogger(i)
	defer di.Shutdown(i, context.Background())
	worker := do.MustInvoke[*usecases.CatalogUsecases](i)
	jobs := prometheus.NewHistogramVec(prometheus.HistogramOpts{Name: "femin_audio_job_seconds", Help: "Audio processing attempt duration.", Buckets: []float64{.1, .5, 1, 2, 5, 10, 30, 60, 120, 300, 600, 900}}, []string{"result"})
	failures := prometheus.NewCounter(prometheus.CounterOpts{Name: "femin_audio_claim_errors_total", Help: "Failed queue polls."})
	prometheus.MustRegister(jobs, failures)
	defer prometheus.Unregister(jobs)
	defer prometheus.Unregister(failures)
	for _, result := range []string{"ok", "error"} {
		jobs.WithLabelValues(result)
	}
	pool := db.InvokeMaster(i)
	server := debugserver.New(&debugserver.NewArgs{Port: di.InvokeConfig(i).WorkerDebugPort, Pools: map[string]*pgxpool.Pool{"master": pool}, HealthChecks: map[string]debugserver.HealthChecker{"postgres": pool.Ping}})
	defer server.Shutdown()
	go func() {
		if err := server.Serve(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("worker debug server", zap.Error(err))
		}
	}()
	for ctx.Err() == nil {
		start := time.Now()
		processed, err := worker.ProcessAudio(ctx)
		if processed {
			result := "ok"
			if err != nil {
				result = "error"
			}
			jobs.WithLabelValues(result).Observe(time.Since(start).Seconds())
		} else if err != nil {
			failures.Inc()
		}
		if err != nil {
			logger.Error("process audio", zap.Error(err))
		}
		if processed && err == nil {
			continue
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(time.Second):
		}
	}
	return nil
}
