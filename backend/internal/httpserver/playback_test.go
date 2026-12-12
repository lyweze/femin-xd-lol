//go:build tests

package httpserver

import (
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/google/uuid"
	g "github.com/lyweze/femin-xd-lol/backend/gen/serverhttp"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/users/models"
)

// Проверяем байты результата FFmpeg на релизе, созданном через API.
func (s *HttpHandlersTestSuite) checkPlayback(listener *testClient, id uuid.UUID) {
	r := s.Require()
	path := "/api/v1/tracks/" + id.String()
	card := decode[g.GetTrack200Reply](s, listener.do(http.MethodGet, path, nil), http.StatusOK).Track
	r.Equal(id, card.Id)
	r.Positive(card.DurationMs)
	r.NotNil(card.Album.Cover)

	key := s.queryString("SELECT object_key FROM track_files WHERE kind = 'stream' AND track_id = $1", id)
	stream, err := os.ReadFile(filepath.Join(listener.api.audioDir, key))
	r.NoError(err)
	r.Greater(len(stream), 100)
	full := listener.do(http.MethodGet, path+"/stream", nil)
	r.Equal(http.StatusOK, full.status)
	r.Equal("audio/mpeg", full.header.Get("Content-Type"))
	r.Equal("bytes", full.header.Get("Accept-Ranges"))
	r.Equal(strconv.Itoa(len(stream)), full.header.Get("Content-Length"))
	r.Equal(stream, full.body)

	c := *listener
	for _, part := range []struct {
		value      string
		start, end int
	}{
		{"bytes=10-39", 10, 40},
		{"bytes=100-", 100, len(stream)},
		{"bytes=-20", len(stream) - 20, len(stream)},
	} {
		c.headers = map[string]string{"Range": part.value}
		res := c.do(http.MethodGet, path+"/stream", nil)
		r.Equal(http.StatusPartialContent, res.status)
		r.Equal(fmt.Sprintf("bytes %d-%d/%d", part.start, part.end-1, len(stream)), res.header.Get("Content-Range"))
		r.Equal(strconv.Itoa(part.end-part.start), res.header.Get("Content-Length"))
		r.Equal(stream[part.start:part.end], res.body)
	}
	c.headers = map[string]string{"Range": fmt.Sprintf("bytes=%d-", len(stream))}
	outside := c.do(http.MethodGet, path+"/stream", nil)
	r.Equal(http.StatusRequestedRangeNotSatisfiable, outside.status)
	r.Equal(fmt.Sprintf("bytes */%d", len(stream)), outside.header.Get("Content-Range"))

	r.Equal(http.StatusNoContent, listener.do(http.MethodPost, path+"/plays", map[string]int{"ms_listened": card.DurationMs}).status)
	page := decode[g.ListHistory200Reply](s, listener.do(http.MethodGet, "/api/v1/me/history", nil), http.StatusOK)
	r.Len(page.Items, 1)
	r.Equal(card, page.Items[0].Track)
}

func (s *HttpHandlersTestSuite) TestHistory() {
	r := s.Require()
	api := s.newAPI()
	admin := s.adminClient(api)
	user := api.login(s.createUser(models.UserRoleUser))
	album := s.createAlbum(admin)
	first := s.createTrack(admin, album, 1)
	second := s.createTrack(admin, album, 2)
	const history = "/api/v1/me/history"
	play := func(id uuid.UUID, body any) int {
		return user.do(http.MethodPost, "/api/v1/tracks/"+id.String()+"/plays", body).status
	}
	list := func(c *testClient, query string) g.ListHistory200Reply {
		return decode[g.ListHistory200Reply](s, c.do(http.MethodGet, history+query, nil), http.StatusOK)
	}
	body := map[string]int{"ms_listened": 250}
	r.Equal(http.StatusNotFound, play(first.Id, body))
	s.setCover(album.Id)
	s.exec("UPDATE tracks SET status='ready',duration_ms=1500")
	publish := albumPath(album.Id, "/publish")
	r.Equal(http.StatusOK, admin.do(http.MethodPost, publish, map[string]any{"published_at": time.Now().Add(time.Hour)}).status)
	r.Equal(http.StatusNotFound, play(first.Id, body))
	r.Equal(http.StatusOK, admin.do(http.MethodPost, publish, nil).status)
	r.Equal(http.StatusNotFound, play(uuid.New(), body))
	r.Equal(http.StatusNotFound, user.do(http.MethodGet, "/api/v1/tracks/"+first.Id.String()+"/stream", nil).status)
	for _, bad := range []rawBody{`{}`, `{"ms_listened":null}`, `{"ms_listened":-1}`, `{"ms_listened":2147483648}`} {
		r.Equal(http.StatusUnprocessableEntity, play(first.Id, bad))
	}
	r.Equal([]g.HistoryItem{}, list(user, "").Items)
	r.Equal(http.StatusNoContent, play(first.Id, map[string]int{"ms_listened": 0}))
	r.Equal(http.StatusNoContent, play(second.Id, body))
	r.Equal(http.StatusNoContent, play(first.Id, body))
	r.Equal(500, s.queryInt("SELECT sum(ms_listened) FROM listening_history"))
	r.Empty(list(admin, "").Items)
	all := list(user, "")
	r.Len(all.Items, 3)
	r.Equal(first.Id, all.Items[0].Track.Id)
	r.Equal(second.Id, all.Items[1].Track.Id)
	r.Equal(first.Id, all.Items[2].Track.Id)
	r.True(all.Items[0].PlayedAt.After(all.Items[1].PlayedAt))

	// Два разных трека в один момент не должны теряться на границе страниц.
	s.exec("UPDATE listening_history SET played_at=now()-interval '1 day' WHERE ms_listened=250")
	page := list(user, "?limit=2")
	r.Len(page.Items, 2)
	r.NotNil(page.NextCursor)
	next := list(user, "?limit=2&cursor="+url.QueryEscape(*page.NextCursor))
	r.Len(next.Items, 1)
	r.Nil(next.NextCursor)
	r.True(page.Items[1].PlayedAt.Equal(next.Items[0].PlayedAt))
	r.NotEqual(page.Items[1].Track.Id, next.Items[0].Track.Id)
	for _, query := range []string{"?limit=0", "?limit=101", "?cursor=bad"} {
		r.Equal(http.StatusUnprocessableEntity, user.do(http.MethodGet, history+query, nil).status)
	}
	r.Equal(http.StatusOK, admin.do(http.MethodPost, albumPath(album.Id, "/unpublish"), nil).status)
	r.Empty(list(user, "").Items)
	r.Equal(http.StatusNotFound, play(first.Id, body))
}
