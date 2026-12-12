package view_models

import (
	"time"

	"github.com/google/uuid"
)

type Artist struct {
	ID         uuid.UUID
	Name       string
	Bio        string
	AvatarKey  *string
	IsFollowed bool
}

type ArtistRef struct {
	ID   uuid.UUID
	Name string
}

type Album struct {
	ID          uuid.UUID
	Title       string
	Type        string
	ReleaseDate *time.Time
	PublishedAt time.Time
	CoverKey    *string
	Artists     []ArtistRef
	TrackCount  int
	IsLiked     bool
}

type TrackArtist struct {
	ID   uuid.UUID
	Name string
	Role string
}

type Track struct {
	ID              uuid.UUID
	Title           string
	DurationMs      int
	DiscNo          int
	TrackNo         int
	Explicit        bool
	Artists         []TrackArtist
	AlbumID         uuid.UUID
	AlbumTitle      string
	CoverKey        *string
	IsLiked         bool
	LyricsLanguages []string
}

type Search struct {
	Artists []Artist
	Albums  []Album
	Tracks  []Track
}
