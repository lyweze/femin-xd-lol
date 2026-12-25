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

const (
	fileMode    = 0o600
	maxPixels   = 25_000_000
	dirMode     = 0o700
	jpegQuality = 90
)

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

	if err := os.MkdirAll(s.Dir, dirMode); err != nil {
		return fmt.Errorf("create images root: %w", err)
	}
	dir := filepath.Join(s.Dir, id.String())
	if err := os.Mkdir(dir, dirMode); err != nil {
		return fmt.Errorf("create image directory: %w", err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		s.Remove(id)
		return fmt.Errorf("open image directory: %w", err)
	}
	defer func() { _ = root.Close() }()
	for _, size := range []int{usecases.ImageSmall, usecases.ImageMedium, usecases.ImageLarge} {
		if err := writeVariant(root, src, size); err != nil {
			s.Remove(id)
			return fmt.Errorf("save variant %d: %w", size, err)
		}
	}
	return nil
}

func writeVariant(root *os.Root, src image.Image, size int) error {
	bounds := src.Bounds()
	side := min(bounds.Dx(), bounds.Dy())
	const halves = 2
	start := bounds.Min.Add(image.Pt((bounds.Dx()-side)/halves, (bounds.Dy()-side)/halves))
	square := image.Rect(0, 0, side, side).Add(start)
	dst := image.NewRGBA(image.Rect(0, 0, size, size))
	draw.Draw(dst, dst.Bounds(), image.White, image.Point{}, draw.Src)
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, square, draw.Over, nil)
	file, err := root.OpenFile(strconv.Itoa(size)+".jpg", os.O_WRONLY|os.O_CREATE|os.O_EXCL, fileMode)
	if err != nil {
		return fmt.Errorf("create variant: %w", err)
	}
	return errors.Join(jpeg.Encode(file, dst, &jpeg.Options{Quality: jpegQuality}), file.Close())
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
