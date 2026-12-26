package usageevent

import (
	"context"
	"path/filepath"
	"testing"

	sqliterepo "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/sqlite"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/usage"
)

// TestAggregateWithFilterMatchesSessionIDFragment 覆盖 upstream #107「支持按对话 ID
// 和片段搜索请求」在 v8 单体架构里的 usage_events 兜底路径：session_id 已进入
// usageprojection.SearchColumns，analyticsWhere 的文本列循环因此会匹配 session_id，
// 完整会话 ID 或任意片段都应命中，大小写不敏感、裁剪首尾空白，并与既有文本列（如
// model）取 OR，仍受时间窗约束。投影热路径（search_text）由 service 层测试
// TestAnalyticsSearchMatchesSessionIDViaProjection 覆盖。
func TestAggregateWithFilterMatchesSessionIDFragment(t *testing.T) {
	db, err := sqliterepo.Open(filepath.Join(t.TempDir(), "usage.sqlite"))
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	repo := &repository{db: db}
	ctx := context.Background()

	const sessionA = "claude:e8e1108c-1234-4000-8000-000000000001"
	const sessionB = "codex:00000000-0000-4000-8000-0000e8e1108c"
	events := []usage.Event{
		{EventHash: canonicalTestHash("session-a"), TimestampMS: 1001, Timestamp: "2026-01-01T00:00:01Z", Model: "alpha", SessionID: sessionA},
		{EventHash: canonicalTestHash("session-b"), TimestampMS: 1002, Timestamp: "2026-01-01T00:00:02Z", Model: "beta", Failed: true, SessionID: sessionB},
		{EventHash: canonicalTestHash("session-none"), TimestampMS: 1003, Timestamp: "2026-01-01T00:00:03Z", Model: "gamma-unique-model"},
		// 落在时间窗之外，验证会话搜索仍受时间范围约束。
		{EventHash: canonicalTestHash("session-outside"), TimestampMS: 2001, Timestamp: "2026-01-01T00:00:04Z", Model: "alpha", SessionID: sessionA},
	}
	if _, err := repo.InsertBatch(ctx, events); err != nil {
		t.Fatalf("insert events: %v", err)
	}

	check := func(query string, want int64) {
		t.Helper()
		agg, err := repo.AggregateWithFilter(ctx, AnalyticsFilter{FromMS: 1000, ToMS: 2000, SearchQuery: query, IncludeFailed: true})
		if err != nil {
			t.Fatalf("aggregate %q: %v", query, err)
		}
		if agg.TotalCalls != want {
			t.Fatalf("search %q TotalCalls=%d, want %d", query, agg.TotalCalls, want)
		}
	}

	// 片段大小写不敏感、首尾空白被裁剪，命中两个会话；时间窗外的事件不计入。
	check(" E8E1108C ", 2)
	// 带前缀的片段只命中对应会话。
	check("CLAUDE:e8e1108c", 1)
	// 完整会话 ID 精确命中。
	check(sessionA, 1)
	// 去掉前缀的 UUID 片段命中 codex 会话。
	check(sessionB[len("codex:"):], 1)
	// 新增会话搜索不影响既有文本列：按模型名仍可独立命中。
	check("gamma-unique-model", 1)
	// 完全不相关的片段不命中。
	check("no-such-token", 0)
}
