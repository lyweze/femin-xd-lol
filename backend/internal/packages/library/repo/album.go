package repo

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/dto"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/view_models"
)

const selectAlbums = `
SELECT a.id, a.title, a.type, a.release_date, a.published_at, a.cover_key,
       EXISTS (SELECT 1 FROM liked_albums l WHERE l.user_id = @user AND l.album_id = a.id) AS is_liked,
       (SELECT count(*) FROM tracks t WHERE t.album_id = a.id AND ` + readyTrack + `) AS track_count,
       COALESCE((
           SELECT jsonb_agg(jsonb_build_object('id', ar.id, 'name', ar.name) ORDER BY aa.position)
           FROM album_artists aa JOIN artists ar ON ar.id = aa.artist_id
           WHERE aa.album_id = a.id AND ar.deleted_at IS NULL
       ), '[]') AS artists
FROM albums a
WHERE ` + visibleAlbum

func (r *PgxRepo) Album(ctx context.Context, userID, albumID uuid.UUID) (*view_models.Album, error) {
	items, err := selectRows[view_models.Album](ctx, r.db, selectAlbums+" AND a.id = @album", pgx.NamedArgs{"user": userID, "album": albumID})
	if err != nil || len(items) == 0 {
		return nil, err
	}

	return &items[0], nil
}

func (r *PgxRepo) Albums(ctx context.Context, q dto.AlbumsQuery) ([]view_models.Album, error) {
	query := selectAlbums
	args := pgx.NamedArgs{"user": q.UserID, "limit": q.Limit}
	if q.ArtistID != nil {
		query += " AND EXISTS (SELECT 1 FROM album_artists aa WHERE aa.album_id = a.id AND aa.artist_id = @artist)"
		args["artist"] = *q.ArtistID
	}
	if q.After != nil {
		query += " AND (a.published_at, a.id) < (@published, @id)"
		args["published"] = q.After.PublishedAt
		args["id"] = q.After.ID
	}

	query += " ORDER BY a.published_at DESC, a.id DESC LIMIT @limit"

	return selectRows[view_models.Album](ctx, r.db, query, args)
}
