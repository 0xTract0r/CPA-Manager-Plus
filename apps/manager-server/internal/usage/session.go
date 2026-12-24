package usage

import (
	"encoding/json"
	"strings"
)

func SessionIDFromRawJSON(raw string) string {
	var record struct {
		SessionID string `json:"session_id"`
		Detail    struct {
			SessionID string `json:"session_id"`
		} `json:"detail"`
	}
	if json.Unmarshal([]byte(raw), &record) != nil {
		return ""
	}
	id := strings.TrimSpace(record.SessionID)
	if id == "" {
		id = strings.TrimSpace(record.Detail.SessionID)
	}
	if len(id) > 256 {
		return ""
	}
	return id
}
