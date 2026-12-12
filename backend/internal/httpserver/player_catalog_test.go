//go:build tests

package httpserver

import (
	"net/http"
	"net/url"
	"strings"

	"github.com/google/uuid"
	g "github.com/lyweze/femin-xd-lol/backend/gen/serverhttp"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/users/models"
)

func (s *HttpHandlersTestSuite) TestPlayerCatalog() {
	r := s.Require()
	api := s.newAPI()
	admin := s.adminClient(api)
	user := s.createUser(models.UserRoleUser)
	listener := api.login(user)
	first, second := s.createArtist(admin), s.createArtist(admin)
	album := s.createAlbum(admin, second.Id, first.Id)
	last := s.createTrack(admin, album, 1)
	start := s.createTrack(admin, album, 2)
	end := s.createTrack(admin, album, 3)
	draft := s.createTrack(admin, album, 4)
	albumURL := "/api/v1/albums/" + album.Id.String()
	artistURL := "/api/v1/artists/" + second.Id.String()
	trackURL := "/api/v1/tracks/" + start.Id.String()

	s.exec("UPDATE tracks SET status = 'ready', duration_ms = 3456 WHERE id <> $1", draft.Id)
	s.exec("UPDATE tracks SET disc_no = 2 WHERE id = $1", last.Id)
	s.exec("INSERT INTO track_artists (track_id,artist_id,role,position) VALUES ($1,$2,'feat',100)", start.Id, first.Id)
	s.exec("UPDATE albums SET release_date = '2026-01-10', cover_key = $1", uuid.NewString())
	s.exec("UPDATE artists SET avatar_key = $1 WHERE id = $2", uuid.NewString(), second.Id)
	s.exec("INSERT INTO liked_tracks (user_id,track_id,liked_at) VALUES ($1,$2,now())", user.ID, start.Id)
	s.exec("INSERT INTO liked_albums (user_id,album_id,liked_at) VALUES ($1,$2,now())", user.ID, album.Id)
	s.exec("INSERT INTO followed_artists (user_id,artist_id,followed_at) VALUES ($1,$2,now())", user.ID, second.Id)

	assertHidden := func() {
		s.T().Helper()
		for _, path := range []string{albumURL, trackURL, artistURL, artistURL + "/albums"} {
			r.Equal(http.StatusNotFound, listener.do(http.MethodGet, path, nil).status, path)
		}
		page := decode[g.AlbumsPage](s, listener.do(http.MethodGet, "/api/v1/albums", nil), http.StatusOK)
		r.Equal([]g.Album{}, page.Items)
	}
	assertHidden()
	s.exec("UPDATE albums SET published_at = now() + interval '1 day'")
	assertHidden()
	s.exec("UPDATE albums SET published_at = now() - interval '1 minute'")

	artist := decode[g.GetArtist200Reply](s, listener.do(http.MethodGet, artistURL, nil), http.StatusOK).Artist
	r.True(artist.IsFollowed)
	r.NotNil(artist.Avatar)
	r.Equal(second.Name, artist.Name)

	release := decode[g.GetAlbum200Reply](s, listener.do(http.MethodGet, albumURL, nil), http.StatusOK)
	r.Equal(3, release.Album.TrackCount)
	r.True(release.Album.IsLiked)
	r.NotNil(release.Album.ReleaseDate)
	r.Equal("2026-01-10", release.Album.ReleaseDate.String())
	r.NotNil(release.Album.Cover)
	r.Len(release.Album.Artists, 2)
	r.Equal(second.Id, release.Album.Artists[0].Id)
	r.Equal(first.Id, release.Album.Artists[1].Id)
	r.Len(release.Tracks, 3)
	r.Equal(start.Id, release.Tracks[0].Id)
	r.Equal(end.Id, release.Tracks[1].Id)
	r.Equal(last.Id, release.Tracks[2].Id)
	r.Equal(http.StatusNotFound, listener.do(http.MethodGet, "/api/v1/tracks/"+draft.Id.String(), nil).status)

	track := decode[g.GetTrack200Reply](s, listener.do(http.MethodGet, trackURL, nil), http.StatusOK).Track
	r.Equal(release.Tracks[0], track)
	r.True(track.IsLiked)
	r.Equal(3456, track.DurationMs)
	r.Equal(album.Id, track.Album.Id)
	r.Equal(release.Album.Cover, track.Album.Cover)
	r.Equal([]string{}, track.LyricsLanguages)
	r.Len(track.Artists, 2)
	r.Equal(second.Id, track.Artists[0].Id)
	r.EqualValues("feat", track.Artists[1].Role)
	r.False(decode[g.GetTrack200Reply](s, admin.do(http.MethodGet, trackURL, nil), http.StatusOK).Track.IsLiked)
	r.False(decode[g.GetAlbum200Reply](s, admin.do(http.MethodGet, albumURL, nil), http.StatusOK).Album.IsLiked)
	r.False(decode[g.GetArtist200Reply](s, admin.do(http.MethodGet, artistURL, nil), http.StatusOK).Artist.IsFollowed)

	s.exec("UPDATE tracks SET deleted_at = now() WHERE id = $1", start.Id)
	r.Equal(http.StatusNotFound, listener.do(http.MethodGet, trackURL, nil).status)
	s.exec("UPDATE albums SET deleted_at = now()")
	assertHidden()
}

func (s *HttpHandlersTestSuite) TestPlayerAlbumPages() {
	r := s.Require()
	c := s.adminClient(s.newAPI())
	artist := s.createArtist(c)
	a, b := s.createAlbum(c, artist.Id), s.createAlbum(c, artist.Id)
	another := s.createAlbum(c)
	s.exec("UPDATE albums SET published_at = now() - interval '1 day'")
	s.exec("UPDATE albums SET published_at = now() - interval '1 hour' WHERE id=$1", another.Id)

	path := "/api/v1/artists/" + artist.Id.String() + "/albums?limit=1"
	first := decode[g.AlbumsPage](s, c.do(http.MethodGet, path, nil), http.StatusOK)
	r.Len(first.Items, 1)
	r.NotNil(first.NextCursor)
	s.exec("UPDATE albums SET published_at = NULL WHERE id=$1", first.Items[0].Id)
	next := decode[g.AlbumsPage](s, c.do(http.MethodGet, path+"&cursor="+url.QueryEscape(*first.NextCursor), nil), http.StatusOK)
	r.Len(next.Items, 1)
	r.Nil(next.NextCursor)
	r.ElementsMatch([]uuid.UUID{a.Id, b.Id}, []uuid.UUID{first.Items[0].Id, next.Items[0].Id})

	all := decode[g.AlbumsPage](s, c.do(http.MethodGet, "/api/v1/albums", nil), http.StatusOK)
	r.Len(all.Items, 2)
	r.Equal(another.Id, all.Items[0].Id)
	r.Equal(next.Items[0], all.Items[1])
	r.Nil(all.NextCursor)
	for _, invalid := range []string{"/api/v1/albums?limit=0", "/api/v1/albums?limit=101", "/api/v1/albums?cursor=bogus", path + "&cursor=?"} {
		r.Equal(http.StatusUnprocessableEntity, c.do(http.MethodGet, invalid, nil).status, invalid)
	}
}

func (s *HttpHandlersTestSuite) TestPlayerSearch() {
	r := s.Require()
	c := s.adminClient(s.newAPI())
	a, b := s.createAlbum(c), s.createAlbum(c)
	track := s.createTrack(c, a, 1)
	s.createTrack(c, b, 1)
	const term = "Song%_\\"
	s.exec("UPDATE albums SET title=$1, published_at=now()", term+" mix")
	s.exec("UPDATE albums SET title=$1 WHERE id=$2", term, a.Id)
	s.exec("UPDATE artists SET name=$1", term)
	s.exec("UPDATE tracks SET title=$1, status='ready', duration_ms=1234", term)
	s.exec("UPDATE tracks SET title='Songxx' WHERE id<>$1", track.Id)

	path := "/api/v1/search?q=" + url.QueryEscape(strings.ToLower(term))
	found := decode[g.Search200Reply](s, c.do(http.MethodGet, path, nil), http.StatusOK)
	r.Len(found.Tracks, 1)
	r.Equal(track.Id, found.Tracks[0].Id)
	r.Len(found.Albums, 2)
	r.Equal(a.Id, found.Albums[0].Id)
	r.Len(found.Artists, 2)
	limited := decode[g.Search200Reply](s, c.do(http.MethodGet, path+"&limit=1", nil), http.StatusOK)
	r.Len(limited.Albums, 1)
	r.Len(limited.Artists, 1)
	r.Len(limited.Tracks, 1)

	s.exec("UPDATE albums SET published_at=now() + interval '1 day'")
	empty := decode[g.Search200Reply](s, c.do(http.MethodGet, path, nil), http.StatusOK)
	r.Equal([]g.Album{}, empty.Albums)
	r.Equal([]g.Track{}, empty.Tracks)
	r.Equal([]g.Artist{}, empty.Artists)
	for _, invalid := range []string{"%20", "q&limit=0", "q&limit=21", strings.Repeat("a", 256)} {
		r.Equal(http.StatusUnprocessableEntity, c.do(http.MethodGet, "/api/v1/search?q="+invalid, nil).status)
	}
}
