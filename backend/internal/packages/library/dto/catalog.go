package dto

import (
	"time"

	"github.com/google/uuid"
)

type Cursor struct {
	PublishedAt time.Time
	ID          uuid.UUID
}

type AlbumsQuery struct {
	UserID   uuid.UUID
	ArtistID *uuid.UUID
	After    *Cursor
	Limit    int
}

type SearchQuery struct {
	UserID uuid.UUID
	Text   string
	Limit  int
}
