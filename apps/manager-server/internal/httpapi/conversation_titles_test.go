package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

func TestConversationTitlesAuthorizationAndWhitelist(t *testing.T) {
	h := newTestHandler(t, "", false)
	body := `{"items":[{"session_id":"codex:00000000-0000-0000-0000-000000000001","title":"标题","updated_at_ms":1}]}`
	testutil.RequireStatus(t, testutil.Request(t, h, http.MethodPut, "/usage-service/conversation-titles", body, ""), http.StatusUnauthorized)
	testutil.RequireStatus(t, testutil.Request(t, h, http.MethodPut, "/usage-service/conversation-titles", body, testutil.AdminKey), http.StatusOK)
	testutil.RequireStatus(t, testutil.Request(t, h, http.MethodPut, "/usage-service/conversation-titles", `{"items":[],"prompt":"must reject"}`, testutil.AdminKey), http.StatusBadRequest)
}

// 旧的按调用方 Key 授权 Luna 的面板接口已退役：不保存、不回报为已启用。
func TestConversationTitlesLegacyLunaRetired(t *testing.T) {
	h := newTestHandler(t, "", false)
	const path = "/usage-service/conversation-titles"
	for _, method := range []string{"GET", "POST"} {
		testutil.RequireStatus(t, testutil.Request(t, h, method, path, "", ""), 401)
	}
	const caller = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	for _, mode := range []string{"luna", "claude-luna"} {
		for _, hash := range []string{caller, ""} {
			testutil.RequireStatus(t, testutil.Request(t, h, "POST", path, `{"mode":"`+mode+`","caller_hash":"`+hash+`"}`, testutil.AdminKey), 410)
		}
	}
	res := testutil.Request(t, h, "GET", path, "", testutil.AdminKey)
	testutil.RequireStatus(t, res, 200)
	var status map[string]any
	if json.Unmarshal(res.Body.Bytes(), &status) != nil || status["luna_source"] != "core" || status["luna_enabled"] != false || status["claude_luna_enabled"] != false {
		t.Fatalf("legacy status %v", status)
	}
	for _, body := range []string{`{"mode":"manual","items":[]}`, `{"mode":"import","prompt":"no"}`} {
		testutil.RequireStatus(t, testutil.Request(t, h, "POST", path, body, testutil.AdminKey), 400)
	}
	for _, edit := range []string{
		`{"mode":"manual","items":[{"session_id":"claude:abcdef01-0123-4567-8abc-123456789abc","title":"人工名称","fixed":true}]}`,
		`{"mode":"auto","items":[{"session_id":"claude:abcdef01-0123-4567-8abc-123456789abc","title":"","fixed":false}]}`,
	} {
		testutil.RequireStatus(t, testutil.Request(t, h, "POST", path, edit, testutil.AdminKey), 200)
	}
}
