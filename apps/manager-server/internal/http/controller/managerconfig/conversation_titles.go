package managerconfig

import (
	"encoding/json"
	"errors"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/http/middleware"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/http/response"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/setting"
	"io"
	"net/http"
)

// ConversationTitles only accepts title metadata; no prompts, paths or tokens.
func (h *Handler) ConversationTitles(w http.ResponseWriter, r *http.Request) {
	if !middleware.AuthorizePanel(w, r, h.App.AdminAuthService) {
		return
	}
	if r.Method != http.MethodPut {
		response.MethodNotAllowed(w)
		return
	}
	var req struct {
		Items []setting.ConversationTitle `json:"items"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil {
		response.Error(w, http.StatusBadRequest, errors.New("invalid title batch"))
		return
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		response.Error(w, http.StatusBadRequest, errors.New("unexpected trailing data"))
		return
	}
	if err := h.App.Store.Settings.SaveConversationTitles(r.Context(), req.Items); err != nil {
		response.Error(w, http.StatusBadRequest, err)
		return
	}
	response.JSON(w, http.StatusOK, map[string]any{"accepted": len(req.Items)})
}
