package usecases

import (
	"context"
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/google/uuid"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/dto"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/models"
)

var (
	ErrAudioConflict = errors.New("cannot process audio")
	ErrAudioFormat   = errors.New("unsupported audio format")
	ErrAudioSize     = errors.New("audio too large")
)

type AudioStorage interface {
	Save(id uuid.UUID, body io.Reader) (dto.AudioFile, error)
	Encode(ctx context.Context, id uuid.UUID, source string) (dto.AudioFile, int, error)
	Remove(key string)
}

func (u *CatalogUsecases) UploadTrackAudio(ctx context.Context, id uuid.UUID, body io.Reader) (GetTrackOut, error) {
	// Не держим блокировки во время загрузки. Перед записью проверяем состояние повторно.
	if err := checkAudio(ctx, u.repoHandler.GetRepoRW(), id, dto.LockNone); err != nil {
		return GetTrackOut{}, err
	}
	source, err := u.audio.Save(u.uuidProvider.New(), body)
	if err != nil {
		return GetTrackOut{}, fmt.Errorf("save audio: %w", err)
	}
	return u.queueAudio(ctx, id, &source)
}

func (u *CatalogUsecases) ReprocessTrack(ctx context.Context, id uuid.UUID) (GetTrackOut, error) {
	return u.queueAudio(ctx, id, nil)
}

func checkAudio(ctx context.Context, r Repo, id uuid.UUID, lock dto.Lock) error {
	track, err := r.GetTrack(ctx, dto.GetTrackQuery{ID: id, Lock: dto.LockNone})
	if err != nil {
		return err
	}
	album, err := r.GetAlbum(ctx, dto.GetAlbumQuery{ID: track.Result.AlbumID(), Lock: lock})
	if err != nil {
		return err
	}
	if album.Result.PublishedAt() != nil {
		return errors.Join(ErrAudioConflict, errors.New("album is published"))
	}
	if lock != dto.LockNone {
		track, err = r.GetTrack(ctx, dto.GetTrackQuery{ID: id, Lock: dto.LockUpdate})
		if err != nil {
			return err
		}
	}
	if track.Result.Status() == models.TrackStatusProcessing {
		return errors.Join(ErrAudioConflict, errors.New("track is processing"))
	}
	return nil
}

func (u *CatalogUsecases) queueAudio(ctx context.Context, id uuid.UUID, source *dto.AudioFile) (GetTrackOut, error) {
	var out GetTrackOut
	var obsolete []string
	err := u.repoHandler.WithTxRW(ctx, func(r Repo) error {
		if err := checkAudio(ctx, r, id, dto.LockShare); err != nil {
			return err
		}
		var err error
		obsolete, err = r.QueueAudio(ctx, dto.QueueAudioCommand{TrackID: id, JobID: u.uuidProvider.New(), Source: source, Now: u.timeProvider.Now()})
		if err != nil {
			return err
		}
		track, err := r.GetTrack(ctx, dto.GetTrackQuery{ID: id, Lock: dto.LockNone})
		if err != nil {
			return err
		}
		out.Track = (&Presenter{}).Track(track.Result)
		return nil
	})
	if err != nil {
		// При потере связи на COMMIT результат транзакции неизвестен.
		if source != nil && out.Track.ID == uuid.Nil {
			u.audio.Remove(source.Key)
		}
		return GetTrackOut{}, fmt.Errorf("queue audio: %w", err)
	}
	for _, key := range obsolete {
		u.audio.Remove(key)
	}
	return out, nil
}

// ProcessAudio забирает одну задачу. Номер попытки защищает от запоздалого результата после перезапуска.
func (u *CatalogUsecases) ProcessAudio(ctx context.Context) (bool, error) {
	const timeout = 15 * time.Minute
	now := u.timeProvider.Now()
	job, err := u.repoHandler.GetRepoRW().ClaimAudio(ctx, now, now.Add(-timeout-time.Minute))
	if err != nil || job == nil {
		return false, err
	}
	work, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	stream, duration, encodeErr := u.audio.Encode(work, u.uuidProvider.New(), job.SourceKey)
	cmd := dto.FinishAudioCommand{Job: *job, Stream: &stream, DurationMs: duration, Now: u.timeProvider.Now()}
	if encodeErr != nil {
		cmd.Stream = nil
		cmd.Failure = "audio processing failed"
	}
	var saved bool
	err = u.repoHandler.WithTxRW(ctx, func(r Repo) error {
		var err error
		saved, err = r.FinishAudio(ctx, cmd)
		return err
	})
	if !saved && cmd.Stream != nil {
		u.audio.Remove(stream.Key)
	}
	if err != nil {
		return true, fmt.Errorf("finish audio job: %w", err)
	}
	return true, encodeErr
}
