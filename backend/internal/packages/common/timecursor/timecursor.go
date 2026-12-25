// Package timecursor кодирует курсор для выборок, упорядоченных по времени и UUID.
package timecursor

import (
	"encoding/base64"
	"encoding/binary"
	"time"

	"github.com/google/uuid"
)

func Encode(at time.Time, id uuid.UUID) string {
	buf := binary.BigEndian.AppendUint64(nil, uint64(at.UnixMicro()))

	return base64.RawURLEncoding.EncodeToString(append(buf, id[:]...))
}

func Decode(cursor string) (time.Time, uuid.UUID, bool) {
	const size = 8 + 16
	if len(cursor) != base64.RawURLEncoding.EncodedLen(size) {
		return time.Time{}, uuid.Nil, false
	}

	buf, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil || len(buf) != size {
		return time.Time{}, uuid.Nil, false
	}

	var micros int64
	if _, err := binary.Decode(buf, binary.BigEndian, &micros); err != nil {
		return time.Time{}, uuid.Nil, false
	}
	at := time.UnixMicro(micros).UTC()
	id := uuid.UUID(buf[8:])
	if at.Year() < 1 || at.Year() > 9999 || id == uuid.Nil {
		return time.Time{}, uuid.Nil, false
	}

	return at, id, true
}
