package dto

import (
	"time"

	"github.com/google/uuid"
)

// Line и Word хранятся в lyrics.lines как JSONB.
type Word struct {
	EndMs   int    `json:"end_ms"`
	StartMs int    `json:"start_ms"`
	Text    string `json:"text"`
}

type Line struct {
	StartMs int    `json:"start_ms"`
	EndMs   *int   `json:"end_ms,omitempty"`
	Text    string `json:"text"`
	Words   []Word `json:"words"`
}

type Lyrics struct {
	Language  string    `json:"language"`
	Synced    bool      `json:"synced"`
	OffsetMs  int       `json:"offset_ms"`
	Lines     []Line    `json:"lines"`
	Source    string    `json:"source"`
	UpdatedAt time.Time `json:"updated_at"`
}

type PutCommand struct {
	TrackID   uuid.UUID
	Lyrics    Lyrics
	PlainText string
}
