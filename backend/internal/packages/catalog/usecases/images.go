package usecases

import (
	"context"
	"errors"
	"fmt"
	"io"

	"github.com/google/uuid"
	"github.com/lyweze/femin-xd-lol/backend/internal/packages/catalog/dto"
)

const (
	ImageSmall  = 96
	ImageMedium = 300
	ImageLarge  = 640
)

var (
	ErrImageFormat   = errors.New("unsupported image format")
	ErrImageSize     = errors.New("image too large")
	ErrImageNotFound = errors.New("image not found")
)

type ImageStorage interface {
	Save(id uuid.UUID, body io.Reader, format string) error
	Read(id uuid.UUID, size int) ([]byte, error)
	Remove(id uuid.UUID)
}

type UploadImageIn struct {
	ID     uuid.UUID
	Body   io.Reader
	Format string
}

func (u *CatalogUsecases) UploadAlbumCover(ctx context.Context, in UploadImageIn) (UpdateAlbumOut, error) {
	var out UpdateAlbumOut
	err := u.replaceImage(ctx, in, func(r Repo, key string) (*string, error) {
		current, err := r.GetAlbum(ctx, dto.GetAlbumQuery{ID: in.ID, Lock: dto.LockUpdate})
		if err != nil {
			return nil, err
		}
		updated, err := r.UpdateAlbum(ctx, dto.UpdateAlbumCommand{
			ID: in.ID, CoverKey: &key, UpdatedAt: u.timeProvider.Now(),
		})
		if err != nil {
			return nil, err
		}
		out.Album = (&Presenter{}).Album(updated.Result)
		return current.Result.CoverKey(), nil
	})
	if err != nil {
		return UpdateAlbumOut{}, fmt.Errorf("replace cover: %w", err)
	}
	return out, nil
}

func (u *CatalogUsecases) UploadArtistAvatar(ctx context.Context, in UploadImageIn) (UpdateArtistOut, error) {
	var out UpdateArtistOut
	err := u.replaceImage(ctx, in, func(r Repo, key string) (*string, error) {
		current, err := r.GetArtist(ctx, dto.GetArtistQuery{ID: in.ID, Lock: dto.LockUpdate})
		if err != nil {
			return nil, err
		}
		updated, err := r.UpdateArtist(ctx, dto.UpdateArtistCommand{
			ID: in.ID, AvatarKey: &key, UpdatedAt: u.timeProvider.Now(),
		})
		if err != nil {
			return nil, err
		}
		out.Artist = (&Presenter{}).Artist(updated.Result)
		return current.Result.AvatarKey(), nil
	})
	if err != nil {
		return UpdateArtistOut{}, fmt.Errorf("replace avatar: %w", err)
	}
	return out, nil
}

// Все размеры готовим до захвата блокировки. Старые файлы нужны до успешного COMMIT.
func (u *CatalogUsecases) replaceImage(ctx context.Context, in UploadImageIn, update func(Repo, string) (*string, error)) error {
	key := u.uuidProvider.New()
	if err := u.images.Save(key, in.Body, in.Format); err != nil {
		return fmt.Errorf("save image: %w", err)
	}
	var old *string
	var updated bool
	err := u.repoHandler.WithTxRW(ctx, func(r Repo) error {
		var err error
		old, err = update(r, key.String())
		updated = err == nil
		return err
	})
	if err != nil {
		// При обрыве связи на COMMIT не знаем, какая версия осталась привязана.
		if !updated {
			u.images.Remove(key)
		}
		return fmt.Errorf("update image key: %w", err)
	}
	if old != nil {
		if id, err := uuid.Parse(*old); err == nil {
			u.images.Remove(id)
		}
	}
	return nil
}

func (u *CatalogUsecases) GetImage(id uuid.UUID, size int) ([]byte, error) {
	switch size {
	case ImageSmall, ImageMedium, ImageLarge:
		return u.images.Read(id, size)
	default:
		return nil, ErrImageNotFound
	}
}
