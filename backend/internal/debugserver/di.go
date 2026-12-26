package debugserver

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/lyweze/femin-xd-lol/backend/internal/db"
	"github.com/lyweze/femin-xd-lol/backend/internal/di"
	"github.com/lyweze/femin-xd-lol/backend/internal/valkey"
	"github.com/samber/do"
)

func InvokeDebugServer(i *do.Injector) *Server {
	return do.MustInvoke[*Server](i)
}

func Provide(i *do.Injector) {
	do.Provide(i, func(i *do.Injector) (*Server, error) {
		cfg := di.InvokeConfig(i)

		pool := db.InvokeMaster(i)
		valkeyClient := valkey.InvokeValkeyClient(i)

		return New(&NewArgs{
			Port:         cfg.DebugServerListenPort,
			Pools:        map[string]*pgxpool.Pool{"master": pool, "replica": db.InvokeReplica(i)},
			BusinessPool: db.InvokeReplica(i),
			HealthChecks: map[string]HealthChecker{
				"postgres": func(ctx context.Context) error {
					if err := pool.Ping(ctx); err != nil {
						return fmt.Errorf("failed to ping postgres: %w", err)
					}

					return nil
				},
				"valkey": func(ctx context.Context) error {
					err := valkeyClient.Do(ctx, valkeyClient.B().Ping().Build()).Error()
					if err != nil {
						return fmt.Errorf("failed to ping valkey: %w", err)
					}

					return nil
				},
			},
		}), nil
	})
}
