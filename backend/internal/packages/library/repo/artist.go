package repo

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/view_models"
)

// У артиста нет собственной даты публикации. В плеере он появляется с первым
// релизом или треком, в котором указан, в том числе с ролью feat.
const selectArtists = `
SELECT ar.id, ar.name, ar.bio, ar.avatar_key,
       EXISTS (SELECT 1 FROM followed_artists f WHERE f.user_id = @user AND f.artist_id = ar.id) AS is_followed
FROM artists ar
WHERE ar.deleted_at IS NULL AND (
    EXISTS (SELECT 1 FROM album_artists aa JOIN albums a ON a.id = aa.album_id
            WHERE aa.artist_id = ar.id AND ` + visibleAlbum + `)
    OR EXISTS (SELECT 1 FROM track_artists ta JOIN tracks t ON t.id = ta.track_id JOIN albums a ON a.id = t.album_id
               WHERE ta.artist_id = ar.id AND ` + VisibleTrack + `)
) `

func (r *PgxRepo) Artist(ctx context.Context, userID, artistID uuid.UUID) (*view_models.Artist, error) {
	items, err := selectRows[view_models.Artist](ctx, r.db, selectArtists+" AND ar.id = @artist", pgx.NamedArgs{"user": userID, "artist": artistID})
	if err != nil || len(items) == 0 {
		return nil, err
	}

	return &items[0], nil
}
