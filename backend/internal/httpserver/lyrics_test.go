//go:build tests

package httpserver

import (
	"net/http"
	"strings"
	"time"

	a "github.com/lyweze/femin-xd-lol/backend/gen/serveradminhttp"
	g "github.com/lyweze/femin-xd-lol/backend/gen/serverhttp"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/users/models"
)

func (s *HttpHandlersTestSuite) TestTrackLyrics() {
	r := s.Require()
	api := s.newAPI()
	admin := s.adminClient(api)
	user := api.login(s.createUser(models.UserRoleUser))
	album := s.createAlbum(admin)
	track := s.createTrack(admin, album, 1)
	path := trackPath(track.Id) + "/lyrics"
	public := "/api/v1/tracks/" + track.Id.String()
	list := func() []a.AdminLyrics {
		return decode[a.AdminListTrackLyrics200Reply](s, admin.do(http.MethodGet, path, nil), http.StatusOK).Items
	}

	r.Equal([]a.AdminLyrics{}, list())
	synced := a.AdminPutTrackLyricsRequest{
		Synced: new(true), Source: new("lrc"), OffsetMs: new(-50),
		Lines: []a.AdminLyricsLine{
			{StartMs: new(100), EndMs: new(500), Text: new("Раз"), Words: &[]a.AdminLyricsWord{{StartMs: new(100), EndMs: new(450), Text: new("Раз")}}},
			{StartMs: new(700), Text: new("Два")},
		},
	}
	ru := decode[a.AdminLyricsReply](s, admin.do(http.MethodPut, path+"/ru", synced), http.StatusOK).Lyrics
	r.Equal(synced.Lines, ru.Lines)
	r.Equal("Раз\nДва", s.queryString("SELECT plain_text FROM lyrics WHERE track_id = $1", track.Id))
	plain := a.AdminPutTrackLyricsRequest{Synced: new(false), Lines: []a.AdminLyricsLine{{StartMs: new(0), Text: new("One")}}}
	en := decode[a.AdminLyricsReply](s, admin.do(http.MethodPut, path+"/en", plain), http.StatusOK).Lyrics
	r.Equal([]a.AdminLyrics{en, ru}, list())
	card := decode[a.AdminTrackReply](s, admin.do(http.MethodGet, trackPath(track.Id), nil), http.StatusOK).Track
	r.Equal([]string{"en", "ru"}, card.LyricsLanguages)
	r.Equal(http.StatusNotFound, user.do(http.MethodGet, public+"/lyrics", nil).status)

	s.setCover(album.Id)
	s.exec("UPDATE tracks SET status='ready', duration_ms=2000 WHERE id=$1", track.Id)
	publish := albumPath(album.Id, "/publish")
	r.Equal(http.StatusOK, admin.do(http.MethodPost, publish, map[string]any{"published_at": time.Now().Add(time.Hour)}).status)
	r.Equal(http.StatusNotFound, user.do(http.MethodGet, public+"/lyrics?language=ru", nil).status)
	r.Equal(http.StatusOK, admin.do(http.MethodPost, publish, nil).status)
	published := decode[g.GetTrack200Reply](s, user.do(http.MethodGet, public, nil), http.StatusOK).Track
	r.Equal(card.LyricsLanguages, published.LyricsLanguages)

	get := func(query string) g.Lyrics {
		res := user.do(http.MethodGet, public+"/lyrics"+query, nil)
		r.NotContains(res.text(), `"source"`)
		r.NotContains(res.text(), `"updated_at"`)
		return decode[g.GetTrackLyrics200Reply](s, res, http.StatusOK).Lyrics
	}
	r.Equal("en", get("").Language)
	localized := get("?language=ru")
	r.Equal(-50, localized.OffsetMs)
	r.True(localized.Synced)
	r.Equal(&[]g.LyricsWord{{StartMs: 100, EndMs: 450, Text: "Раз"}}, localized.Lines[0].Words)
	r.Nil(localized.Lines[1].EndMs)
	r.Equal(http.StatusNotFound, user.do(http.MethodGet, public+"/lyrics?language=fr", nil).status)

	plain.Lines[0].Text = new("Новая версия")
	replaced := decode[a.AdminLyricsReply](s, admin.do(http.MethodPut, path+"/ru", plain), http.StatusOK).Lyrics
	r.Equal([]a.AdminLyrics{en, replaced}, list())
	r.Empty(replaced.Source)
	r.Zero(replaced.OffsetMs)
	r.False(replaced.Synced)
	r.Equal("Новая версия", s.queryString("SELECT plain_text FROM lyrics WHERE track_id=$1 AND language='ru'", track.Id))
	r.Equal(http.StatusNoContent, admin.do(http.MethodDelete, path+"/en", nil).status)
	r.Equal(http.StatusNotFound, admin.do(http.MethodDelete, path+"/en", nil).status)
	r.Equal("ru", get("").Language)
	r.Equal(http.StatusNoContent, admin.do(http.MethodDelete, path+"/ru", nil).status)
	r.Empty(list())
	r.Equal(http.StatusNotFound, user.do(http.MethodGet, public+"/lyrics", nil).status)
}

func (s *HttpHandlersTestSuite) TestTrackLyricsErrors() {
	r := s.Require()
	admin := s.adminClient(s.newAPI())
	track := s.createTrack(admin, s.createAlbum(admin), 1)
	path := trackPath(track.Id) + "/lyrics"
	valid := a.AdminPutTrackLyricsRequest{Synced: new(false), Lines: []a.AdminLyricsLine{{StartMs: new(0), Text: new("One")}}}
	for _, language := range []string{"a", "abcdefghi"} {
		r.Equal(http.StatusUnprocessableEntity, admin.do(http.MethodPut, path+"/"+language, valid).status)
	}
	for _, body := range []rawBody{
		`{"lines":[{"text":"a","start_ms":0}]}`,
		`{"synced":false,"lines":[]}`,
		`{"synced":true,"lines":[{"start_ms":1}]}`,
		`{"synced":true,"lines":[{"text":"a"}]}`,
		`{"synced":true,"lines":[{"start_ms":-1,"text":"a"}]}`,
		`{"synced":true,"lines":[{"start_ms":100,"end_ms":50,"text":"a"}]}`,
		`{"synced":true,"lines":[{"start_ms":0,"text":"a","words":[{"start_ms":50,"end_ms":20,"text":"a"}]}]}`,
		`{"synced":true,"lines":[{"start_ms":0,"text":"a","words":[{}]}]}`,
	} {
		res := admin.do(http.MethodPut, path+"/en", body)
		r.Equal(http.StatusUnprocessableEntity, res.status, res.text())
	}
	for _, body := range []a.AdminPutTrackLyricsRequest{
		{Synced: new(false), Lines: valid.Lines, Source: new(strings.Repeat("я", 256))},
		{Synced: new(false), Lines: valid.Lines, OffsetMs: new(1 << 32)},
	} {
		r.Equal(http.StatusUnprocessableEntity, admin.do(http.MethodPut, path+"/en", body).status)
	}
	r.Zero(s.queryInt("SELECT count(*) FROM lyrics"))
	r.Equal(http.StatusOK, admin.do(http.MethodPut, path+"/en", valid).status)
	r.Equal(http.StatusNoContent, admin.do(http.MethodDelete, trackPath(track.Id), nil).status)
	r.Equal(http.StatusNotFound, admin.do(http.MethodGet, path, nil).status)
	r.Equal(http.StatusNotFound, admin.do(http.MethodPut, path+"/en", valid).status)
	r.Equal(http.StatusNotFound, admin.do(http.MethodDelete, path+"/en", nil).status)
}
