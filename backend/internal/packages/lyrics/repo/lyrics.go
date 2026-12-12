package repo

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/repositories"
	library "github.com/lyweze/femin-xd-lol/backend/internal/packages/library/repo"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/lyrics/dto"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/lyrics/usecases"
)

type PgxRepo struct {
	db repositories.DBTX
}

func NewPgxRepo(db repositories.DBTX) *PgxRepo {
	return &PgxRepo{db: db}
}

const adminTrack = `
SELECT t.id FROM tracks t JOIN albums a ON a.id = t.album_id
WHERE t.id = $1 AND t.deleted_at IS NULL AND a.deleted_at IS NULL`

func (r *PgxRepo) Put(ctx context.Context, cmd dto.PutCommand) error {
	item := cmd.Lyrics
	tag, err := r.db.Exec(ctx, `
WITH track AS (`+adminTrack+` FOR SHARE)
INSERT INTO lyrics (track_id, language, synced, offset_ms, lines, plain_text, source, created_at, updated_at)
SELECT id, $2, $3, $4, $5, $6, $7, $8, $8 FROM track
ON CONFLICT (track_id, language) DO UPDATE SET
	synced = EXCLUDED.synced,
	offset_ms = EXCLUDED.offset_ms,
	lines = EXCLUDED.lines,
	plain_text = EXCLUDED.plain_text,
	source = EXCLUDED.source,
	updated_at = EXCLUDED.updated_at`,
		cmd.TrackID, item.Language, item.Synced, item.OffsetMs, item.Lines, cmd.PlainText, item.Source, item.UpdatedAt,
	)
	if err != nil {
		return fmt.Errorf("upsert lyrics: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return usecases.ErrNotFound
	}
	return nil
}

func (r *PgxRepo) Delete(ctx context.Context, trackID uuid.UUID, language string) error {
	tag, err := r.db.Exec(ctx, `
WITH track AS (`+adminTrack+` FOR SHARE)
DELETE FROM lyrics l USING track WHERE l.track_id = track.id AND l.language = $2`, trackID, language)
	if err != nil {
		return fmt.Errorf("delete lyrics: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return usecases.ErrNotFound
	}
	return nil
}

func (r *PgxRepo) List(ctx context.Context, trackID uuid.UUID) ([]dto.Lyrics, error) {
	// Для существующего трека без текста возвращаем пустой массив.
	var result []dto.Lyrics
	err := r.db.QueryRow(ctx, `
SELECT COALESCE((
	SELECT jsonb_agg(jsonb_build_object(
		'language', language, 'synced', synced, 'offset_ms', offset_ms,
		'lines', lines, 'source', source, 'updated_at', updated_at
	) ORDER BY language)
	FROM lyrics WHERE track_id = track.id
), '[]'::jsonb)
FROM (`+adminTrack+`) track`, trackID).Scan(&result)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, usecases.ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("list lyrics: %w", err)
	}
	return result, nil
}

func (r *PgxRepo) GetPublished(ctx context.Context, trackID uuid.UUID, language *string) (dto.Lyrics, error) {
	var item dto.Lyrics
	err := r.db.QueryRow(ctx, `
SELECT l.language, l.synced, l.offset_ms, l.lines
FROM lyrics l
JOIN tracks t ON t.id = l.track_id
JOIN albums a ON a.id = t.album_id
WHERE t.id = $1 AND ($2::text IS NULL OR l.language = $2) AND `+library.VisibleTrack+`
ORDER BY l.language LIMIT 1`, trackID, language).Scan(&item.Language, &item.Synced, &item.OffsetMs, &item.Lines)
	if errors.Is(err, pgx.ErrNoRows) {
		return dto.Lyrics{}, usecases.ErrNotFound
	}
	if err != nil {
		return dto.Lyrics{}, fmt.Errorf("get published lyrics: %w", err)
	}
	return item, nil
}
