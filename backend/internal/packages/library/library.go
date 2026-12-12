package library

import (
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/lyweze/femin-xd-lol/backend/internal/db"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/repositories"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/http_handlers"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/repo"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/usecases"
	"github.com/samber/do"
)

func InvokeHandlers(i *do.Injector) *http_handlers.LibraryHandlers {
	return do.MustInvoke[*http_handlers.LibraryHandlers](i)
}

func Provide(i *do.Injector) {
	do.Provide(i, func(i *do.Injector) (*http_handlers.LibraryHandlers, error) {
		return NewHandlers(db.InvokeReplica(i)), nil
	})
}

func NewHandlers(pool *pgxpool.Pool) *http_handlers.LibraryHandlers {
	handler := repositories.NewRepoHandler(pool, pool, func(db repositories.DBTX) usecases.Repo {
		return repo.NewPgxRepo(db)
	})

	return http_handlers.New(usecases.New(handler))
}
