package monitoring

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/usage"
)

func TestMonitoringOverviewMatchesSQLAndReusesHistory(t *testing.T) {
	ctx := context.Background()
	db := newMonitoringTestStore(t)
	s := New(db)
	defer s.Shutdown(ctx)
	const day = int64(86400000)
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	a, b := int64(100), int64(400)
	first := monitoringEvent("a", base+day, "m", "a", "s", false, 400001, 10, 0, 50, 400011, &a)
	first.AuthProviderSnapshot = "codex"
	first.ServiceTier = "priority"
	retry := first
	retry.TimestampMS += day
	retry.EventHash, retry.APIKeyHash, retry.Failed, retry.LatencyMS = "b", "other", true, &b
	retry.Source = "z"
	second := monitoringEvent("c", base+3*day, "n", "b", "q", false, 10, 5, 0, 0, 15, nil)
	second.AuthProviderSnapshot = "claude"
	if _, err := db.InsertEvents(ctx, []usage.Event{first, retry, second}); err != nil {
		t.Fatal(err)
	}
	req := Request{FromMS: base + 1, ToMS: base + 30*day + 1, NowMS: base + 30*day + 1, TimeZone: "Asia/Shanghai",
		Include: Include{Summary: true, AccountStats: true, APIKeyStats: true, FilterOptions: true, Granularity: "day"}}
	for _, f := range []Filters{{}, {Models: []string{"m"}}, {FailedOnly: true}, {Models: []string{"none"}}} {
		req.Filters = f
		legacy := req
		legacy.Include.TaskBuckets = true
		want, err := s.Analytics(ctx, legacy)
		if err != nil {
			t.Fatal(err)
		}
		for range 2 {
			current := req
			current.Include.MonitoringFilters = true
			progress := 0
			got, err := s.analytics(ctx, current, func(done, total int, _, _ int64) { progress = done }, nil)
			if err != nil {
				t.Fatal(err)
			}
			if progress < 30 || !reflect.DeepEqual(got.Summary, want.Summary) || !reflect.DeepEqual(got.AccountStats, want.AccountStats) || !reflect.DeepEqual(got.APIKeyStats, want.APIKeyStats) {
				t.Fatalf("summary/account/Key mismatch for %+v, days %d: %+v / %+v, accounts %+v/%+v", f, progress, got.Summary, want.Summary, got.AccountStats, want.AccountStats)
			}
			options := got.FilterOptions
			if options == nil || len(options.ModelStats) != 2 || len(options.ChannelShare) != 2 || !reflect.DeepEqual(options.AccountStats, want.FilterOptions.AccountStats) || !reflect.DeepEqual(options.APIKeyStats, want.FilterOptions.APIKeyStats) {
				t.Fatalf("scoped selectors mismatch for %+v: %+v", f, options)
			}
		}
	}
	req.Filters = Filters{}
	req.FromMS = 1
	if _, err := s.StartJob([32]byte{}, req); !errors.Is(err, ErrJobRequest) {
		t.Fatal("general job limit bypassed")
	}
	req.Include.MonitoringFilters = true
	j, err := s.StartJob([32]byte{}, req)
	if err != nil {
		t.Fatal(err)
	}
	s.jobs.wg.Wait()
	result, err := s.Job([32]byte{}, j.ID, "status")
	if err != nil || result.Status != "done" || result.Total != 30 || result.Result.Summary.TotalCalls != 3 {
		t.Fatalf("all time: %+v %v", result, err)
	}
}
