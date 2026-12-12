package dto

import (
	"time"

	"github.com/google/uuid"
)

type RecordPlayCommand struct {
	UserID     uuid.UUID
	TrackID    uuid.UUID
	MsListened int
}

type HistoryPosition struct {
	PlayedAt time.Time
	TrackID  uuid.UUID
}

type HistoryQuery struct {
	UserID uuid.UUID
	Before *HistoryPosition
	Limit  int
}
