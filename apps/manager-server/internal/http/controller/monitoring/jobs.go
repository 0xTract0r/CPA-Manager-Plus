package monitoring

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/http/response"
	svc "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/monitoring"
)

const jobsPath = "/v0/management/monitoring/analytics/jobs"

func (h *Handler) handleJob(w http.ResponseWriter, r *http.Request, path string) {
	w.Header().Set("Cache-Control", "no-store")
	owner := sha256.Sum256([]byte(r.Header.Get("Authorization") + "\x00" + r.URL.Query().Get("client")))
	service := h.App.MonitoringService
	var result svc.JobStatus
	var err error
	code := http.StatusOK
	if path == jobsPath {
		if r.Method != http.MethodPost {
			response.MethodNotAllowed(w)
			return
		}
		var req svc.Request
		if err = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil || validateRequest(req) != nil {
			response.Error(w, http.StatusBadRequest, svc.ErrJobRequest)
			return
		}
		result, err = service.StartJob(owner, req)
		code = http.StatusAccepted
	} else {
		id := strings.TrimPrefix(path, jobsPath+"/")
		var action string
		switch r.Method {
		case http.MethodGet:
			action = "status"
		case http.MethodDelete:
			action = "cancel"
		case http.MethodPost:
			action = "retry"
			code = http.StatusAccepted
		default:
			response.MethodNotAllowed(w)
			return
		}
		result, err = service.Job(owner, id, action)
		if r.URL.Query().Get("partial") == "0" {
			result.Partial = nil
		}
	}
	if err != nil {
		switch {
		case errors.Is(err, svc.ErrJobNotFound):
			code = http.StatusNotFound
		case errors.Is(err, svc.ErrJobRequest):
			code = http.StatusBadRequest
		case errors.Is(err, svc.ErrJobCapacity):
			code = http.StatusTooManyRequests
		default:
			code = http.StatusInternalServerError
		}
		response.Error(w, code, err)
		return
	}
	response.JSON(w, code, result)
}
