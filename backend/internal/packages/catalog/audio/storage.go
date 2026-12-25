package audio

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/dto"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/usecases"
	"go.uber.org/zap"
)

const (
	fileMode        = 0o600
	headerSize      = 12
	dirMode         = 0o700
	microsPerMillis = 1000
)

type Storage struct {
	Dir      string
	MaxBytes int64
}

func format(header []byte) string {
	if len(header) < headerSize {
		return ""
	}
	switch {
	case string(header[:4]) == "fLaC":
		return "flac"
	case string(header[:4]) == "RIFF" && string(header[8:12]) == "WAVE":
		return "wav"
	case string(header[4:8]) == "ftyp" && string(header[8:12]) == "M4A ":
		return "m4a"
	case string(header[:3]) == "ID3" ||
		(header[0] == 0xff && header[1]&0xe6 == 0xe2 && header[1]&0x18 != 8 && header[2]&0xf0 != 0xf0 && header[2]&12 != 12):
		return "mp3"
	}
	return ""
}

func (s Storage) Save(id uuid.UUID, body io.Reader) (dto.AudioFile, error) {
	reader := bufio.NewReader(io.LimitReader(body, s.MaxBytes+1))
	header, err := reader.Peek(headerSize)
	if err != nil && !errors.Is(err, io.EOF) {
		return dto.AudioFile{}, fmt.Errorf("read header: %w", err)
	}
	ext := format(header)
	if ext == "" {
		return dto.AudioFile{}, usecases.ErrAudioFormat
	}
	if err := os.MkdirAll(s.Dir, dirMode); err != nil {
		return dto.AudioFile{}, fmt.Errorf("create audio directory: %w", err)
	}
	key := id.String() + "." + ext
	root, err := os.OpenRoot(s.Dir)
	if err != nil {
		return dto.AudioFile{}, fmt.Errorf("open audio directory: %w", err)
	}
	defer func() { _ = root.Close() }()
	file, err := root.OpenFile(key, os.O_WRONLY|os.O_CREATE|os.O_EXCL, fileMode)
	if err != nil {
		return dto.AudioFile{}, fmt.Errorf("create source: %w", err)
	}
	size, err := io.Copy(file, reader)
	err = errors.Join(err, file.Close())
	if err != nil || size > s.MaxBytes {
		s.Remove(key)
		if size > s.MaxBytes {
			return dto.AudioFile{}, usecases.ErrAudioSize
		}
		return dto.AudioFile{}, fmt.Errorf("write source: %w", err)
	}
	return dto.AudioFile{ID: id, Key: key, Format: ext, Size: size}, nil
}

func (s Storage) Remove(key string) {
	if !filepath.IsLocal(key) {
		return
	}
	if err := os.Remove(filepath.Join(s.Dir, key)); err != nil && !errors.Is(err, os.ErrNotExist) {
		zap.L().Warn("remove audio file", zap.Error(err))
	}
}

func (s Storage) Encode(ctx context.Context, id uuid.UUID, source string) (dto.AudioFile, int, error) {
	if !filepath.IsLocal(source) || filepath.Base(source) != source {
		return dto.AudioFile{}, 0, errors.New("invalid source key")
	}
	demuxer := strings.TrimPrefix(filepath.Ext(source), ".")
	switch demuxer {
	case "m4a":
		demuxer = "mov"
	case "wav", "flac", "mp3":
	default:
		return dto.AudioFile{}, 0, errors.New("invalid source format")
	}
	key := id.String() + ".mp3"
	path := filepath.Join(s.Dir, key)
	const bitrate = 192
	// Принудительный демультиплексор исключает автоматическое открытие плейлистов.
	// #nosec G204 -- фиксированный FFmpeg без shell, формат из разрешённого списка, локальные имена файлов.
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-n", "-v", "error", "-xerror", "-progress", "pipe:1",
		"-protocol_whitelist", "file", "-f", demuxer, "-i", filepath.Join(s.Dir, source),
		"-map", "0:a:0", "-map_metadata", "-1", "-ac", "2", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", strconv.Itoa(bitrate)+"k", path)
	output, err := cmd.Output()
	if err != nil {
		s.Remove(key)
		return dto.AudioFile{}, 0, fmt.Errorf("encode audio: %w", err)
	}
	var duration int
	for line := range strings.Lines(string(output)) {
		if value, ok := strings.CutPrefix(line, "out_time_us="); ok {
			us, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
			if err == nil {
				duration = int(us / microsPerMillis)
			}
		}
	}
	info, err := os.Stat(path)
	if err != nil || duration <= 0 || duration > 2147483647 || info.Size() == 0 {
		s.Remove(key)
		return dto.AudioFile{}, 0, errors.New("invalid encoded audio")
	}
	return dto.AudioFile{ID: id, Key: key, Format: "mp3", Size: info.Size(), BitrateKbps: new(bitrate)}, duration, nil
}
