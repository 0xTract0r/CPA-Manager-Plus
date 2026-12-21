package httpapi

import (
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
