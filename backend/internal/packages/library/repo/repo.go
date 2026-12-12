package repo

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/repositories"
)

// VisibleTrack применяется к tracks t JOIN albums a ON a.id = t.album_id.
// Дата публикации проверяется и при обращении по ID, включая стриминг.
const (
	visibleAlbum = "a.deleted_at IS NULL AND a.published_at <= now()"
	readyTrack   = "t.deleted_at IS NULL AND t.status = 'ready'"
	VisibleTrack = readyTrack + " AND " + visibleAlbum
)

type PgxRepo struct {
	db repositories.DBTX
}

func NewPgxRepo(db repositories.DBTX) *PgxRepo {
	return &PgxRepo{db: db}
}

func selectRows[T any](ctx context.Context, db repositories.DBTX, query string, args pgx.NamedArgs) ([]T, error) {
	rows, err := db.Query(ctx, query, args)
	if err != nil {
		return nil, fmt.Errorf("query player catalog: %w", err)
	}

	items, err := pgx.CollectRows(rows, pgx.RowToStructByName[T])
	if err != nil {
		return nil, fmt.Errorf("read player catalog: %w", err)
	}

	return items, nil
}
