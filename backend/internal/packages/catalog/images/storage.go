package images

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	_ "image/png"
	"io"
	"os"
	"path/filepath"
	"strconv"

	"github.com/google/uuid"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/usecases"
	"go.uber.org/zap"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const maxPixels = 25_000_000

type Storage struct {
	Dir      string
	MaxBytes int64
}

func (s Storage) Save(id uuid.UUID, body io.Reader, format string) error {
	if format != "jpeg" && format != "png" && format != "webp" {
		return usecases.ErrImageFormat
	}
	data, err := io.ReadAll(io.LimitReader(body, s.MaxBytes+1))
	if err != nil {
		return fmt.Errorf("read image: %w", err)
	}
	if int64(len(data)) > s.MaxBytes {
		return usecases.ErrImageSize
	}
	cfg, kind, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || kind != format || cfg.Width <= 0 || cfg.Height <= 0 {
		return usecases.ErrImageFormat
	}
	if cfg.Width > maxPixels/cfg.Height {
		return usecases.ErrImageSize
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return usecases.ErrImageFormat
	}

	if err := os.MkdirAll(s.Dir, 0700); err != nil {
		return fmt.Errorf("create images root: %w", err)
	}
	dir := filepath.Join(s.Dir, id.String())
	if err := os.Mkdir(dir, 0700); err != nil {
		return fmt.Errorf("create image directory: %w", err)
	}
	for _, size := range []int{96, 300, 640} {
		if err := writeVariant(filepath.Join(dir, strconv.Itoa(size)+".jpg"), src, size); err != nil {
			s.Remove(id)
			return fmt.Errorf("save variant %d: %w", size, err)
		}
	}
	return nil
}

func writeVariant(path string, src image.Image, size int) error {
	bounds := src.Bounds()
	side := min(bounds.Dx(), bounds.Dy())
	start := bounds.Min.Add(image.Pt((bounds.Dx()-side)/2, (bounds.Dy()-side)/2))
	square := image.Rect(0, 0, side, side).Add(start)
	dst := image.NewRGBA(image.Rect(0, 0, size, size))
	draw.Draw(dst, dst.Bounds(), image.White, image.Point{}, draw.Src)
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, square, draw.Over, nil)
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return fmt.Errorf("create variant: %w", err)
	}
	return errors.Join(jpeg.Encode(file, dst, &jpeg.Options{Quality: 90}), file.Close())
}

func (s Storage) Read(id uuid.UUID, size int) ([]byte, error) {
	data, err := os.ReadFile(filepath.Join(s.Dir, id.String(), strconv.Itoa(size)+".jpg"))
	if errors.Is(err, os.ErrNotExist) {
		return nil, usecases.ErrImageNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("read image variant: %w", err)
	}
	return data, nil
}

func (s Storage) Remove(id uuid.UUID) {
	if err := os.RemoveAll(filepath.Join(s.Dir, id.String())); err != nil {
		zap.L().Warn("remove image variants", zap.Error(err))
	}
}
