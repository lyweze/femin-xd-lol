package admin_handlers

import (
	"context"
	"errors"
	"mime"
	"strings"

	g "github.com/lyweze/femin-xd-lol/backend/gen/serveradminhttp"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/usecases"
)

func isAudio(contentType string) bool {
	mediaType, _, err := mime.ParseMediaType(contentType)
	return err == nil && strings.HasPrefix(mediaType, "audio/")
}

func (h *AdminCatalogHandlers) AdminUploadTrackAudio(
	ctx context.Context, req g.AdminUploadTrackAudioRequestObject,
) (g.AdminUploadTrackAudioResponseObject, error) {
	unsupported := g.AdminUploadTrackAudio415JSONResponse{
		UnsupportedMediaTypeErrorJSONResponse: g.UnsupportedMediaTypeErrorJSONResponse{Code: g.UNSUPPORTEDMEDIATYPE},
	}
	if !isAudio(req.ContentType) {
		return unsupported, nil
	}
	out, err := h.usecases.UploadTrackAudio(ctx, req.TrackId, req.Body)
	switch {
	case errors.Is(err, usecases.ErrAudioFormat):
		return unsupported, nil
	case errors.Is(err, usecases.ErrAudioSize):
		return g.AdminUploadTrackAudio413JSONResponse{PayloadTooLargeErrorJSONResponse: g.PayloadTooLargeErrorJSONResponse{Code: g.PAYLOADTOOLARGE}}, nil
	case errors.Is(err, usecases.ErrTrackNotFound), errors.Is(err, usecases.ErrAlbumNotFound):
		return g.AdminUploadTrackAudio404JSONResponse{NotFoundErrorJSONResponse: notFound()}, nil
	case errors.Is(err, usecases.ErrAudioConflict):
		return g.AdminUploadTrackAudio409JSONResponse{ConflictErrorJSONResponse: conflict(err, usecases.ErrAudioConflict)}, nil
	case err != nil:
		return nil, err
	}
	return g.AdminUploadTrackAudio202JSONResponse{Track: trackToHttp(out.Track)}, nil
}

func (h *AdminCatalogHandlers) AdminReprocessTrack(
	ctx context.Context, req g.AdminReprocessTrackRequestObject,
) (g.AdminReprocessTrackResponseObject, error) {
	out, err := h.usecases.ReprocessTrack(ctx, req.TrackId)
	switch {
	case errors.Is(err, usecases.ErrTrackNotFound), errors.Is(err, usecases.ErrAlbumNotFound):
		return g.AdminReprocessTrack404JSONResponse{NotFoundErrorJSONResponse: notFound()}, nil
	case errors.Is(err, usecases.ErrAudioConflict):
		return g.AdminReprocessTrack409JSONResponse{ConflictErrorJSONResponse: conflict(err, usecases.ErrAudioConflict)}, nil
	case err != nil:
		return nil, err
	}
	return g.AdminReprocessTrack202JSONResponse{Track: trackToHttp(out.Track)}, nil
}
