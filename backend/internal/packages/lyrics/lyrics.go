package lyrics

import (
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/lyweze/femin-xd-lol/backend/internal/db"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/repositories"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/time_provider"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/lyrics/http_handlers"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/lyrics/repo"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/lyrics/usecases"
	"github.com/samber/do"
)

func NewHandlers(master, replica *pgxpool.Pool) *http_handlers.LyricsHandlers {
	return http_handlers.New(&usecases.LyricsUsecases{
		RepoHandler: repositories.NewRepoHandler(master, replica, func(dbtx repositories.DBTX) usecases.Repo {
			return repo.NewPgxRepo(dbtx)
		}),
		TimeProvider: time_provider.NewTimeProvider(),
	})
}

func InvokeHandlers(i *do.Injector) *http_handlers.LyricsHandlers {
	return do.MustInvoke[*http_handlers.LyricsHandlers](i)
}

func Provide(i *do.Injector) {
	do.Provide(i, func(i *do.Injector) (*http_handlers.LyricsHandlers, error) {
		return NewHandlers(db.InvokeMaster(i), db.InvokeReplica(i)), nil
	})
}
