package httpapi

import (
	"encoding/json"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
	"net/http"
	"testing"
)

func TestConversationTitlesAuthorizationAndWhitelist(t *testing.T) {
	h := newTestHandler(t, "", false)
	body := `{"items":[{"session_id":"codex:00000000-0000-0000-0000-000000000001","title":"标题","updated_at_ms":1}]}`
	testutil.RequireStatus(t, testutil.Request(t, h, http.MethodPut, "/usage-service/conversation-titles", body, ""), http.StatusUnauthorized)
	testutil.RequireStatus(t, testutil.Request(t, h, http.MethodPut, "/usage-service/conversation-titles", body, testutil.AdminKey), http.StatusOK)
	testutil.RequireStatus(t, testutil.Request(t, h, http.MethodPut, "/usage-service/conversation-titles", `{"items":[],"prompt":"must reject"}`, testutil.AdminKey), http.StatusBadRequest)
}

func TestConversationTitlesPolicy(t *testing.T) {
	h := newTestHandler(t, "", false)
	const path = "/usage-service/conversation-titles"
	for _, method := range []string{"GET", "POST"} {
		testutil.RequireStatus(t, testutil.Request(t, h, method, path, "", ""), 401)
	}
	for _, body := range []string{`{"mode":"luna","caller_hash":"bad"}`, `{"mode":"luna"}`, `{"mode":"manual","items":[]}`, `{"mode":"import","prompt":"no"}`} {
		testutil.RequireStatus(t, testutil.Request(t, h, "POST", path, body, testutil.AdminKey), 400)
	}
	for _, hash := range []string{"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", ""} {
		testutil.RequireStatus(t, testutil.Request(t, h, "POST", path, `{"mode":"luna","caller_hash":"`+hash+`"}`, testutil.AdminKey), 200)
		testutil.RequireStatus(t, testutil.Request(t, h, "GET", path, "", testutil.AdminKey), 200)
	}
}

func TestClaudeTitlePolicyIndependent(t *testing.T) {
	h := newTestHandler(t, "", false)
	const path = "/usage-service/conversation-titles"
	const caller = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	for _, tc := range []struct {
		mode, hash    string
		codex, claude bool
	}{
		{"luna", caller, true, false}, {"claude-luna", caller, true, true}, {"claude-luna", "", true, false}, {"luna", "", false, false},
	} {
		testutil.RequireStatus(t, testutil.Request(t, h, "POST", path, `{"mode":"`+tc.mode+`","caller_hash":"`+tc.hash+`"}`, testutil.AdminKey), 200)
		res := testutil.Request(t, h, "GET", path, "", testutil.AdminKey)
		var status map[string]bool
		if json.Unmarshal(res.Body.Bytes(), &status) != nil || len(status) != 2 || status["luna_enabled"] != tc.codex || status["claude_luna_enabled"] != tc.claude {
			t.Fatal("policy isolation")
		}
	}
	testutil.RequireStatus(t, testutil.Request(t, h, "POST", path, `{"mode":"claude-luna","caller_hash":"bad"}`, testutil.AdminKey), 400)
	const edit = `{"mode":"manual","items":[{"session_id":"claude:abcdef01-0123-4567-8abc-123456789abc","title":"人工名称","fixed":true}]}`
	testutil.RequireStatus(t, testutil.Request(t, h, "POST", path, edit, testutil.AdminKey), 200)
}
