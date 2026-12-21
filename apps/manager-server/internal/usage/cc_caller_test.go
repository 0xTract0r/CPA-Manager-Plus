package usage

import (
	"strings"
	"testing"
)

func TestPrivateCCCallerIdentity(t *testing.T) {
	hash := hashString("synthetic-private-client")
	const id = "codex:01a26493-667a-7aff-b4ed-33bdf1a3a34c"
	const prefix = "ccbridge:cc-1214-sol:sha256:"
	for _, tc := range []struct{ source, alias, label, want string }{
		{"compute-cheap", "cc-1214-sol", prefix + hash, hash},
		{"private-route", "assistant", "ccbridge:assistant:sha256:" + hash, hash},
		{"private-route", "assistant", prefix + hash, hashString(prefix + hash)},
		{"compute-cheap", "cc-1214-sol", prefix + "bad", hashString(prefix + "bad")},
		{"codex", "cc-1214-sol", prefix + hash, hashString(prefix + hash)},
		{"compute-cheap", "ordinary", prefix + hash, hashString(prefix + hash)},
		{"compute-cheap", "cc-1214-sol", "ordinary", hashString("ordinary")},
	} {
		raw := []byte(`{"provider":"compute-cheap","source":"` + tc.source + `","model":"deepseek-v4.1-flash-1214-uncensored","alias":"` + tc.alias + `","api_key":"` + tc.label + `","ttft_ms":73,"session_id":"` + id + `","timestamp":"2026-12-20T19:41:51Z"}`)
		event, err := NormalizeRaw(raw)
		if err != nil {
			t.Fatal(err)
		}
		detail := map[string]any{"source": tc.source, "requested_model": tc.alias, "timestamp": "2026-12-20T19:41:51Z", "ttft_ms": float64(73), "session_id": id}
		imported, err := eventFromLegacyDetail(tc.label, "", "", "deepseek-v4.1-flash-1214-uncensored", detail, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range []Event{event, imported} {
			if e.APIKeyHash != tc.want || e.TTFTMS == nil || *e.TTFTMS != 73 || SessionIDFromRawJSON(e.RawJSON) != id || strings.Contains(e.RawJSON, "ccbridge:") {
				t.Error("identity, privacy, conversation or latency mismatch")
			}
		}
	}
}
