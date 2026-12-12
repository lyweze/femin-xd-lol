package usecases

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/interfaces"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/dto"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/view_models"
)

var (
	ErrNotFound   = errors.New("catalog entry not found")
	ErrValidation = errors.New("validation error")
)

type Repo interface {
	Artist(ctx context.Context, userID, artistID uuid.UUID) (*view_models.Artist, error)
	Album(ctx context.Context, userID, albumID uuid.UUID) (*view_models.Album, error)
	Albums(ctx context.Context, q dto.AlbumsQuery) ([]view_models.Album, error)
	AlbumTracks(ctx context.Context, userID, albumID uuid.UUID) ([]view_models.Track, error)
	Tracks(ctx context.Context, userID uuid.UUID, ids []uuid.UUID) (map[uuid.UUID]view_models.Track, error)
	Search(ctx context.Context, q dto.SearchQuery) (view_models.Search, error)
}

type LibraryUsecases struct {
	repoHandler interfaces.RepoHandler[Repo]
}

func New(repoHandler interfaces.RepoHandler[Repo]) *LibraryUsecases {
	return &LibraryUsecases{repoHandler: repoHandler}
}

func (u *LibraryUsecases) GetArtist(ctx context.Context, userID, artistID uuid.UUID) (view_models.Artist, error) {
	artist, err := u.repoHandler.GetRepoRO().Artist(ctx, userID, artistID)
	if err != nil {
		return view_models.Artist{}, err
	}
	if artist == nil {
		return view_models.Artist{}, ErrNotFound
	}

	return *artist, nil
}

func (u *LibraryUsecases) GetTrack(ctx context.Context, userID, trackID uuid.UUID) (view_models.Track, error) {
	tracks, err := u.repoHandler.GetRepoRO().Tracks(ctx, userID, []uuid.UUID{trackID})
	if err != nil {
		return view_models.Track{}, err
	}

	track, ok := tracks[trackID]
	if !ok {
		return view_models.Track{}, ErrNotFound
	}

	return track, nil
}

type GetAlbumOut struct {
	Album  view_models.Album
	Tracks []view_models.Track
}

func (u *LibraryUsecases) GetAlbum(ctx context.Context, userID, albumID uuid.UUID) (GetAlbumOut, error) {
	var out GetAlbumOut
	err := u.repoHandler.WithTxRO(ctx, func(r Repo) error {
		album, err := r.Album(ctx, userID, albumID)
		if err != nil {
			return err
		}
		if album == nil {
			return ErrNotFound
		}

		tracks, err := r.AlbumTracks(ctx, userID, albumID)
		if err != nil {
			return err
		}

		out = GetAlbumOut{Album: *album, Tracks: tracks}

		return nil
	})

	return out, err
}

type SearchIn struct {
	UserID uuid.UUID
	Text   string
	Limit  *int
}

func (u *LibraryUsecases) Search(ctx context.Context, in SearchIn) (view_models.Search, error) {
	const (
		defaultLimit = 5
		maxLimit     = 20
		maxLength    = 255
	)
	text := strings.TrimSpace(in.Text)
	if text == "" || !utf8.ValidString(text) || utf8.RuneCountInString(text) > maxLength || strings.ContainsRune(text, 0) {
		return view_models.Search{}, errors.Join(ErrValidation, errors.New("invalid search text"))
	}

	limit := defaultLimit
	if in.Limit != nil {
		limit = *in.Limit
	}
	if limit < 1 || limit > maxLimit {
		return view_models.Search{}, errors.Join(ErrValidation, errors.New("invalid search limit"))
	}

	return u.repoHandler.GetRepoRO().Search(ctx, dto.SearchQuery{UserID: in.UserID, Text: text, Limit: limit})
}
