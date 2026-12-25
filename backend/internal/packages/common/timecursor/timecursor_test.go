//go:build tests

package timecursor

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

func TestCursorRoundTrip(t *testing.T) {
	t.Parallel()
	id := uuid.New()
	for _, at := range []time.Time{{}, time.UnixMicro(-1), time.UnixMicro(0), time.UnixMicro(123456789)} {
		decoded, gotID, ok := Decode(Encode(at, id))
		require.True(t, ok)
		require.Equal(t, at.UTC(), decoded)
		require.Equal(t, id, gotID)
	}
}
