package http_handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"time"

	g "github.com/lyweze/femin-xd-lol/backend/gen/serverhttp"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/common/requestctx"
	library "github.com/lyweze/femin-xd-lol/backend/internal/packages/library/http_handlers"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/playback/usecases"
	"github.com/lyweze/femin-xd-lol/backend/pkg/errreason"
)

type PlaybackHandlers struct {
	usecases *usecases.PlaybackUsecases
	dir      string
}

func New(u *usecases.PlaybackUsecases, dir string) *PlaybackHandlers {
	return &PlaybackHandlers{usecases: u, dir: dir}
}

type streamResponse struct {
	file    *os.File
	request *http.Request
}

// Для ServeContent нужен исходный HTTP-запрос, включая HEAD, Range и If-Range.
// StrictServerInterface передаёт обработчику только поля, описанные в OpenAPI.
func WithStreamRequest(next g.StrictHandlerFunc, operation string) g.StrictHandlerFunc {
	if operation != "StreamTrack" {
		return next
	}
	return func(ctx context.Context, w http.ResponseWriter, r *http.Request, req any) (any, error) {
		response, err := next(ctx, w, r, req)
		if stream, ok := response.(*streamResponse); ok {
			stream.request = r
		}
		return response, err
	}
}

func (s *streamResponse) VisitStreamTrackResponse(w http.ResponseWriter) error {
	defer func() { _ = s.file.Close() }()
	w.Header().Set("Content-Type", "audio/mpeg")
	w.Header().Set("Cache-Control", "private, no-store")
	http.ServeContent(w, s.request, "track.mp3", time.Time{}, s.file)
	return nil
}

func (h *PlaybackHandlers) StreamTrack(ctx context.Context, req g.StreamTrackRequestObject) (g.StreamTrackResponseObject, error) {
	missing := g.StreamTrack404JSONResponse{NotFoundErrorJSONResponse: g.NotFoundErrorJSONResponse{Code: g.NOTFOUND}}
	key, err := h.usecases.StreamTrack(ctx, req.TrackId)
	if errors.Is(err, usecases.ErrTrackNotFound) {
		return missing, nil
	}
	if err != nil {
		return nil, fmt.Errorf("find stream: %w", err)
	}

	file, err := os.OpenInRoot(h.dir, key)
	if errors.Is(err, os.ErrNotExist) {
		return missing, nil
	}
	if err != nil {
		return nil, fmt.Errorf("open stream: %w", err)
	}

	return &streamResponse{file: file}, nil
}

func validationError(err error) g.ValidationErrorJSONResponse {
	return g.ValidationErrorJSONResponse{Code: g.VALIDATIONERROR, Message: new(errreason.Of(err, usecases.ErrValidation))}
}

func (h *PlaybackHandlers) RecordPlay(ctx context.Context, req g.RecordPlayRequestObject) (g.RecordPlayResponseObject, error) {
	userID, ok := requestctx.UserID(ctx)
	if !ok {
		return g.RecordPlay401JSONResponse{UnauthorizedErrorJSONResponse: g.UnauthorizedErrorJSONResponse{Code: g.UNAUTHORIZED}}, nil
	}
	in := usecases.RecordPlayIn{UserID: userID, TrackID: req.TrackId}
	if req.Body != nil {
		in.MsListened = req.Body.MsListened
	}
	err := h.usecases.RecordPlay(ctx, in)
	switch {
	case errors.Is(err, usecases.ErrTrackNotFound):
		return g.RecordPlay404JSONResponse{NotFoundErrorJSONResponse: g.NotFoundErrorJSONResponse{Code: g.NOTFOUND}}, nil
	case errors.Is(err, usecases.ErrValidation):
		return g.RecordPlay422JSONResponse{ValidationErrorJSONResponse: validationError(err)}, nil
	case err != nil:
		return nil, fmt.Errorf("record play: %w", err)
	}
	return g.RecordPlay204Response{}, nil
}

func (h *PlaybackHandlers) ListHistory(ctx context.Context, req g.ListHistoryRequestObject) (g.ListHistoryResponseObject, error) {
	userID, ok := requestctx.UserID(ctx)
	if !ok {
		return g.ListHistory401JSONResponse{UnauthorizedErrorJSONResponse: g.UnauthorizedErrorJSONResponse{Code: g.UNAUTHORIZED}}, nil
	}
	out, err := h.usecases.ListHistory(ctx, usecases.ListHistoryIn{UserID: userID, Limit: req.Params.Limit, Cursor: req.Params.Cursor})
	if errors.Is(err, usecases.ErrValidation) {
		return g.ListHistory422JSONResponse{ValidationErrorJSONResponse: validationError(err)}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("list history: %w", err)
	}

	items := make([]g.HistoryItem, 0, len(out.Items))
	for _, item := range out.Items {
		items = append(items, g.HistoryItem{PlayedAt: item.PlayedAt, Track: library.TrackToHTTP(item.Track)})
	}

	return g.ListHistory200JSONResponse{Items: items, NextCursor: out.NextCursor}, nil
}
