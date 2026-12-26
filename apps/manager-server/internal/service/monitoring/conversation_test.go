package monitoring

import (
	"context"
	"testing"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/setting"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/usage"
)

func TestConversationTitlesAnalytics(t *testing.T) {
	db := newMonitoringTestStore(t)
	ctx := context.Background()
	const id = "codex:00000000-0000-0000-0000-000000000001"
	events := []usage.Event{
		{EventHash: "one", TimestampMS: 1001, Timestamp: "1970-01-01T00:00:01.001Z", Model: "gpt", InputTokens: 12345, RawJSON: `{"session_id":"` + id + `"}`},
		{EventHash: "two", TimestampMS: 1002, Timestamp: "1970-01-01T00:00:01.002Z", Model: "gpt", Failed: true, FailStatusCode: 429, RawJSON: `{"detail":{"session_id":"codex:00000000-0000-0000-0000-000000000002"}}`},
		{EventHash: "three", TimestampMS: 1003, Timestamp: "1970-01-01T00:00:01.003Z", Model: "gpt", RawJSON: `malformed`},
	}
	if _, err := db.InsertEvents(ctx, events); err != nil {
		t.Fatal(err)
	}
	for _, title := range []setting.ConversationTitle{{SessionID: id, Title: "新标题", UpdatedAtMS: 2000}, {SessionID: id, Title: "旧标题", UpdatedAtMS: 1000}} {
		if err := db.Settings.SaveConversationTitles(ctx, []setting.ConversationTitle{title}); err != nil {
			t.Fatal(err)
		}
	}
	response, err := New(db).Analytics(ctx, Request{FromMS: 1000, ToMS: 2000, NowMS: 2000, Include: Include{EventsPage: &EventsPage{Limit: 10}}})
	if err != nil {
		t.Fatal(err)
	}
	rows := response.Events.Items
	if len(rows) != 3 {
		t.Fatalf("rows: %d", len(rows))
	}
	if rows[0].SessionID != "" || rows[0].ConversationTitle != "" {
		t.Fatal("malformed row matched")
	}
	if rows[1].SessionID == "" || rows[1].ConversationTitle != "" || !rows[1].Failed || (rows[1].FailStatusCode == nil || *rows[1].FailStatusCode != 429) {
		t.Fatal("unmatched failure changed")
	}
	if rows[2].SessionID != id || rows[2].ConversationTitle != "新标题" || rows[2].ConversationMode != "synced" || rows[2].InputTokens != 12345 {
		t.Fatalf("matched row: %+v", rows[2])
	}
	if err := db.Settings.SaveConversationTitles(ctx, []setting.ConversationTitle{{SessionID: "invalid", Title: "bad", UpdatedAtMS: 1}}); err == nil {
		t.Fatal("invalid ID accepted")
	}
}

func TestConversationIDKeywordSearch(t *testing.T) {
	ctx := context.Background()
	db := newMonitoringTestStore(t)
	const a = "claude:e8e1108c-1234-4000-8000-000000000001"
	const b = "codex:00000000-0000-4000-8000-0000e8e1108c"
	events := []usage.Event{
		{EventHash: "one", TimestampMS: 1001, Model: "alpha", RawJSON: `{"session_id":"` + a + `"}`},
		{EventHash: "two", TimestampMS: 1002, Model: "beta", Failed: true, RawJSON: `{"detail":{"session_id":"` + b + `"}}`},
		{EventHash: "three", TimestampMS: 1003, Model: "beta", RawJSON: `{"other":"e8e1108c"}`},
		{EventHash: "four", TimestampMS: 1004, Model: "beta", RawJSON: "malformed"},
		{EventHash: "outside", TimestampMS: 2001, Model: "alpha", RawJSON: `{"session_id":"` + a + `"}`},
	}
	if _, err := db.InsertEvents(ctx, events); err != nil {
		t.Fatal(err)
	}
	svc := New(db)
	check := func(q string, filters Filters, want int, first string) {
		t.Helper()
		r, err := svc.Analytics(ctx, Request{FromMS: 1000, ToMS: 2000, NowMS: 2000, SearchQuery: q, Filters: filters,
			Include: Include{Summary: true, EventsPage: &EventsPage{Limit: 1}}})
		if err != nil {
			t.Fatal(err)
		}
		if int(r.Summary.TotalCalls) != want || len(r.Events.Items) != min(1, want) || (want > 0 && r.Events.Items[0].SessionID != first) {
			t.Fatalf("query %q: total=%d, page=%d, want %d and first %q", q, r.Summary.TotalCalls, len(r.Events.Items), want, first)
		}
	}
	check(" E8E1108C ", Filters{}, 2, b)
	check("CLAUDE:e8e1108c", Filters{}, 1, a)
	check(a, Filters{}, 1, a)
	check(b[len("codex:"):], Filters{}, 1, b)
	check("e8e1108c", Filters{SessionID: a}, 1, a)
	check("e8e1108c", Filters{Models: []string{"beta"}}, 1, b)
	check(a, Filters{SessionID: b}, 0, "")
}

func TestTitleSearchAndWeightedCacheAcrossPages(t *testing.T) {
	db := newMonitoringTestStore(t)
	ctx := context.Background()
	const a = "codex:00000000-0000-0000-0000-000000000001"
	const b = "codex:00000000-0000-0000-0000-000000000002"
	if err := db.Settings.SaveConversationTitles(ctx, []setting.ConversationTitle{
		{SessionID: a, Title: "混合 Case A", UpdatedAtMS: 1}, {SessionID: b, Title: "混合 Case B", UpdatedAtMS: 1},
	}); err != nil {
		t.Fatal(err)
	}
	events := []usage.Event{
		{EventHash: "one", TimestampMS: 1001, Model: "provider/claude-a", InputTokens: 122, CacheCreationTokens: 95807, CachedTokens: 95807, RawJSON: `{"session_id":"` + a + `"}`},
		{EventHash: "two", TimestampMS: 1002, Model: "anthropic/gpt-x", InputTokens: 77460, CacheReadTokens: 76800, RawJSON: `{"detail":{"session_id":"` + b + `"}}`},
		{EventHash: "three", TimestampMS: 1003, Model: "claude-b", InputTokens: 100, CachedTokens: 20, RawJSON: `{"session_id":"` + a + `"}`},
		{EventHash: "four", TimestampMS: 1004, Model: "gpt", InputTokens: 123, RawJSON: "malformed"},
	}
	if _, err := db.InsertEvents(ctx, events); err != nil {
		t.Fatal(err)
	}
	req := Request{FromMS: 1000, ToMS: 2000, NowMS: 2000, SearchQuery: " 混合 cASE ", Include: Include{Summary: true, EventsPage: &EventsPage{Limit: 1}}}
	run := func() Response {
		t.Helper()
		res, err := New(db).Analytics(ctx, req)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	res := run()
	if len(res.Events.Items) != 1 || res.Summary.TotalCalls != 3 || res.Summary.CacheHitTokens != 76820 || res.Summary.CacheInputTokens != 95929+77460+120 || res.Summary.InputTokens != 122+77460+100 {
		t.Fatalf("summary across pages: %+v", res.Summary)
	}
	// 两个会话改为同名后，点击仍按 ID 精确查询，汇总与分页使用同一范围。
	if err := db.Settings.SaveConversationTitles(ctx, []setting.ConversationTitle{
		{SessionID: b, Title: "混合 Case A", UpdatedAtMS: 2},
	}); err != nil {
		t.Fatal(err)
	}
	req.Filters.SessionID = b
	if res = run(); res.Summary.TotalCalls != 1 || len(res.Events.Items) != 1 || res.Events.Items[0].SessionID != b {
		t.Fatal("nested session should be isolated")
	}
	req.Filters.SessionID = a
	if res = run(); res.Summary.TotalCalls != 2 || len(res.Events.Items) != 1 || res.Events.Items[0].SessionID != a {
		t.Fatal("session filter must apply before pagination")
	}
	req.Filters.SessionID = "no-match"
	if res = run(); res.Summary.TotalCalls != 0 || len(res.Events.Items) != 0 {
		t.Fatal("missing session matched malformed rows")
	}
	req.Filters.SessionID = ""
	if err := db.Settings.SaveConversationTitles(ctx, []setting.ConversationTitle{
		{SessionID: b, Title: "混合 Case B", UpdatedAtMS: 3},
	}); err != nil {
		t.Fatal(err)
	}
	limit := 0.1
	req.Filters.MaxCacheHitRate = &limit
	res = run()
	if res.Summary.TotalCalls != 1 || res.Summary.CacheHitTokens != 0 || res.Events.Items[0].SessionID != a {
		t.Fatalf("write-only cache: %+v", res.Summary)
	}
	req.Filters = Filters{CacheStatus: "creation"}
	if res = run(); res.Summary.TotalCalls != 1 || res.Summary.CacheHitTokens != 0 {
		t.Fatal("cache creation counted as hit")
	}
	req.SearchQuery = "case B"
	req.Filters = Filters{Models: []string{"claude-b"}}
	if run().Summary.TotalCalls != 0 {
		t.Fatal("title escaped explicit model filter")
	}
}

func TestConversationTitleSourcesSurvivePin(t *testing.T) {
	ctx := context.Background()
	db := newMonitoringTestStore(t)
	const id = "codex:00000000-0000-0000-0000-000000000001"
	if _, err := db.InsertEvents(ctx, []usage.Event{{EventHash: "a", TimestampMS: 1001, Model: "gpt", RawJSON: `{"session_id":"` + id + `"}`}}); err != nil {
		t.Fatal(err)
	}
	check := func(title, mode string, fixed bool) {
		t.Helper()
		res, err := New(db).Analytics(ctx, Request{FromMS: 1000, ToMS: 2000, NowMS: 2000, Include: Include{EventsPage: &EventsPage{Limit: 10}}})
		if err != nil {
			t.Fatal(err)
		}
		row := res.Events.Items[0]
		if row.ConversationTitle != title || row.ConversationMode != mode || row.ConversationFixed != fixed {
			t.Fatalf("unexpected title %q mode %q fixed %t", row.ConversationTitle, row.ConversationMode, row.ConversationFixed)
		}
	}
	edit := func(action, title string, fixed bool) {
		t.Helper()
		if n, err := db.Settings.EditTitles(ctx, action, []setting.TitleEdit{{SessionID: id, Title: title, Fixed: fixed}}); err != nil || n != 1 {
			t.Fatalf("edit %s: %d %v", action, n, err)
		}
	}
	syncTitle := func(title string, ts int64) {
		t.Helper()
		if err := db.Settings.SaveConversationTitles(ctx, []setting.ConversationTitle{{SessionID: id, Title: title, UpdatedAtMS: ts}}); err != nil {
			t.Fatal(err)
		}
	}
	check("", "", false)
	if approve, _, err := db.Settings.ReserveLunaTitles(ctx, []string{id}, 1000, 2); err != nil || len(approve) != 1 {
		t.Fatal("reserve", err)
	}
	if stored, _, err := db.Settings.StoreLunaTitle(ctx, id, "生成名", 1000, 1000); err != nil || !stored {
		t.Fatal("generate", err)
	}
	check("生成名", "luna", false)
	edit("pin", "", true)
	syncTitle("生成名", 1)
	check("生成名", "luna", true)
	edit("pin", "", false)
	check("生成名", "synced", false)
	edit("pin", "", true)
	syncTitle("新同步名", 2)
	check("生成名", "synced", true)
	edit("manual", "手动名", true)
	check("手动名", "manual", true)
	edit("auto", "", false)
	check("新同步名", "synced", false)
	edit("import", "导入名", false)
	check("导入名", "manual", false)
}

func TestLegacyPinnedTitleSources(t *testing.T) {
	for _, tc := range []struct {
		state  setting.TitleState
		source string
	}{
		{setting.TitleState{Pinned: "生成", Generated: "生成", Synced: "新同步"}, "luna"},
		{setting.TitleState{Pinned: "旧同步", Synced: "新同步"}, "synced"},
		{setting.TitleState{Pinned: "手动", Manual: "手动"}, "manual"},
	} {
		title, mode, fixed := tc.state.Display()
		if title != tc.state.Pinned || mode != tc.source || !fixed {
			t.Fatalf("legacy pin: %q %q %t", title, mode, fixed)
		}
	}
}
