package monitoring

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/app"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/config"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/security"
	admin "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/adminauth"
	svc "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/monitoring"
)

func TestAnalyticsJobsRequirePanelAndOwner(t *testing.T) {
	st := newHandlerTestStore(t)
	key := "test-admin"
	cred, err := security.NewAdminCredential(key, "test")
	if err != nil {
		t.Fatal(err)
	}
	if err = st.SaveAdminCredential(context.Background(), cred); err != nil {
		t.Fatal(err)
	}
	service := svc.New(st)
	defer service.Shutdown(context.Background())
	h := Handler{App: &app.Context{AdminAuthService: admin.New(config.Config{}, st), MonitoringService: service}}
	invoke := func(method, url, body, token string, want int) svc.JobStatus {
		t.Helper()
		req := httptest.NewRequest(method, url, strings.NewReader(body))
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rr := httptest.NewRecorder()
		h.Handle(rr, req)
		if rr.Code != want {
			t.Fatalf("%s %s status %d, want %d: %s", method, url, rr.Code, want, rr.Body)
		}
		var job svc.JobStatus
		if want < 400 {
			if rr.Header().Get("Cache-Control") != "no-store" {
				t.Fatal("missing no-store")
			}
			if e := json.Unmarshal(rr.Body.Bytes(), &job); e != nil {
				t.Fatal(e)
			}
		}
		return job
	}
	const body = `{"from_ms":1700000000000,"to_ms":1710000000000,"include":{"summary":true,"summary_comparison":true,"timeline":true}}`
	invoke(http.MethodPost, jobsPath, body, "", 401)
	invoke(http.MethodPost, jobsPath, "{}", key, 400)
	queued := invoke(http.MethodPost, jobsPath+"?client=a", body, key, 202)
	if queued.ID == "" {
		t.Fatal("missing id")
	}
	url := jobsPath + "/" + queued.ID
	invoke(http.MethodGet, url+"?client=a", "", "", 401)
	invoke(http.MethodDelete, url+"?client=b", "", key, 404)
	invoke(http.MethodGet, url+"?client=b", "", key, 404)
	for until := time.Now().Add(6 * time.Second); time.Now().Before(until); {
		got := invoke(http.MethodGet, url+"?client=a", "", key, 200)
		if got.Status == "done" && got.Result != nil && got.Result.Summary != nil && got.Result.SummaryComparison != nil {
			return
		}
		if got.Status == "failed" {
			t.Fatalf("failed: %+v", got)
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("job did not finish")
}
