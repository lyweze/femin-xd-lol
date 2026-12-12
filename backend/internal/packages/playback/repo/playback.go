package repo

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/repositories"
	library "github.com/lyweze/femin-xd-lol/backend/internal/packages/library/repo"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/playback/dto"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/playback/usecases"
)

type PgxRepo struct {
	*library.PgxRepo
	db repositories.DBTX
}

func NewPgxRepo(db repositories.DBTX) *PgxRepo {
	return &PgxRepo{PgxRepo: library.NewPgxRepo(db), db: db}
}

func (r *PgxRepo) StreamKey(ctx context.Context, id uuid.UUID) (string, error) {
	var key string
	err := r.db.QueryRow(ctx, `
SELECT f.object_key
FROM tracks t
JOIN albums a ON a.id = t.album_id
JOIN track_files f ON f.track_id = t.id
WHERE t.id = $1 AND f.kind = 'stream' AND f.format = 'mp3' AND `+library.VisibleTrack+`
ORDER BY f.bitrate_kbps DESC NULLS LAST
LIMIT 1`, id).Scan(&key)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", usecases.ErrTrackNotFound
	}
	if err != nil {
		return "", fmt.Errorf("get stream key: %w", err)
	}

	return key, nil
}

func (r *PgxRepo) RecordPlay(ctx context.Context, cmd dto.RecordPlayCommand) error {
	tag, err := r.db.Exec(ctx, `
INSERT INTO listening_history (user_id, track_id, played_at, ms_listened)
SELECT $1, t.id, clock_timestamp(), $3
FROM tracks t JOIN albums a ON a.id = t.album_id
WHERE t.id = $2 AND `+library.VisibleTrack, cmd.UserID, cmd.TrackID, cmd.MsListened)
	if err != nil {
		return fmt.Errorf("record play: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return usecases.ErrTrackNotFound
	}

	return nil
}

func (r *PgxRepo) ListHistory(ctx context.Context, q dto.HistoryQuery) ([]dto.HistoryPosition, error) {
	query := `
SELECT h.played_at, h.track_id
FROM listening_history h
JOIN tracks t ON t.id = h.track_id
JOIN albums a ON a.id = t.album_id
WHERE h.user_id = $1 AND ` + library.VisibleTrack
	args := []any{q.UserID, q.Limit}
	if q.Before != nil {
		query += ` AND (h.played_at, h.track_id) < ($3, $4)`
		args = append(args, q.Before.PlayedAt, q.Before.TrackID)
	}
	query += ` ORDER BY h.played_at DESC, h.track_id DESC LIMIT $2`

	rows, err := r.db.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list history: %w", err)
	}
	positions, err := pgx.CollectRows(rows, pgx.RowToStructByPos[dto.HistoryPosition])
	if err != nil {
		return nil, fmt.Errorf("scan history: %w", err)
	}

	return positions, nil
}
