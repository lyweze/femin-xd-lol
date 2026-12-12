package dto

import (
	"github.com/google/uuid"
	"time"
)

type AudioFile struct {
	ID          uuid.UUID
	Key, Format string
	Size        int64
	BitrateKbps *int
}

type QueueAudioCommand struct {
	TrackID, JobID uuid.UUID
	Source         *AudioFile
	Now            time.Time
}

type AudioJob struct {
	ID, TrackID uuid.UUID
	Attempt     int
	SourceKey   string
}

type FinishAudioCommand struct {
	Job        AudioJob
	Stream     *AudioFile
	DurationMs int
	Failure    string
	Now        time.Time
}
