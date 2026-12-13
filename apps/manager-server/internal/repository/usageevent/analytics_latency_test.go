package usageevent

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"slices"
	"testing"
	"time"

	sqliterepo "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/sqlite"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/usage"
)

func TestLatencyPercentilesUseNearestRankAcrossSummaryAndBuckets(t *testing.T) {
	db, err := sqliterepo.Open(filepath.Join(t.TempDir(), "usage.sqlite"))
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	repo := New(db)
	base := time.Date(2026, time.January, 1, 10, 0, 0, 0, time.UTC)
	events := make([]usage.Event, 0, 40)
	for hour := 0; hour < 2; hour++ {
		for sample := int64(1); sample <= 20; sample++ {
			latency := sample + int64(hour*100)
			ttft := latency * 2
			timestamp := base.Add(time.Duration(hour) * time.Hour).Add(time.Duration(sample) * time.Second)
			events = append(events, usage.Event{
				EventHash:   fmt.Sprintf("%d-%d", hour, sample),
				TimestampMS: timestamp.UnixMilli(),
				Timestamp:   timestamp.Format(time.RFC3339Nano),
				Model:       "gpt-test",
				LatencyMS:   &latency,
				TTFTMS:      &ttft,
				CreatedAtMS: timestamp.UnixMilli(),
			})
		}
	}
	if _, err := repo.InsertBatch(context.Background(), events); err != nil {
		t.Fatalf("insert events: %v", err)
	}

	filter := AnalyticsFilter{
		FromMS: base.UnixMilli(),
		ToMS:   base.Add(2 * time.Hour).UnixMilli(),
	}
	summary, err := repo.LatencySummaryWithFilter(context.Background(), filter)
	if err != nil {
		t.Fatalf("latency summary: %v", err)
	}
	if !summary.P95LatencyMS.Valid || summary.P95LatencyMS.Float64 != 118 {
		t.Fatalf("summary latency p95 = %#v, want 118", summary.P95LatencyMS)
	}
	if !summary.P95TTFTMS.Valid || summary.P95TTFTMS.Float64 != 236 {
		t.Fatalf("summary ttft p95 = %#v, want 236", summary.P95TTFTMS)
	}

	points, err := repo.LatencyPercentilesWithFilter(context.Background(), filter, "hour", time.UTC)
	if err != nil {
		t.Fatalf("latency percentiles: %v", err)
	}
	if len(points) != 2 {
		t.Fatalf("points = %#v", points)
	}
	if points[0].P95LatencyMS.Float64 != 19 || points[0].P95TTFTMS.Float64 != 38 {
		t.Fatalf("first bucket = %#v", points[0])
	}
	if points[1].P95LatencyMS.Float64 != 119 || points[1].P95TTFTMS.Float64 != 238 {
		t.Fatalf("second bucket = %#v", points[1])
	}
}

func TestLatencySummaryReturnsInvalidPercentilesWithoutSamples(t *testing.T) {
	db, err := sqliterepo.Open(filepath.Join(t.TempDir(), "usage.sqlite"))
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	summary, err := New(db).LatencySummaryWithFilter(context.Background(), AnalyticsFilter{})
	if err != nil {
		t.Fatalf("latency summary: %v", err)
	}
	if summary.P95LatencyMS.Valid || summary.P95TTFTMS.Valid {
		t.Fatalf("summary = %#v", summary)
	}
}

func TestP95TailCompactionPreservesNearestRank(t *testing.T) {
	var tail p95Tail
	tail.add(sql.NullFloat64{})
	tail.add(sql.NullFloat64{Valid: true})
	if tail.p95().Valid {
		t.Fatal("missing and zero samples must not contribute")
	}
	// 降序输入让最大的样本集中在第一批，混入重复值，跨越两次压缩。
	const n = 3*p95TailSize + 28
	for i := n; i > 0; i-- {
		tail.add(sql.NullFloat64{Float64: float64((i + 2) / 3), Valid: true})
	}
	if got, want := tail.p95(), float64((n-n/20+2)/3); !got.Valid || got.Float64 != want || len(tail.values) > 2*p95TailSize {
		t.Fatalf("p95=%v want %v, retained=%d", got, want, len(tail.values))
	}
	tail.count = 20*p95TailSize - 1
	if tail.overflow() {
		t.Fatal("last representable rank should still fit")
	}
	tail.add(sql.NullFloat64{Float64: 1, Valid: true})
	if !tail.overflow() {
		t.Fatal("rank beyond retained samples must use SQL")
	}
}

func TestUsageSeriesMatchesIndependentQueries(t *testing.T) {
	db, err := sqliterepo.Open(filepath.Join(t.TempDir(), "usage.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	repo := New(db)
	ctx := context.Background()
	zone := time.FixedZone("UTC+8", 8*3600)
	base := time.Date(2026, 1, 1, 23, 55, 0, 0, zone)
	var events []usage.Event
	for i := range 510 {
		ts := base.Add(time.Duration(i) * time.Minute)
		ms, ttft := int64(i%71), int64(i%23)
		e := usage.Event{EventHash: fmt.Sprint(i), TimestampMS: ts.UnixMilli(), Timestamp: ts.Format(time.RFC3339Nano),
			Model: "requested", ResolvedModel: "actual", AuthIndex: "a", InputTokens: 400000, OutputTokens: 17,
			TotalTokens: 400017, CachedTokens: 100, LatencyMS: &ms, Failed: i%11 == 0}
		if i%2 == 0 {
			e.TTFTMS = &ttft
			e.ServiceTier = "priority"
			e.CacheReadTokens = 23
		}
		e.Source = fmt.Sprintf("src-%d", i%3)
		e.Provider = "fallback"
		if i%7 == 0 {
			e.AuthProviderSnapshot = "snapshot"
		}
		if i%5 == 0 {
			e.APIKeyHash = "key"
		}
		if i%13 == 0 {
			e.TotalTokens = 0
		}
		if i < 3 {
			e.AuthIndex = "excluded"
		}
		events = append(events, e)
	}
	// 一次任务内有成功和失败两条事件，同时覆盖最近 500 个分组的截断。
	retry := events[len(events)-1]
	retry.EventHash = "retry"
	retry.Failed = true
	events = append(events, retry)
	if _, err = repo.InsertBatch(ctx, events); err != nil {
		t.Fatal(err)
	}
	filter := AnalyticsFilter{FromMS: base.UnixMilli(), ToMS: base.Add(30 * 24 * time.Hour).UnixMilli(), IncludeFailed: true, AuthIndices: []string{"a"}}
	agg, err := repo.AggregateWithFilter(ctx, filter)
	if err != nil {
		t.Fatal(err)
	}
	stats, err := repo.ModelStatsWithFilter(ctx, filter, 0)
	if err != nil {
		t.Fatal(err)
	}
	latency, err := repo.LatencySummaryWithFilter(ctx, filter)
	if err != nil {
		t.Fatal(err)
	}
	buckets, err := repo.TaskBucketsWithFilter(ctx, filter)
	if err != nil {
		t.Fatal(err)
	}
	var wantFailures int64
	for _, b := range buckets {
		if b.Failure > 0 {
			wantFailures++
		}
	}
	total, failed, err := repo.TaskCountsWithFilter(ctx, filter)
	if err != nil || total != 500 || total != int64(len(buckets)) || failed != wantFailures {
		t.Fatalf("tasks=%d failures=%d want %d/%d err=%v", total, failed, len(buckets), wantFailures, err)
	}
	channels, err := repo.ChannelModelStatsWithFilter(ctx, filter)
	if err != nil {
		t.Fatal(err)
	}
	keys, err := repo.APIKeyModelStatsWithFilter(ctx, filter)
	if err != nil {
		t.Fatal(err)
	}
	for _, grain := range []string{"", "day", "hour"} {
		series, err := repo.UsageSeriesWithFilter(ctx, filter, SeriesOptions{Granularity: grain, Location: zone, Summary: true, TaskCounts: true, ChannelShare: true, APIKeyStats: true})
		if err != nil {
			t.Fatal(err)
		}
		if series.TaskCount != total || series.TaskFailures != failed {
			t.Fatalf("tasks %d/%d want %d/%d", series.TaskCount, series.TaskFailures, total, failed)
		}
		if !slices.Equal(series.Channels, channels) || !slices.Equal(series.APIKeys, keys) {
			t.Fatalf("grain %q channel/API key mismatch, channels %v want %v; keys %v want %v", grain, series.Channels, channels, series.APIKeys, keys)
		}
		// 独立 SQL 没有返回 latency 样本数。
		series.Totals.LatencySamples = 0
		if series.Totals != agg || series.Latency != latency || !slices.Equal(series.Models, stats) ||
			series.ActiveDays != 2 || !slices.Equal(series.ZeroTokenModels, []string{"requested"}) {
			t.Fatalf("grain %q: aggregate=%+v latency=%+v models=%+v days=%d zero=%v", grain, series.Totals, series.Latency, series.Models, series.ActiveDays, series.ZeroTokenModels)
		}
		if grain == "" {
			if len(series.Points)+len(series.Percentiles) != 0 {
				t.Fatal("unexpected timeline for summary")
			}
			continue
		}
		want, err := repo.LatencyPercentilesWithFilter(ctx, filter, grain, zone)
		if err != nil || !slices.Equal(series.Percentiles, want) {
			t.Fatalf("grain %q percentiles=%v want=%v err=%v", grain, series.Percentiles, want, err)
		}
	}

	// 第 500 个分组存在同毫秒并列，确保和任务明细使用相同的边界。
	extra := events[10]
	extra.SourceHash = "tie"
	extra.EventHash = "tie"
	extra.Failed = true
	if _, err := repo.InsertBatch(ctx, []usage.Event{extra}); err != nil {
		t.Fatal(err)
	}
	tied, err := repo.UsageSeriesWithFilter(ctx, filter, SeriesOptions{Summary: true, TaskCounts: true})
	if err != nil {
		t.Fatal(err)
	}
	total, failed, err = repo.TaskCountsWithFilter(ctx, filter)
	if err != nil || total != tied.TaskCount || failed != tied.TaskFailures {
		t.Fatalf("tied tasks %d/%d want %d/%d err=%v", tied.TaskCount, tied.TaskFailures, total, failed, err)
	}

}
