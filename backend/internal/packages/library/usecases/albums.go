package usecases

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/timecursor"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/dto"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/view_models"
)

type ListAlbumsIn struct {
	UserID   uuid.UUID
	ArtistID *uuid.UUID
	Limit    *int
	Cursor   *string
}

type ListAlbumsOut struct {
	Items      []view_models.Album
	NextCursor *string
}

func (u *LibraryUsecases) ListAlbums(ctx context.Context, in ListAlbumsIn) (ListAlbumsOut, error) {
	const (
		defaultLimit = 20
		maxLimit     = 100
	)
	limit := defaultLimit
	if in.Limit != nil {
		limit = *in.Limit
	}
	if limit < 1 || limit > maxLimit {
		return ListAlbumsOut{}, errors.Join(ErrValidation, errors.New("invalid albums limit"))
	}

	q := dto.AlbumsQuery{UserID: in.UserID, ArtistID: in.ArtistID, Limit: limit + 1}
	if in.Cursor != nil {
		at, id, ok := timecursor.Decode(*in.Cursor)
		if !ok {
			return ListAlbumsOut{}, errors.Join(ErrValidation, errors.New("invalid cursor"))
		}
		q.After = &dto.Cursor{PublishedAt: at, ID: id}
	}
	if in.ArtistID != nil {
		if _, err := u.GetArtist(ctx, in.UserID, *in.ArtistID); err != nil {
			return ListAlbumsOut{}, err
		}
	}

	items, err := u.repoHandler.GetRepoRO().Albums(ctx, q)
	if err != nil {
		return ListAlbumsOut{}, err
	}

	out := ListAlbumsOut{Items: items}
	if len(items) > limit {
		out.Items = items[:limit]
		// ID разрешает совпадения дат отложенных релизов.
		last := items[limit-1]
		out.NextCursor = new(timecursor.Encode(last.PublishedAt, last.ID))
	}

	return out, nil
}
