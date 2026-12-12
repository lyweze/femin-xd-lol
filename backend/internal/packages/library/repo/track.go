package repo

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/view_models"
)

const selectTracks = `
SELECT t.id, t.title, COALESCE(t.duration_ms, 0) AS duration_ms, t.disc_no, t.track_no, t.explicit,
       a.id AS album_id, a.title AS album_title, a.cover_key,
       EXISTS (SELECT 1 FROM liked_tracks l WHERE l.user_id = @user AND l.track_id = t.id) AS is_liked,
       ARRAY(SELECT language FROM lyrics WHERE track_id = t.id ORDER BY language) AS lyrics_languages,
       COALESCE((
           SELECT jsonb_agg(jsonb_build_object('id', ar.id, 'name', ar.name, 'role', ta.role) ORDER BY ta.position)
           FROM track_artists ta JOIN artists ar ON ar.id = ta.artist_id
           WHERE ta.track_id = t.id AND ar.deleted_at IS NULL
       ), '[]') AS artists
FROM tracks t JOIN albums a ON a.id = t.album_id
WHERE ` + VisibleTrack

// Tracks загружает карточки одним запросом, включая повторные прослушивания в истории.
func (r *PgxRepo) Tracks(ctx context.Context, userID uuid.UUID, ids []uuid.UUID) (map[uuid.UUID]view_models.Track, error) {
	items, err := selectRows[view_models.Track](ctx, r.db, selectTracks+" AND t.id = ANY(@ids)", pgx.NamedArgs{"user": userID, "ids": ids})
	if err != nil {
		return nil, err
	}

	byID := make(map[uuid.UUID]view_models.Track, len(items))
	for _, track := range items {
		byID[track.ID] = track
	}
	return byID, nil
}

func (r *PgxRepo) AlbumTracks(ctx context.Context, userID, albumID uuid.UUID) ([]view_models.Track, error) {
	return selectRows[view_models.Track](ctx, r.db, selectTracks+`
AND t.album_id = @album
ORDER BY t.disc_no, t.track_no, t.id`, pgx.NamedArgs{"user": userID, "album": albumID})
}
