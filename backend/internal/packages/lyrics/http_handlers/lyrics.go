package http_handlers

import (
	"context"
	"errors"
	"fmt"

	a "github.com/lyweze/femin-xd-lol/backend/gen/serveradminhttp"
	g "github.com/lyweze/femin-xd-lol/backend/gen/serverhttp"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/lyrics/dto"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/lyrics/usecases"
	"github.com/lyweze/femin-xd-lol/backend/pkg/errreason"
)

type LyricsHandlers struct {
	usecases *usecases.LyricsUsecases
}

func New(u *usecases.LyricsUsecases) *LyricsHandlers {
	return &LyricsHandlers{usecases: u}
}

func putIn(req a.AdminPutTrackLyricsRequestObject) (usecases.PutIn, error) {
	if req.Body == nil || req.Body.Synced == nil {
		return usecases.PutIn{}, errors.Join(usecases.ErrValidation, errors.New("synced is required"))
	}
	in := usecases.PutIn{
		TrackID:  req.TrackId,
		Language: req.Language,
		Synced:   *req.Body.Synced,
		Lines:    make([]dto.Line, len(req.Body.Lines)),
	}
	if req.Body.OffsetMs != nil {
		in.OffsetMs = *req.Body.OffsetMs
	}
	if req.Body.Source != nil {
		in.Source = *req.Body.Source
	}
	for i, line := range req.Body.Lines {
		if line.StartMs == nil || line.Text == nil {
			return usecases.PutIn{}, errors.Join(usecases.ErrValidation, fmt.Errorf("line %d requires start_ms and text", i+1))
		}
		in.Lines[i] = dto.Line{StartMs: *line.StartMs, EndMs: line.EndMs, Text: *line.Text}
		if line.Words != nil {
			words := make([]dto.Word, len(*line.Words))
			for j, word := range *line.Words {
				if word.StartMs == nil || word.EndMs == nil || word.Text == nil {
					return usecases.PutIn{}, errors.Join(usecases.ErrValidation, fmt.Errorf("word %d in line %d requires start_ms, end_ms and text", j+1, i+1))
				}
				words[j] = dto.Word{StartMs: *word.StartMs, EndMs: *word.EndMs, Text: *word.Text}
			}
			in.Lines[i].Words = words
		}
	}
	return in, nil
}

func adminLyrics(item dto.Lyrics) a.AdminLyrics {
	out := a.AdminLyrics{
		Language: item.Language, Synced: item.Synced, OffsetMs: item.OffsetMs,
		Lines: make([]a.AdminLyricsLine, len(item.Lines)), Source: item.Source, UpdatedAt: item.UpdatedAt,
	}
	for i, line := range item.Lines {
		out.Lines[i] = a.AdminLyricsLine{StartMs: new(line.StartMs), EndMs: line.EndMs, Text: new(line.Text)}
		if line.Words != nil {
			words := make([]a.AdminLyricsWord, len(line.Words))
			for j, word := range line.Words {
				words[j] = a.AdminLyricsWord{StartMs: new(word.StartMs), EndMs: new(word.EndMs), Text: new(word.Text)}
			}
			out.Lines[i].Words = &words
		}
	}
	return out
}

func (h *LyricsHandlers) AdminPutTrackLyrics(
	ctx context.Context, req a.AdminPutTrackLyricsRequestObject,
) (a.AdminPutTrackLyricsResponseObject, error) {
	in, err := putIn(req)
	var item dto.Lyrics
	if err == nil {
		item, err = h.usecases.Put(ctx, in)
	}
	if errors.Is(err, usecases.ErrValidation) {
		return a.AdminPutTrackLyrics422JSONResponse{ValidationErrorJSONResponse: a.ValidationErrorJSONResponse{
			Code: a.VALIDATIONERROR, Message: new(errreason.Of(err, usecases.ErrValidation)),
		}}, nil
	}
	if errors.Is(err, usecases.ErrNotFound) {
		return a.AdminPutTrackLyrics404JSONResponse{NotFoundErrorJSONResponse: a.NotFoundErrorJSONResponse{Code: a.NOTFOUND}}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to put lyrics: %w", err)
	}

	return a.AdminPutTrackLyrics200JSONResponse{Lyrics: adminLyrics(item)}, nil
}

func (h *LyricsHandlers) AdminListTrackLyrics(
	ctx context.Context, req a.AdminListTrackLyricsRequestObject,
) (a.AdminListTrackLyricsResponseObject, error) {
	items, err := h.usecases.List(ctx, req.TrackId)
	if errors.Is(err, usecases.ErrNotFound) {
		return a.AdminListTrackLyrics404JSONResponse{NotFoundErrorJSONResponse: a.NotFoundErrorJSONResponse{Code: a.NOTFOUND}}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to list lyrics: %w", err)
	}

	out := make([]a.AdminLyrics, len(items))
	for i, item := range items {
		out[i] = adminLyrics(item)
	}

	return a.AdminListTrackLyrics200JSONResponse{Items: out}, nil
}

func (h *LyricsHandlers) AdminDeleteTrackLyrics(
	ctx context.Context, req a.AdminDeleteTrackLyricsRequestObject,
) (a.AdminDeleteTrackLyricsResponseObject, error) {
	err := h.usecases.Delete(ctx, req.TrackId, req.Language)
	if errors.Is(err, usecases.ErrNotFound) {
		return a.AdminDeleteTrackLyrics404JSONResponse{NotFoundErrorJSONResponse: a.NotFoundErrorJSONResponse{Code: a.NOTFOUND}}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to delete lyrics: %w", err)
	}

	return a.AdminDeleteTrackLyrics204Response{}, nil
}

func (h *LyricsHandlers) GetTrackLyrics(ctx context.Context, req g.GetTrackLyricsRequestObject) (g.GetTrackLyricsResponseObject, error) {
	item, err := h.usecases.GetPublished(ctx, req.TrackId, req.Params.Language)
	if errors.Is(err, usecases.ErrNotFound) {
		return g.GetTrackLyrics404JSONResponse{NotFoundErrorJSONResponse: g.NotFoundErrorJSONResponse{Code: g.NOTFOUND}}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to get lyrics: %w", err)
	}

	out := g.Lyrics{Language: item.Language, Synced: item.Synced, OffsetMs: item.OffsetMs, Lines: make([]g.LyricsLine, len(item.Lines))}
	for i, line := range item.Lines {
		out.Lines[i] = g.LyricsLine{StartMs: line.StartMs, EndMs: line.EndMs, Text: line.Text}
		if line.Words != nil {
			words := make([]g.LyricsWord, len(line.Words))
			for j, word := range line.Words {
				words[j] = g.LyricsWord(word)
			}
			out.Lines[i].Words = &words
		}
	}

	return g.GetTrackLyrics200JSONResponse{Lyrics: out}, nil
}
