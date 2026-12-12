package repo

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/repositories"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/dto"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/view_models"
)

// Сначала точное совпадение, затем начало названия, затем остальные вхождения.
// В SQL подставляются только константы с именами колонок.
func searchOrder(column, id string) string {
	return " AND " + column + " ILIKE @pattern ORDER BY lower(" + column + ") = lower(@text) DESC, " +
		"strpos(lower(" + column + "), lower(@text)), length(" + column + "), " + id + " LIMIT @limit"
}

func (r *PgxRepo) Search(ctx context.Context, q dto.SearchQuery) (view_models.Search, error) {
	args := pgx.NamedArgs{"user": q.UserID, "text": q.Text, "pattern": repositories.ContainsPattern(q.Text), "limit": q.Limit}
	tracks, err := selectRows[view_models.Track](ctx, r.db, selectTracks+searchOrder("t.title", "t.id"), args)
	if err != nil {
		return view_models.Search{}, err
	}

	albums, err := selectRows[view_models.Album](ctx, r.db, selectAlbums+searchOrder("a.title", "a.id"), args)
	if err != nil {
		return view_models.Search{}, err
	}

	artists, err := selectRows[view_models.Artist](ctx, r.db, selectArtists+searchOrder("ar.name", "ar.id"), args)
	if err != nil {
		return view_models.Search{}, err
	}

	return view_models.Search{Artists: artists, Albums: albums, Tracks: tracks}, nil
}
