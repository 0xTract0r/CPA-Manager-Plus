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
