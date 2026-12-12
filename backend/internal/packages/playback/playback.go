package playback

import (
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/lyweze/femin-xd-lol/backend/internal/db"
	"github.com/lyweze/femin-xd-lol/backend/internal/di"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/repositories"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/playback/http_handlers"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/playback/repo"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/playback/usecases"
	"github.com/samber/do"
)

func NewHandlers(master, replica *pgxpool.Pool, dir string) *http_handlers.PlaybackHandlers {
	handler := repositories.NewRepoHandler(master, replica, func(tx repositories.DBTX) usecases.Repo {
		return repo.NewPgxRepo(tx)
	})

	return http_handlers.New(usecases.New(handler), dir)
}

func Provide(i *do.Injector) {
	do.Provide(i, func(i *do.Injector) (*http_handlers.PlaybackHandlers, error) {
		return NewHandlers(db.InvokeMaster(i), db.InvokeReplica(i), di.InvokeConfig(i).AudioDir), nil
	})
}

func InvokeHandlers(i *do.Injector) *http_handlers.PlaybackHandlers {
	return do.MustInvoke[*http_handlers.PlaybackHandlers](i)
}
