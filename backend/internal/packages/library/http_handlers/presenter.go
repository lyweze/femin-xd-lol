package http_handlers

import (
	g "github.com/lyweze/femin-xd-lol/backend/gen/serverhttp"
	catalog "github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/usecases"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/library/view_models"
	openapi_types "github.com/oapi-codegen/runtime/types"
)

func mapItems[T, U any](items []T, convert func(T) U) []U {
	out := make([]U, len(items))
	for i, item := range items {
		out[i] = convert(item)
	}

	return out
}

func image(key *string) *g.Image {
	urls := catalog.ImageURLs(key)
	if urls == nil {
		return nil
	}

	return &g.Image{SmallUrl: urls.SmallURL, MediumUrl: urls.MediumURL, LargeUrl: urls.LargeURL}
}

func artistToHTTP(artist view_models.Artist) g.Artist {
	return g.Artist{
		Id: artist.ID, Name: artist.Name, Bio: artist.Bio,
		Avatar: image(artist.AvatarKey), IsFollowed: artist.IsFollowed,
	}
}

func albumToHTTP(album view_models.Album) g.Album {
	var releaseDate *openapi_types.Date
	if album.ReleaseDate != nil {
		releaseDate = &openapi_types.Date{Time: *album.ReleaseDate}
	}

	return g.Album{
		Id: album.ID, Title: album.Title, Type: g.AlbumType(album.Type),
		Cover: image(album.CoverKey), ReleaseDate: releaseDate,
		IsLiked: album.IsLiked, TrackCount: album.TrackCount,
		Artists: mapItems(album.Artists, func(artist view_models.ArtistRef) g.ArtistRef {
			return g.ArtistRef{Id: artist.ID, Name: artist.Name}
		}),
	}
}

func TrackToHTTP(track view_models.Track) g.Track {
	return g.Track{
		Id: track.ID, Title: track.Title, DurationMs: track.DurationMs,
		DiscNo: track.DiscNo, TrackNo: track.TrackNo, Explicit: track.Explicit,
		Album:   g.AlbumRef{Id: track.AlbumID, Title: track.AlbumTitle, Cover: image(track.CoverKey)},
		IsLiked: track.IsLiked, LyricsLanguages: track.LyricsLanguages,
		Artists: mapItems(track.Artists, func(artist view_models.TrackArtist) g.TrackArtist {
			return g.TrackArtist{Id: artist.ID, Name: artist.Name, Role: g.TrackArtistRole(artist.Role)}
		}),
	}
}
