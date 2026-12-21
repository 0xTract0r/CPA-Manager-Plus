package httpapi

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/store"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/testutil"
)

type routeTransport func(*http.Request) (*http.Response, error)

func (f routeTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

// Exercise the complete manager handler, including local auth, with an in-memory upstream.
func TestPrivateRoutesProxy(t *testing.T) {
	const path = "/v0/management/config/private-routes"
	const patch = `{"action":"create","key_box":"wrapped"}`
	saved := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = saved })
	calls := 0
	http.DefaultTransport = routeTransport(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.URL.String() != "https://gateway.example"+path || req.Header.Get("Authorization") != "Bearer upstream-test" || req.Header.Get("X-Injected") != "" || req.Header.Get("Cookie") != "" {
			t.Fatal("unexpected target, missing server authorization, or caller headers forwarded")
		}
		if req.Method == http.MethodPatch {
			data, err := io.ReadAll(req.Body)
			if err != nil || string(data) != patch || req.Header.Get("Content-Type") != "application/json" {
				t.Fatal("patch changed in transit")
			}
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"configured":true}`))}, nil
	})
	setup := &store.Setup{CPAUpstreamURL: "https://gateway.example", ManagementKey: "upstream-test", Queue: "usage", PopSide: "right"}
	handler, _ := newCompatHandler(t, testutil.NewConfig(t), setup)
	for _, method := range []string{"GET", "PATCH"} {
		testutil.RequireStatus(t, testutil.Request(t, handler, method, path, "", ""), 401)
		testutil.RequireStatus(t, testutil.Request(t, handler, method, path+"?foo=bar", "", testutil.AdminKey), 400)
		payload := ""
		if method == http.MethodPatch {
			payload = patch
		}
		req := httptest.NewRequest(method, path, strings.NewReader(payload))
		req.Header.Set("Authorization", "Bearer "+testutil.AdminKey)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Injected", "blocked")
		req.Header.Set("Cookie", "blocked")
		rr := httptest.NewRecorder()
		handler.ServeHTTP(rr, req)
		testutil.RequireStatus(t, rr, http.StatusOK)
		if rr.Body.String() != `{"configured":true}` {
			t.Fatal("unexpected response")
		}
	}
	testutil.RequireStatus(t, testutil.Request(t, handler, "POST", path, "", testutil.AdminKey), 400)
	setup.CPAUpstreamURL = "http://gateway.example"
	insecure, _ := newCompatHandler(t, testutil.NewConfig(t), setup)
	testutil.RequireStatus(t, testutil.Request(t, insecure, "GET", path, "", testutil.AdminKey), http.StatusBadGateway)
	if calls != 2 {
		t.Fatal("rejected request reached upstream")
	}
}
