package commands

import (
	"context"
	"fmt"
	"os/exec"
	"os/signal"
	"syscall"
	"time"

	"github.com/lyweze/femin-xd-lol/backend/cmd"
	"github.com/lyweze/femin-xd-lol/backend/internal/db"
	"github.com/lyweze/femin-xd-lol/backend/internal/di"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/usecases"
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
	for ctx.Err() == nil {
		processed, err := worker.ProcessAudio(ctx)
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
