package usecases

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/google/uuid"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/interfaces"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/timecursor"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/view_models"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/playback/dto"
)

var (
	ErrTrackNotFound = errors.New("track not found")
	ErrValidation    = errors.New("validation error")
)

type Repo interface {
	StreamKey(ctx context.Context, id uuid.UUID) (string, error)
	RecordPlay(ctx context.Context, cmd dto.RecordPlayCommand) error
	ListHistory(ctx context.Context, q dto.HistoryQuery) ([]dto.HistoryPosition, error)
	Tracks(ctx context.Context, userID uuid.UUID, ids []uuid.UUID) (map[uuid.UUID]view_models.Track, error)
}

type PlaybackUsecases struct {
	repoHandler interfaces.RepoHandler[Repo]
}

func New(handler interfaces.RepoHandler[Repo]) *PlaybackUsecases {
	return &PlaybackUsecases{repoHandler: handler}
}

func (u *PlaybackUsecases) StreamTrack(ctx context.Context, id uuid.UUID) (string, error) {
	// Сразу после снятия с публикации реплика ещё может видеть альбом.
	return u.repoHandler.GetRepoRW().StreamKey(ctx, id)
}

type RecordPlayIn struct {
	UserID, TrackID uuid.UUID
	MsListened      *int
}

func (u *PlaybackUsecases) RecordPlay(ctx context.Context, in RecordPlayIn) error {
	if in.MsListened == nil || *in.MsListened < 0 || *in.MsListened > math.MaxInt32 {
		return errors.Join(ErrValidation, errors.New("invalid ms_listened"))
	}

	return u.repoHandler.GetRepoRW().RecordPlay(ctx, dto.RecordPlayCommand{
		UserID: in.UserID, TrackID: in.TrackID, MsListened: *in.MsListened,
	})
}

type ListHistoryIn struct {
	UserID uuid.UUID
	Limit  *int
	Cursor *string
}

type HistoryItem struct {
	PlayedAt time.Time
	Track    view_models.Track
}

type ListHistoryOut struct {
	Items      []HistoryItem
	NextCursor *string
}

func (u *PlaybackUsecases) ListHistory(ctx context.Context, in ListHistoryIn) (ListHistoryOut, error) {
	const defaultLimit, maxLimit = 20, 100
	limit := defaultLimit
	if in.Limit != nil {
		limit = *in.Limit
	}
	if limit < 1 || limit > maxLimit {
		return ListHistoryOut{}, errors.Join(ErrValidation, errors.New("invalid limit"))
	}
	q := dto.HistoryQuery{UserID: in.UserID, Limit: limit + 1}
	if in.Cursor != nil {
		at, id, ok := timecursor.Decode(*in.Cursor)
		if !ok {
			return ListHistoryOut{}, errors.Join(ErrValidation, errors.New("invalid cursor"))
		}
		q.Before = &dto.HistoryPosition{PlayedAt: at, TrackID: id}
	}

	r := u.repoHandler.GetRepoRO()
	positions, err := r.ListHistory(ctx, q)
	if err != nil {
		return ListHistoryOut{}, fmt.Errorf("get history: %w", err)
	}
	out := ListHistoryOut{Items: make([]HistoryItem, 0, len(positions))}
	if len(positions) == 0 {
		return out, nil
	}
	if len(positions) > limit {
		positions = positions[:limit]
		last := positions[limit-1]
		out.NextCursor = new(timecursor.Encode(last.PlayedAt, last.TrackID))
	}

	ids := make([]uuid.UUID, 0, len(positions))
	for _, pos := range positions {
		ids = append(ids, pos.TrackID)
	}
	tracks, err := r.Tracks(ctx, in.UserID, ids)
	if err != nil {
		return ListHistoryOut{}, fmt.Errorf("get history tracks: %w", err)
	}
	for _, pos := range positions {
		if track, ok := tracks[pos.TrackID]; ok {
			out.Items = append(out.Items, HistoryItem{PlayedAt: pos.PlayedAt, Track: track})
		}
	}

	return out, nil
}
