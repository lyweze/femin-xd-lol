//go:build tests

package httpserver

import (
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/google/uuid"
	g "github.com/lyweze/femin-xd-lol/backend/gen/serveradminhttp"
)

const testAudioMaxBytes = 2 << 20

func (s *HttpHandlersTestSuite) TestAudioProcessing() {
	for _, ext := range []string{"wav", "flac", "mp3", "m4a"} {
		s.Run(ext, func() {
			r := s.Require()
			api := s.newAPI()
			c := s.adminClient(api)
			album := s.createAlbum(c)
			track := s.createTrack(c, album, 1)
			path := adminTracks + "/" + track.Id.String()
			fixture := filepath.Join(s.T().TempDir(), "source."+ext)
			output, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=1", fixture).CombinedOutput()
			r.NoError(err, string(output))
			data, err := os.ReadFile(fixture)
			r.NoError(err)
			c.headers = map[string]string{"Content-Type": "audio/" + ext}
			res := c.do(http.MethodPut, path+"/audio", rawBody(data))
			accepted := decode[g.AdminTrackReply](s, res, 202).Track
			r.EqualValues("processing", accepted.Status)
			r.Len(accepted.Files, 1)
			r.Equal(ext, accepted.Files[0].Format)
			r.EqualValues(len(data), accepted.Files[0].SizeBytes)
			key := s.queryString("SELECT object_key FROM track_files")
			source, err := os.ReadFile(filepath.Join(api.audioDir, key))
			r.NoError(err)
			r.Equal(data, source)
			r.Equal(409, c.do(http.MethodPost, path+"/reprocess", nil).status)
			processed, err := api.catalog.ProcessAudio(s.T().Context())
			r.NoError(err)
			r.True(processed)
			ready := decode[g.AdminTrackReply](s, c.do(http.MethodGet, path, nil), 200).Track
			r.EqualValues("ready", ready.Status)
			r.NotNil(ready.DurationMs)
			r.InDelta(1000, *ready.DurationMs, 80)
			r.Len(ready.Files, 2)
			r.EqualValues("stream", ready.Files[1].Kind)
			r.Equal("mp3", ready.Files[1].Format)
			r.Equal("done", s.queryString("SELECT status FROM jobs"))
			old := filepath.Join(api.audioDir, s.queryString("SELECT object_key FROM track_files WHERE kind='stream'"))
			r.FileExists(old)
			processed, err = api.catalog.ProcessAudio(s.T().Context())
			r.NoError(err)
			r.False(processed)
			s.exec("UPDATE albums SET published_at=now()")
			r.Equal(409, c.do(http.MethodPut, path+"/audio", rawBody(data)).status)
			r.Equal(409, c.do(http.MethodPost, path+"/reprocess", nil).status)
			s.exec("UPDATE albums SET published_at=NULL")
			again := decode[g.AdminTrackReply](s, c.do(http.MethodPost, path+"/reprocess", nil), 202).Track
			r.Nil(again.DurationMs)
			r.Len(again.Files, 1)
			r.NoFileExists(old)
			r.Equal(key, s.queryString("SELECT object_key FROM track_files"))
		})
	}
}

func (s *HttpHandlersTestSuite) TestAudioErrors() {
	r := s.Require()
	api := s.newAPI()
	c := s.adminClient(api)
	track := s.createTrack(c, s.createAlbum(c), 1)
	path := adminTracks + "/" + track.Id.String()
	invalid := rawBody("RIFF0000WAVE" + strings.Repeat("x", 1<<20))
	r.Equal(415, c.do("PUT", path+"/audio", invalid).status)
	c.headers = map[string]string{"Content-Type": "audio/wav"}
	r.Equal(404, c.do("PUT", adminTracks+"/"+uuid.NewString()+"/audio", invalid).status)
	r.Equal(409, c.do("POST", path+"/reprocess", nil).status)
	r.Equal(415, c.do("PUT", path+"/audio", rawBody("not audio")).status)
	r.Equal(413, c.do("PUT", path+"/audio", invalid+invalid).status)
	s.exec("ALTER TABLE jobs ADD CONSTRAINT reject_audio CHECK (kind <> 'track_audio')")
	s.T().Cleanup(func() { s.exec("ALTER TABLE jobs DROP CONSTRAINT IF EXISTS reject_audio") })
	r.Equal(500, c.do("PUT", path+"/audio", invalid).status)
	s.exec("ALTER TABLE jobs DROP CONSTRAINT reject_audio")
	r.Equal("draft", s.queryString("SELECT status FROM tracks"))
	r.Zero(s.queryInt("SELECT count(*) FROM track_files"))
	files, err := os.ReadDir(api.audioDir)
	r.NoError(err)
	r.Empty(files)
	r.Equal(202, c.do("PUT", path+"/audio", invalid).status)
	processed, err := api.catalog.ProcessAudio(s.T().Context())
	r.True(processed)
	r.Error(err)
	failed := decode[g.AdminTrackReply](s, c.do("GET", path, nil), 200).Track
	r.EqualValues("failed", failed.Status)
	r.NotNil(failed.ProcessingError)
	r.Equal("failed", s.queryString("SELECT status FROM jobs"))
	source := filepath.Join(api.audioDir, s.queryString("SELECT object_key FROM track_files"))
	retry := decode[g.AdminTrackReply](s, c.do("PUT", path+"/audio", invalid), 202).Track
	r.Nil(retry.ProcessingError)
	r.NoFileExists(source)
}

func (s *HttpHandlersTestSuite) TestConcurrentAudioUpload() {
	r := s.Require()
	api := s.newAPI()
	c := s.adminClient(api)
	track := s.createTrack(c, s.createAlbum(c), 1)
	path := adminTracks + "/" + track.Id.String() + "/audio"
	c.headers = map[string]string{"Content-Type": "audio/flac"}
	results := make(chan int, 2)
	for range 2 {
		go func(client testClient) { results <- client.do("PUT", path, rawBody("fLaC00000000")).status }(*c)
	}
	r.ElementsMatch([]int{202, 409}, []int{<-results, <-results})
	r.Equal(1, s.queryInt("SELECT count(*) FROM jobs"))
	files, err := os.ReadDir(api.audioDir)
	r.NoError(err)
	r.Len(files, 1)
}
