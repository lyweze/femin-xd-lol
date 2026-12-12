package http_handlers

import (
	"context"
	"errors"

	g "github.com/lyweze/femin-xd-lol/backend/gen/serverhttp"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/requestctx"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/usecases"
	"github.com/lyweze/femin-xd-lol/backend/pkg/errreason"
)

var errNoSession = errors.New("missing session in request context")

type LibraryHandlers struct {
	usecases *usecases.LibraryUsecases
}

func New(u *usecases.LibraryUsecases) *LibraryHandlers {
	return &LibraryHandlers{usecases: u}
}

func notFound() g.NotFoundErrorJSONResponse {
	return g.NotFoundErrorJSONResponse{Code: g.NOTFOUND}
}

func validationError(err error) g.ValidationErrorJSONResponse {
	return g.ValidationErrorJSONResponse{Code: g.VALIDATIONERROR, Message: new(errreason.Of(err, usecases.ErrValidation))}
}

func (h *LibraryHandlers) GetArtist(ctx context.Context, req g.GetArtistRequestObject) (g.GetArtistResponseObject, error) {
	userID, ok := requestctx.UserID(ctx)
	if !ok {
		return nil, errNoSession
	}

	artist, err := h.usecases.GetArtist(ctx, userID, req.ArtistId)
	if errors.Is(err, usecases.ErrNotFound) {
		return g.GetArtist404JSONResponse{NotFoundErrorJSONResponse: notFound()}, nil
	}
	if err != nil {
		return nil, err
	}

	return g.GetArtist200JSONResponse{Artist: artistToHTTP(artist)}, nil
}

func (h *LibraryHandlers) GetTrack(ctx context.Context, req g.GetTrackRequestObject) (g.GetTrackResponseObject, error) {
	userID, ok := requestctx.UserID(ctx)
	if !ok {
		return nil, errNoSession
	}

	track, err := h.usecases.GetTrack(ctx, userID, req.TrackId)
	if errors.Is(err, usecases.ErrNotFound) {
		return g.GetTrack404JSONResponse{NotFoundErrorJSONResponse: notFound()}, nil
	}
	if err != nil {
		return nil, err
	}

	return g.GetTrack200JSONResponse{Track: TrackToHTTP(track)}, nil
}

func (h *LibraryHandlers) GetAlbum(ctx context.Context, req g.GetAlbumRequestObject) (g.GetAlbumResponseObject, error) {
	userID, ok := requestctx.UserID(ctx)
	if !ok {
		return nil, errNoSession
	}

	out, err := h.usecases.GetAlbum(ctx, userID, req.AlbumId)
	if errors.Is(err, usecases.ErrNotFound) {
		return g.GetAlbum404JSONResponse{NotFoundErrorJSONResponse: notFound()}, nil
	}
	if err != nil {
		return nil, err
	}

	return g.GetAlbum200JSONResponse{Album: albumToHTTP(out.Album), Tracks: mapItems(out.Tracks, TrackToHTTP)}, nil
}

func (h *LibraryHandlers) ListAlbums(ctx context.Context, req g.ListAlbumsRequestObject) (g.ListAlbumsResponseObject, error) {
	userID, ok := requestctx.UserID(ctx)
	if !ok {
		return nil, errNoSession
	}

	out, err := h.usecases.ListAlbums(ctx, usecases.ListAlbumsIn{UserID: userID, Limit: req.Params.Limit, Cursor: req.Params.Cursor})
	if errors.Is(err, usecases.ErrValidation) {
		return g.ListAlbums422JSONResponse{ValidationErrorJSONResponse: validationError(err)}, nil
	}
	if err != nil {
		return nil, err
	}

	return g.ListAlbums200JSONResponse{Items: mapItems(out.Items, albumToHTTP), NextCursor: out.NextCursor}, nil
}

func (h *LibraryHandlers) ListArtistAlbums(ctx context.Context, req g.ListArtistAlbumsRequestObject) (g.ListArtistAlbumsResponseObject, error) {
	userID, ok := requestctx.UserID(ctx)
	if !ok {
		return nil, errNoSession
	}

	out, err := h.usecases.ListAlbums(ctx, usecases.ListAlbumsIn{
		UserID: userID, ArtistID: &req.ArtistId, Limit: req.Params.Limit, Cursor: req.Params.Cursor,
	})
	switch {
	case errors.Is(err, usecases.ErrNotFound):
		return g.ListArtistAlbums404JSONResponse{NotFoundErrorJSONResponse: notFound()}, nil
	case errors.Is(err, usecases.ErrValidation):
		return g.ListArtistAlbums422JSONResponse{ValidationErrorJSONResponse: validationError(err)}, nil
	case err != nil:
		return nil, err
	}

	return g.ListArtistAlbums200JSONResponse{Items: mapItems(out.Items, albumToHTTP), NextCursor: out.NextCursor}, nil
}

func (h *LibraryHandlers) Search(ctx context.Context, req g.SearchRequestObject) (g.SearchResponseObject, error) {
	userID, ok := requestctx.UserID(ctx)
	if !ok {
		return nil, errNoSession
	}

	out, err := h.usecases.Search(ctx, usecases.SearchIn{UserID: userID, Text: req.Params.Q, Limit: req.Params.Limit})
	if errors.Is(err, usecases.ErrValidation) {
		return g.Search422JSONResponse{ValidationErrorJSONResponse: validationError(err)}, nil
	}
	if err != nil {
		return nil, err
	}

	return g.Search200JSONResponse{
		Albums:  mapItems(out.Albums, albumToHTTP),
		Artists: mapItems(out.Artists, artistToHTTP),
		Tracks:  mapItems(out.Tracks, TrackToHTTP),
	}, nil
}
