package usageevent

import (
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	sqliterepo "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/sqlite"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/usage"
)

func TestHistoryMatchesRawAndInvalidates(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "usage.sqlite")
	db, err := sqliterepo.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { db.Close() }()
	r := New(db).(*repository)
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	f := AnalyticsFilter{FromMS: base + 1, ToMS: base + 120*historyDay + 10, IncludeFailed: true}
	loc := time.FixedZone("local", 8*3600)
	var events []usage.Event
	for i := range 1650 {
		ms := base + int64(i/550+1)*historyDay + int64(i%550)*1000
		v := int64(i % 193)
		e := usage.Event{EventHash: fmt.Sprint(i), TimestampMS: ms, Timestamp: time.UnixMilli(ms).String(), AuthIndex: "a", Model: "m", Provider: "p", APIKeyHash: "key",
			InputTokens: 400001, OutputTokens: 22, CacheReadTokens: 7, TotalTokens: 400023, LatencyMS: &v, TTFTMS: &v}
		if i%3 == 0 {
			e.ServiceTier = "priority"
			e.AuthProviderSnapshot = "provider"
		}
		if i%17 == 0 {
			e.TotalTokens = 0
		}
		events = append(events, e)
	}
	events[0].Timestamp = events[1649].Timestamp
	events[0].Failed = true
	insert := func(items ...usage.Event) {
		t.Helper()
		if _, err := r.InsertBatch(ctx, items); err != nil {
			t.Fatal(err)
		}
	}
	insert(events...)
	check := func(f AnalyticsFilter, grain string) {
		t.Helper()
		opts := SeriesOptions{Summary: true, TaskCounts: true, Granularity: grain, Location: loc, APIKeyStats: true, ChannelShare: true}
		want, e := r.UsageSeriesWithFilter(ctx, f, opts)
		if e != nil {
			t.Fatal(e)
		}
		opts.History = true
		opts.Parallel = true
		count := 0
		opts.Progress = func(done, total int, calls, tokens int64) {
			if done != count+1 || done > total {
				t.Errorf("progress %d/%d", done, total)
			}
			if done == total && (calls != want.Totals.TotalCalls || tokens != want.Totals.TotalTokens) {
				t.Errorf("progress counters mismatch")
			}
			count++
		}
		got, e := r.UsageSeriesWithFilter(ctx, f, opts)
		if e != nil || count < 120 || !reflect.DeepEqual(got, want) {
			t.Fatalf("history mismatch: %v calls=%d/%d tasks=%d/%d failures=%d/%d", e, got.Totals.TotalCalls, want.Totals.TotalCalls, got.TaskCount, want.TaskCount, got.TaskFailures, want.TaskFailures)
		}
		models, err := r.ModelStatsWithFilter(ctx, f, 0)
		if err != nil {
			t.Fatal(err)
		}
		ref, err := r.queryModelStats(ctx, f, 0)
		if err != nil || !reflect.DeepEqual(models, ref) {
			t.Fatalf("comparison models: %v %v %v", models, ref, err)
		}
		optsGot, err := r.FilterSelectorValuesWithFilter(ctx, f)
		if err != nil {
			t.Fatal(err)
		}
		optsWant, err := r.querySelectors(ctx, f)
		if err != nil || !reflect.DeepEqual(optsGot, optsWant) {
			t.Fatalf("options: %v %v %v", optsGot, optsWant, err)
		}
	}
	check(f, "day")
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = sqliterepo.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	r = New(db).(*repository)
	var filled int
	if err = db.QueryRow("select count(*) from usage_analytics_blocks where data is not null").Scan(&filled); err != nil || filled < 3 {
		t.Fatalf("persistent blocks=%d err=%v", filled, err)
	}
	check(f, "day")
	late := events[8]
	late.EventHash = "late"
	late.APIKeyHash = "late"
	late.Model = "m-late"
	insert(late)
	check(f, "day")
	amended := events[4]
	amended.Telemetry = &usage.Telemetry{Version: 1, AttemptID: "attempt"}
	amended.ServiceTier = "priority"
	insert(amended)
	check(f, "day")
	if _, err = db.Exec("delete from usage_events where event_hash='late'"); err != nil {
		t.Fatal(err)
	}
	check(f, "day")
	f.Models = []string{"m-late"}
	check(f, "day")
	f.Models = nil
	check(f, "hour")
}

func TestHistoryCannotRepublishInvalidatedBlock(t *testing.T) {
	db, err := sqliterepo.Open(filepath.Join(t.TempDir(), "usage.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	r := New(db).(*repository)
	f := AnalyticsFilter{FromMS: 1, ToMS: historyDay + 1, IncludeFailed: true}
	_, err = cachedBlock(context.Background(), r, f, "test", func() (int, error) {
		_, err := db.Exec("insert into usage_events(event_hash,timestamp_ms,timestamp,model,created_at_ms) values('late',2,'t','m',2)")
		return 1, err
	})
	if err != nil {
		t.Fatal(err)
	}
	actual, err := cachedBlock(context.Background(), r, f, "test", func() (int, error) { return 2, nil })
	if err != nil || actual != 2 {
		t.Fatalf("published stale result %v, %v", actual, err)
	}
}
