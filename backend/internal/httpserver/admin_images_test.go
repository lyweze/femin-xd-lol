//go:build tests

package httpserver

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/jpeg"
	"image/png"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/google/uuid"
	g "github.com/lyweze/femin-xd-lol/backend/gen/serveradminhttp"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/users/models"
)

const testImageMaxBytes = 2 << 20

func (s *HttpHandlersTestSuite) imagePNG() rawBody {
	var buf bytes.Buffer
	s.Require().NoError(png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 32, 24))))
	return rawBody(buf.String())
}

func (s *HttpHandlersTestSuite) uploadCover(c *testClient, albumID uuid.UUID) g.AdminAlbum {
	client := *c
	client.headers = map[string]string{"Content-Type": "image/png"}
	res := client.do(http.MethodPut, albumPath(albumID, "/cover"), s.imagePNG())
	return decode[g.AdminAlbumReply](s, res, http.StatusOK).Album
}

func (s *HttpHandlersTestSuite) checkVariants(c *testClient, links *g.Image) {
	r := s.Require()
	r.NotNil(links)
	for size, path := range map[int]string{96: links.SmallUrl, 300: links.MediumUrl, 640: links.LargeUrl} {
		res := c.do(http.MethodGet, path, nil)
		r.Equal(http.StatusOK, res.status)
		r.Equal("image/jpeg", res.header.Get("Content-Type"))
		img, err := jpeg.Decode(bytes.NewReader(res.body))
		r.NoError(err)
		r.Equal(image.Rect(0, 0, size, size), img.Bounds())
	}
}

func (s *HttpHandlersTestSuite) TestReleaseWithCover() {
	r := s.Require()
	api := s.newAPI()
	c := s.adminClient(api)
	artist := s.createArtist(c)
	album := s.createAlbum(c, artist.Id)
	cover := s.uploadCover(c, album.Id).Cover
	r.NotNil(cover)
	track := s.createTrack(c, album, 1)
	fixture := filepath.Join(s.T().TempDir(), "source.wav")
	output, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=1", fixture).CombinedOutput()
	r.NoError(err, string(output))
	data, err := os.ReadFile(fixture)
	r.NoError(err)
	c.headers = map[string]string{"Content-Type": "audio/wav"}
	res := c.do(http.MethodPut, adminTracks+"/"+track.Id.String()+"/audio", rawBody(data))
	r.Equal(http.StatusAccepted, res.status, res.text())
	c.headers = nil
	r.Equal(http.StatusConflict, c.do(http.MethodPost, albumPath(album.Id, "/publish"), nil).status)
	processed, err := api.catalog.ProcessAudio(s.T().Context())
	r.NoError(err)
	r.True(processed)
	published := decode[g.AdminAlbumReply](s, c.do(http.MethodPost, albumPath(album.Id, "/publish"), nil), http.StatusOK).Album
	r.NotNil(published.PublishedAt)
	r.Equal(cover, published.Cover)
	listener := api.login(s.createUser(models.UserRoleUser))
	s.checkVariants(listener, published.Cover)
	s.checkPlayback(listener, track.Id)
	r.Equal(http.StatusOK, c.do(http.MethodPost, albumPath(album.Id, "/unpublish"), nil).status)
	r.Equal(http.StatusNotFound, listener.do(http.MethodGet, "/api/v1/tracks/"+track.Id.String()+"/stream", nil).status)
}

func (s *HttpHandlersTestSuite) TestArtistAvatar() {
	r := s.Require()
	api := s.newAPI()
	c := s.adminClient(api)
	artist := s.createArtist(c)
	path := adminArtists + "/" + artist.Id.String()
	// Одноцветный WebP 16x16.
	data, err := base64.StdEncoding.DecodeString("UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoQABAAAgA0JaACdLoB+AADsAD+8Oj3/yC5YXXI1/8gP+QH/ID/+PIAAAA=")
	r.NoError(err)
	c.headers = map[string]string{"Content-Type": "image/webp"}
	updated := decode[g.AdminArtistReply](s, c.do(http.MethodPut, path+"/avatar", rawBody(data)), http.StatusOK).Artist
	s.checkVariants(c, updated.Avatar)
	r.Equal(updated.Avatar, decode[g.AdminArtistReply](s, c.do(http.MethodGet, path, nil), http.StatusOK).Artist.Avatar)
	r.Equal(http.StatusNotFound, c.do(http.MethodPut, adminArtists+"/"+uuid.NewString()+"/avatar", rawBody(data)).status)
	r.Equal(http.StatusNotFound, c.do(http.MethodGet, "/api/v1/images/"+uuid.NewString()+"/96", nil).status)
	r.Equal(http.StatusNotFound, c.do(http.MethodGet, strings.TrimSuffix(updated.Avatar.SmallUrl, "96")+"128", nil).status)
	var buf bytes.Buffer
	r.NoError(jpeg.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 32, 24)), nil))
	c.headers = map[string]string{"Content-Type": "image/jpeg"}
	replaced := decode[g.AdminArtistReply](s, c.do(http.MethodPut, path+"/avatar", rawBody(buf.String())), http.StatusOK).Artist
	s.checkVariants(c, replaced.Avatar)
	r.NotEqual(updated.Avatar, replaced.Avatar)
	r.Equal(http.StatusNotFound, c.do(http.MethodGet, updated.Avatar.SmallUrl, nil).status)
}

func (s *HttpHandlersTestSuite) TestCoverErrors() {
	r := s.Require()
	api := s.newAPI()
	c := s.adminClient(api)
	album := s.createAlbum(c)
	cover := s.uploadCover(c, album.Id).Cover
	path := albumPath(album.Id, "/cover")
	body := s.imagePNG()
	r.Equal(http.StatusUnsupportedMediaType, c.do(http.MethodPut, path, body).status)
	c.headers = map[string]string{"Content-Type": "image/png"}
	r.Equal(http.StatusUnsupportedMediaType, c.do(http.MethodPut, path, rawBody("bad png")).status)
	r.Equal(http.StatusNotFound, c.do(http.MethodPut, albumPath(uuid.New(), "/cover"), body).status)
	r.Equal(http.StatusRequestEntityTooLarge, c.do(http.MethodPut, path, body+rawBody(strings.Repeat("x", testImageMaxBytes))).status)
	// Валидный IHDR с завышенными размерами отклоняется до распаковки пикселей.
	large := []byte(body)
	binary.BigEndian.PutUint32(large[16:20], 6000)
	binary.BigEndian.PutUint32(large[20:24], 6000)
	binary.BigEndian.PutUint32(large[29:33], crc32.ChecksumIEEE(large[12:29]))
	r.Equal(http.StatusRequestEntityTooLarge, c.do(http.MethodPut, path, rawBody(large)).status)
	s.exec("ALTER TABLE albums ADD CONSTRAINT reject_cover CHECK (cover_key IS NULL) NOT VALID")
	s.T().Cleanup(func() { s.exec("ALTER TABLE albums DROP CONSTRAINT IF EXISTS reject_cover") })
	r.Equal(http.StatusInternalServerError, c.do(http.MethodPut, path, body).status)
	dirs, err := os.ReadDir(api.imageDir)
	r.NoError(err)
	r.Len(dirs, 1)
	current := decode[g.AdminGetAlbum200Reply](s, c.do(http.MethodGet, albumPath(album.Id, ""), nil), http.StatusOK)
	r.Equal(cover, current.Album.Cover)
	s.checkVariants(c, cover)
}
