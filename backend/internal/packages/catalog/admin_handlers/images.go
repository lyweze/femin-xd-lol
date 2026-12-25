package admin_handlers

import (
	"context"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"strconv"
	"strings"

	"github.com/google/uuid"
	g "github.com/lyweze/femin-xd-lol/backend/gen/serveradminhttp"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/usecases"
)

func imageFormat(contentType string) string {
	mediaType, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		return ""
	}
	format, ok := strings.CutPrefix(mediaType, "image/")
	if !ok {
		return ""
	}
	return format
}

func (h *AdminCatalogHandlers) AdminUploadAlbumCover(
	ctx context.Context, req g.AdminUploadAlbumCoverRequestObject,
) (g.AdminUploadAlbumCoverResponseObject, error) {
	out, err := h.usecases.UploadAlbumCover(ctx, usecases.UploadImageIn{ID: req.AlbumId, Body: req.Body, Format: imageFormat(req.ContentType)})
	switch {
	case errors.Is(err, usecases.ErrAlbumNotFound):
		return g.AdminUploadAlbumCover404JSONResponse{NotFoundErrorJSONResponse: notFound()}, nil
	case errors.Is(err, usecases.ErrImageSize):
		return g.AdminUploadAlbumCover413JSONResponse{PayloadTooLargeErrorJSONResponse: g.PayloadTooLargeErrorJSONResponse{Code: g.PAYLOADTOOLARGE}}, nil
	case errors.Is(err, usecases.ErrImageFormat):
		return g.AdminUploadAlbumCover415JSONResponse{
			UnsupportedMediaTypeErrorJSONResponse: g.UnsupportedMediaTypeErrorJSONResponse{Code: g.UNSUPPORTEDMEDIATYPE},
		}, nil
	case err != nil:
		return nil, fmt.Errorf("upload cover: %w", err)
	}
	return g.AdminUploadAlbumCover200JSONResponse{Album: albumToHttp(out.Album)}, nil
}

func (h *AdminCatalogHandlers) AdminUploadArtistAvatar(
	ctx context.Context, req g.AdminUploadArtistAvatarRequestObject,
) (g.AdminUploadArtistAvatarResponseObject, error) {
	out, err := h.usecases.UploadArtistAvatar(ctx, usecases.UploadImageIn{ID: req.ArtistId, Body: req.Body, Format: imageFormat(req.ContentType)})
	switch {
	case errors.Is(err, usecases.ErrArtistNotFound):
		return g.AdminUploadArtistAvatar404JSONResponse{NotFoundErrorJSONResponse: notFound()}, nil
	case errors.Is(err, usecases.ErrImageSize):
		return g.AdminUploadArtistAvatar413JSONResponse{PayloadTooLargeErrorJSONResponse: g.PayloadTooLargeErrorJSONResponse{Code: g.PAYLOADTOOLARGE}}, nil
	case errors.Is(err, usecases.ErrImageFormat):
		return g.AdminUploadArtistAvatar415JSONResponse{
			UnsupportedMediaTypeErrorJSONResponse: g.UnsupportedMediaTypeErrorJSONResponse{Code: g.UNSUPPORTEDMEDIATYPE},
		}, nil
	case err != nil:
		return nil, fmt.Errorf("upload avatar: %w", err)
	}
	return g.AdminUploadArtistAvatar200JSONResponse{Artist: artistToHttp(out.Artist)}, nil
}

func (h *AdminCatalogHandlers) ServeImage(w http.ResponseWriter, r *http.Request) {
	key, err := uuid.Parse(r.PathValue("key"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	size, err := strconv.Atoi(r.PathValue("size"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	data, err := h.usecases.GetImage(key, size)
	if errors.Is(err, usecases.ErrImageNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(data) // #nosec G705 -- выдаём перекодированный JPEG с фиксированным MIME и nosniff.
	}
}
