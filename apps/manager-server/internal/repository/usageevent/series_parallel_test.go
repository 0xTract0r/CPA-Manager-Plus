package usageevent

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/rand/v2"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"

	sqliterepo "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/sqlite"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/usage"
)

func TestSeriesParallelMatchesSerial(t *testing.T) {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 2, 22, 16, 45, 0, 0, loc)
	filter := AnalyticsFilter{FromMS: base.UnixMilli(), ToMS: base.AddDate(0, 0, 30).UnixMilli(), IncludeFailed: true}
	opts := SeriesOptions{Parallel: true, Summary: true, Granularity: "day", Location: loc, TaskCounts: true, ChannelShare: true, APIKeyStats: true}
	split := seriesSplit(filter, opts)
	if split != time.Date(2026, 3, 9, 0, 0, 0, 0, loc).UnixMilli() {
		t.Fatalf("unexpected split at %v", time.UnixMilli(split).In(loc))
	}
	for _, n := range []int{0, 6, 800} {
		t.Run(fmt.Sprintf("recent_%d", n), func(t *testing.T) {
			ctx := context.Background()
			db, err := sqliterepo.Open(filepath.Join(t.TempDir(), "series.sqlite"))
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			r := New(db).(*repository)
			events := make([]usage.Event, 0, n+1202)
			for i := -1200; i < n; i++ {
				ts := split + int64(i)*60_000
				ms := int64(i + 1250)
				e := usage.Event{TimestampMS: ts, Timestamp: time.UnixMilli(ts).Format(time.RFC3339Nano),
					EventHash: fmt.Sprint(i), Model: "model", ResolvedModel: "billing", ServiceTier: "priority",
					InputTokens: 400000, OutputTokens: 15, CacheCreationTokens: 21, CacheReadTokens: 30, TotalTokens: 400015,
					APIKeyHash: "key", AuthIndex: "a", Provider: "provider-z", AccountSnapshot: "shared", LatencyMS: &ms}
				if i < 0 {
					e.AuthProviderSnapshot = "provider-a"
				}
				if i%7 == 0 {
					e.TTFTMS = &ms
				}
				if i%13 == 0 {
					e.TotalTokens = 0
				}
				if i%5 == 0 {
					e.ServiceTier = "default"
				}
				events = append(events, e)
			}
			if n > 500 {
				// 旧片中排名在 500 之外的失败，属于新片最新任务。
				events[0].Timestamp = events[len(events)-1].Timestamp
				events[0].Failed = true
			}
			if _, err = r.InsertBatch(ctx, events); err != nil {
				t.Fatal(err)
			}
			wantOpts := opts
			wantOpts.Parallel = false
			want, err := r.UsageSeriesWithFilter(ctx, filter, wantOpts)
			if err != nil {
				t.Fatal(err)
			}
			if n > 500 && want.TaskFailures != 1 {
				t.Fatalf("missing cross-slice failure: %d", want.TaskFailures)
			}
			got, err := r.UsageSeriesWithFilter(ctx, filter, opts)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("parallel mismatch: tasks=%d/%d latency=%v, want %d/%d %v", got.TaskCount, got.TaskFailures, got.Latency, want.TaskCount, want.TaskFailures, want.Latency)
			}
			canceled, cancel := context.WithCancel(ctx)
			cancel()
			if _, err = r.UsageSeriesWithFilter(canceled, filter, opts); !errors.Is(err, context.Canceled) {
				t.Fatalf("cancel: %v", err)
			}
			if db.Stats().InUse != 0 || !r.seriesWorker.TryLock() {
				t.Fatal("worker or connection leaked")
			}
			r.seriesWorker.Unlock()
		})
	}
}

func TestP95MergeAfterCompaction(t *testing.T) {
	rng := rand.New(rand.NewPCG(1, 2))
	var a, b p95Tail
	values := make([]float64, 0, 5*p95TailSize)
	for i := range 5 * p95TailSize {
		v := sql.NullFloat64{Valid: true, Float64: float64(1 + rng.IntN(1000))}
		if i < 2*p95TailSize+1 {
			a.add(v)
		} else {
			v.Float64 += 2000
			b.add(v)
		}
		values = append(values, v.Float64)
	}
	a.merge(b)
	slices.Sort(values)
	if got, want := a.p95().Float64, values[len(values)-1-len(values)/20]; got != want || a.count != len(values) {
		t.Fatalf("p95=%v want %v count=%d", got, want, a.count)
	}
}

func TestSelectRankMatchesSortedSamples(t *testing.T) {
	rng := rand.New(rand.NewPCG(33, 16))
	for _, n := range []int{1, 20, 32, 33, 101, 1000} {
		values := make([]float64, n)
		for i := range values {
			values[i] = float64(rng.IntN(21))
		}
		sorted := slices.Sorted(slices.Values(values))
		for _, k := range []int{0, n / 2, n - 1 - n/20, n - 1} {
			if got := selectRank(slices.Clone(values), k); got != sorted[k] {
				t.Fatalf("n=%d k=%d got %v want %v", n, k, got, sorted[k])
			}
		}
	}
}

// Santiago 在 2026-09-06 从前一天 23:59:59 跳到 01:00:00，
// time.Date 构造的午夜可能落在前一天，不能用它判断相邻记录是否同日。
func TestSeriesMidnightDSTKeepsPreviousEvening(t *testing.T) {
	loc, err := time.LoadLocation("America/Santiago")
	if err != nil {
		t.Fatal(err)
	}
	db, err := sqliterepo.Open(filepath.Join(t.TempDir(), "midnight.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	r := New(db)
	ctx := context.Background()
	var events []usage.Event
	for i, ts := range []time.Time{time.Date(2026, 9, 5, 23, 30, 0, 0, loc), time.Date(2026, 9, 6, 1, 30, 0, 0, loc)} {
		ms := int64(100 + i*200)
		events = append(events, usage.Event{EventHash: fmt.Sprint(i), TimestampMS: ts.UnixMilli(), Timestamp: ts.Format(time.RFC3339Nano), Model: "test", LatencyMS: &ms})
	}
	if _, err = r.InsertBatch(ctx, events); err != nil {
		t.Fatal(err)
	}
	filter := AnalyticsFilter{FromMS: time.Date(2026, 8, 1, 0, 0, 0, 0, loc).UnixMilli(), ToMS: time.Date(2026, 10, 1, 0, 0, 0, 0, loc).UnixMilli(), IncludeFailed: true}
	want, err := r.LatencyPercentilesWithFilter(ctx, filter, "day", loc)
	if err != nil || len(want) != 2 {
		t.Fatalf("expected two independent day buckets: %v %v", want, err)
	}
	for _, parallel := range []bool{false, true} {
		got, err := r.UsageSeriesWithFilter(ctx, filter, SeriesOptions{Granularity: "day", Location: loc, Summary: true, TaskCounts: true, Parallel: parallel})
		if err != nil || got.ActiveDays != 2 || !slices.Equal(got.Percentiles, want) || len(got.Points) != 2 || got.Points[0].Calls != 1 || got.Points[1].Calls != 1 {
			t.Fatalf("parallel=%v days=%d percentiles=%v want=%v err=%v", parallel, got.ActiveDays, got.Percentiles, want, err)
		}
	}
}
