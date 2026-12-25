package usecases

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	validation "github.com/go-ozzo/ozzo-validation/v4"
	"github.com/google/uuid"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/interfaces"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/lyrics/dto"
	"github.com/lyweze/femin-xd-lol/backend/pkg/ozzoext"
)

var (
	ErrValidation = errors.New("invalid lyrics")
	ErrNotFound   = errors.New("track or lyrics not found")
)

type TimeProvider interface {
	Now() time.Time
}

type Repo interface {
	List(ctx context.Context, trackID uuid.UUID) ([]dto.Lyrics, error)
	GetPublished(ctx context.Context, trackID uuid.UUID, language *string) (dto.Lyrics, error)
	Put(ctx context.Context, cmd dto.PutCommand) error
	Delete(ctx context.Context, trackID uuid.UUID, language string) error
}

type LyricsUsecases struct {
	RepoHandler  interfaces.RepoHandler[Repo]
	TimeProvider TimeProvider
}

type PutIn struct {
	TrackID  uuid.UUID  `json:"track_id"`
	Language string     `json:"language"`
	Synced   bool       `json:"synced"`
	OffsetMs int        `json:"offset_ms"`
	Lines    []dto.Line `json:"lines"`
	Source   string     `json:"source"`
}

func (in PutIn) Validate() error {
	const minLanguageLen, maxLanguageLen, maxSourceLen = 2, 8, 255
	if err := validation.ValidateStruct(&in,
		validation.Field(&in.TrackID, ozzoext.NotNilUUID),
		validation.Field(&in.Language, validation.Required, validation.RuneLength(minLanguageLen, maxLanguageLen)),
		validation.Field(&in.OffsetMs, validation.Min(math.MinInt32), validation.Max(math.MaxInt32)),
		validation.Field(&in.Lines, validation.Required),
		validation.Field(&in.Source, validation.RuneLength(0, maxSourceLen)),
	); err != nil {
		return fmt.Errorf("validate lyrics: %w", err)
	}

	if strings.TrimSpace(in.Language) != in.Language || strings.ContainsRune(in.Language, 0) || strings.ContainsRune(in.Source, 0) {
		return errors.New("invalid language or source")
	}

	for i, line := range in.Lines {
		if line.StartMs < 0 || (!in.Synced && line.StartMs != 0) || (line.EndMs != nil && *line.EndMs < line.StartMs) {
			return fmt.Errorf("invalid timing for line %d", i+1)
		}
		if strings.ContainsRune(line.Text, 0) {
			return fmt.Errorf("invalid text for line %d", i+1)
		}
		for j, word := range line.Words {
			if word.StartMs < 0 || word.EndMs < word.StartMs || strings.ContainsRune(word.Text, 0) {
				return fmt.Errorf("invalid word %d in line %d", j+1, i+1)
			}
		}
	}
	return nil
}

func (u *LyricsUsecases) Put(ctx context.Context, in PutIn) (dto.Lyrics, error) {
	if err := in.Validate(); err != nil {
		return dto.Lyrics{}, errors.Join(ErrValidation, err)
	}

	text := make([]string, len(in.Lines))
	for i, line := range in.Lines {
		text[i] = line.Text
	}

	item := dto.Lyrics{
		Language: in.Language, Synced: in.Synced, OffsetMs: in.OffsetMs, Lines: in.Lines,
		Source: in.Source, UpdatedAt: u.TimeProvider.Now(),
	}
	err := u.RepoHandler.GetRepoRW().Put(ctx, dto.PutCommand{
		TrackID: in.TrackID, Lyrics: item, PlainText: strings.Join(text, "\n"),
	})
	if err != nil {
		return dto.Lyrics{}, fmt.Errorf("failed to save lyrics: %w", err)
	}

	return item, nil
}

func (u *LyricsUsecases) List(ctx context.Context, trackID uuid.UUID) ([]dto.Lyrics, error) {
	return u.RepoHandler.GetRepoRO().List(ctx, trackID)
}

func (u *LyricsUsecases) Delete(ctx context.Context, trackID uuid.UUID, language string) error {
	if strings.ContainsRune(language, 0) {
		return ErrNotFound
	}
	return u.RepoHandler.GetRepoRW().Delete(ctx, trackID, language)
}

func (u *LyricsUsecases) GetPublished(ctx context.Context, trackID uuid.UUID, language *string) (dto.Lyrics, error) {
	if language != nil && strings.ContainsRune(*language, 0) {
		return dto.Lyrics{}, ErrNotFound
	}
	return u.RepoHandler.GetRepoRO().GetPublished(ctx, trackID, language)
}
