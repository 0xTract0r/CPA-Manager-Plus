package managerconfig

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/http/middleware"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/http/response"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/setting"
)

// PUT 是兼容的本机同步通道。POST 管理展示覆盖；Luna 授权已移至 Core 网关。
func (h *Handler) ConversationTitles(w http.ResponseWriter, r *http.Request) {
	if !middleware.AuthorizePanel(w, r, h.App.AdminAuthService) {
		return
	}
	db := h.App.Store.Settings
	ctx := r.Context()
	if r.Method == http.MethodGet {
		// Luna 命名已移至 Core 网关，由 Core 配置 conversation-titles 控制。旧的调用方授权不再生效。
		response.JSON(w, 200, map[string]any{"luna_source": "core", "luna_enabled": false, "claude_luna_enabled": false})
		return
	}
	if r.Method != http.MethodPut && r.Method != http.MethodPost {
		response.MethodNotAllowed(w)
		return
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20))
	decoder.DisallowUnknownFields()
	decode := func(v any) bool {
		if decoder.Decode(v) != nil || decoder.Decode(new(any)) != io.EOF {
			response.Error(w, 400, errors.New("invalid title batch"))
			return false
		}
		return true
	}
	if r.Method == http.MethodPut {
		var req struct {
			Items []setting.ConversationTitle `json:"items"`
		}
		if !decode(&req) {
			return
		}
		if err := db.SaveConversationTitles(ctx, req.Items); err != nil {
			response.Error(w, 400, errors.New("invalid title batch"))
			return
		}
		response.JSON(w, 200, map[string]int{"accepted": len(req.Items)})
		return
	}
	var edit struct {
		Mode   string              `json:"mode"`
		Items  []setting.TitleEdit `json:"items"`
		Caller *string             `json:"caller_hash"`
	}
	if !decode(&edit) {
		return
	}
	if edit.Mode == "luna" || edit.Mode == "claude-luna" {
		// 不保存、不转换旧的单 Key 授权，避免误以为已生效。
		response.Error(w, http.StatusGone, errors.New("luna naming moved to the CPA gateway setting conversation-titles"))
		return
	}
	n, err := db.EditTitles(ctx, edit.Mode, edit.Items)
	if err != nil {
		response.Error(w, 400, errors.New("invalid title change"))
		return
	}
	response.JSON(w, 200, map[string]int{"updated": n})
}
