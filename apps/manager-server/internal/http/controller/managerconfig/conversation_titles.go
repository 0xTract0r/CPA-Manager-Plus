package managerconfig

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/http/middleware"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/http/response"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/setting"
)

// PUT 是兼容的本机同步通道。POST 单独管理展示覆盖和显式选择的调用方。
func (h *Handler) ConversationTitles(w http.ResponseWriter, r *http.Request) {
	if !middleware.AuthorizePanel(w, r, h.App.AdminAuthService) {
		return
	}
	db := h.App.Store.Settings
	ctx := r.Context()
	if r.Method == http.MethodGet {
		caller, err := db.TitleCaller(ctx)
		if err != nil {
			response.Error(w, 500, errors.New("cannot read title settings"))
			return
		}
		response.JSON(w, 200, map[string]bool{"luna_enabled": caller != ""})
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
	if edit.Mode == "luna" {
		if edit.Caller == nil || len(edit.Items) != 0 {
			response.Error(w, 400, errors.New("missing caller selection"))
			return
		}
		raw, err := hex.DecodeString(*edit.Caller)
		if err != nil || (len(raw) != 0 && len(raw) != 32) {
			response.Error(w, 400, errors.New("invalid caller selection"))
			return
		}
		if db.SetTitleCaller(ctx, hex.EncodeToString(raw)) != nil {
			response.Error(w, 500, errors.New("cannot save title settings"))
			return
		}
		response.JSON(w, 200, map[string]bool{"luna_enabled": len(raw) > 0})
		return
	}
	n, err := db.EditTitles(ctx, edit.Mode, edit.Items)
	if err != nil {
		response.Error(w, 400, errors.New("invalid title change"))
		return
	}
	response.JSON(w, 200, map[string]int{"updated": n})
}
