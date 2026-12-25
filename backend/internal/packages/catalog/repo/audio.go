package repo

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/dto"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/models"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/usecases"
)

func (r *PgxRepo) insertAudio(ctx context.Context, id uuid.UUID, kind models.TrackFileKind, file *dto.AudioFile, now time.Time) error {
	_, err := r.db.Exec(ctx, `INSERT INTO track_files (id,track_id,kind,format,bitrate_kbps,object_key,size_bytes,created_at)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, file.ID, id, kind, file.Format, file.BitrateKbps, file.Key, file.Size, now)
	if err != nil {
		return fmt.Errorf("insert track file: %w", err)
	}
	return nil
}

func (r *PgxRepo) QueueAudio(ctx context.Context, cmd dto.QueueAudioCommand) ([]string, error) {
	rows, err := r.db.Query(ctx, `
DELETE FROM track_files WHERE track_id=$1 AND (kind='stream' OR $2) RETURNING object_key`, cmd.TrackID, cmd.Source != nil)
	if err != nil {
		return nil, fmt.Errorf("replace track files: %w", err)
	}
	obsolete, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, fmt.Errorf("collect obsolete keys: %w", err)
	}
	if cmd.Source != nil {
		if err := r.insertAudio(ctx, cmd.TrackID, models.TrackFileKindSource, cmd.Source, cmd.Now); err != nil {
			return nil, err
		}
	}
	tag, err := r.db.Exec(ctx, `INSERT INTO jobs (id,kind,payload,run_at,created_at,updated_at)
 SELECT $1,'track_audio',jsonb_build_object('track_id',track_id,'source_key',object_key),$3,$3,$3
 FROM track_files WHERE track_id=$2 AND kind='source'`, cmd.JobID, cmd.TrackID, cmd.Now)
	if err != nil {
		return nil, fmt.Errorf("insert audio job: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return nil, errors.Join(usecases.ErrAudioConflict, errors.New("track has no source"))
	}
	_, err = r.db.Exec(ctx, `
UPDATE tracks SET status='processing',processing_error=NULL,duration_ms=NULL,updated_at=$2 WHERE id=$1`, cmd.TrackID, cmd.Now)
	if err != nil {
		return nil, fmt.Errorf("start processing: %w", err)
	}
	return obsolete, nil
}

func (r *PgxRepo) ClaimAudio(ctx context.Context, now, expired time.Time) (*dto.AudioJob, error) {
	var job dto.AudioJob
	err := r.db.QueryRow(ctx, `UPDATE jobs SET status='running',attempts=attempts+1,updated_at=$1
 WHERE id=(SELECT id FROM jobs WHERE kind='track_audio' AND
 ((status='pending' AND run_at <= $1) OR (status='running' AND updated_at < $2))
 ORDER BY run_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
 RETURNING id,attempts,(payload->>'track_id')::uuid,payload->>'source_key'`, now, expired).Scan(&job.ID, &job.Attempt, &job.TrackID, &job.SourceKey)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("claim audio job: %w", err)
	}
	return &job, nil
}

func (r *PgxRepo) FinishAudio(ctx context.Context, cmd dto.FinishAudioCommand) (bool, error) {
	job := cmd.Job
	tag, err := r.db.Exec(ctx, `UPDATE jobs SET status=CASE WHEN $3='' THEN 'done' ELSE 'failed' END,
 last_error=NULLIF($3,''),updated_at=$4 WHERE id=$1 AND status='running' AND attempts=$2`, job.ID, job.Attempt, cmd.Failure, cmd.Now)
	if err != nil {
		return false, fmt.Errorf("finish job: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return false, nil
	}
	tag, err = r.db.Exec(ctx, `UPDATE tracks SET status=CASE WHEN $2='' THEN 'ready' ELSE 'failed' END,
 processing_error=NULLIF($2,''),duration_ms=NULLIF($3,0),updated_at=$4
 WHERE id=$1 AND status='processing' AND deleted_at IS NULL`, job.TrackID, cmd.Failure, cmd.DurationMs, cmd.Now)
	if err != nil {
		return false, fmt.Errorf("finish track: %w", err)
	}
	if tag.RowsAffected() == 0 || cmd.Stream == nil {
		return false, nil
	}
	if err := r.insertAudio(ctx, job.TrackID, models.TrackFileKindStream, cmd.Stream, cmd.Now); err != nil {
		return false, err
	}
	return true, nil
}
