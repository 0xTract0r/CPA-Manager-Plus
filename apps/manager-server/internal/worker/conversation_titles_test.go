package worker

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/setting"
	sqliterepo "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/sqlite"
)

const (
	testSession   = "codex:00000000-0000-4000-8000-000000000001"
	claudeSession = "claude:abcdef01-0123-4567-8abc-123456789abc"
	testKey       = "management-fixture"
)

// fakeCore 模拟 Core 的 /v0/management/conversation-titles，只在 loopback 上监听。
type fakeCore struct {
	mu         sync.Mutex
	enabled    bool
	model      string
	policy     map[string]any
	status     int
	candidates []string
	titles     []map[string]any
	requests   []titleExchange
	paths      []string
	auth       []string
}

func (f *fakeCore) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.paths = append(f.paths, r.Method+" "+r.URL.String())
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	var req titleExchange
	_ = json.NewDecoder(r.Body).Decode(&req)
	f.requests = append(f.requests, req)
	if f.status != 0 {
		w.WriteHeader(f.status)
		return
	}
	candidates := []map[string]any{}
	for _, id := range f.candidates {
		candidates = append(candidates, map[string]any{"session_id": id, "last_seen_ms": 1})
	}
	body := map[string]any{"enabled": f.enabled, "model": f.model, "candidates": candidates, "titles": f.titles}
	for k, v := range f.policy {
		body[k] = v
	}
	_ = json.NewEncoder(w).Encode(body)
}

func (f *fakeCore) last() titleExchange {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.requests[len(f.requests)-1]
}

type titleHarness struct {
	t     *testing.T
	core  *fakeCore
	db    setting.Repository
	w     *ConversationTitles
	clock time.Time
}

func newTitleHarness(t *testing.T) *titleHarness {
	core := &fakeCore{enabled: true, model: "gpt-6-luna"}
	srv := httptest.NewServer(core)
	t.Cleanup(srv.Close)
	db := newCatchUpTestStore(t).Settings
	h := &titleHarness{t: t, core: core, db: db, clock: time.Unix(1_800_000_000, 0)}
	h.w = NewConversationTitles(db, func(context.Context) (string, string) { return srv.URL, testKey })
	h.w.now = func() time.Time { return h.clock }
	return h
}

func (h *titleHarness) sync(d time.Duration) titleExchange {
	h.t.Helper()
	h.clock = h.clock.Add(d)
	before := len(h.core.requests)
	h.w.Sync(context.Background())
	if len(h.core.requests) == before {
		h.t.Fatal("no exchange")
	}
	if len(h.core.requests) == before+1 {
		return titleExchange{}
	}
	return h.core.last()
}

func (h *titleHarness) display(id string) (string, string) {
	h.t.Helper()
	states, err := h.db.TitleStates(context.Background(), []string{id})
	if err != nil {
		h.t.Fatal(err)
	}
	title, mode, _ := states[id].Display()
	return title, mode
}

func TestConversationTitleExchangeFlow(t *testing.T) {
	h := newTitleHarness(t)
	h.core.candidates = []string{testSession, claudeSession}
	// Claude 不等待本机同步，立即留位批准；Codex 先给同步留 90 秒。
	next := h.sync(0)
	if strings.Join(next.Approve, ",") != claudeSession || len(next.Skip) != 0 {
		t.Fatalf("first round %+v", next)
	}
	if got := h.sync(30 * time.Second); len(got.Approve) != 0 {
		t.Fatal("codex approved inside sync grace")
	}
	// 连续活动不延后：首次出现起算 90 秒后批准。
	next = h.sync(61 * time.Second)
	if strings.Join(next.Approve, ",") != testSession {
		t.Fatalf("codex not approved after grace: %+v", next)
	}
	// 留位后冷却中的会话即使被重新报告也只会跳过，且重启（新 worker）后仍然有效。
	h.w = NewConversationTitles(h.db, h.w.setup)
	h.w.now = func() time.Time { return h.clock }
	next = h.sync(time.Second)
	if len(next.Approve) != 0 || strings.Join(next.Skip, ",") != claudeSession {
		t.Fatalf("cooldown not persisted: %+v", next)
	}
	h.core.candidates = []string{testSession}
	next = h.sync(91 * time.Second)
	if len(next.Approve) != 0 || strings.Join(next.Skip, ",") != testSession {
		t.Fatalf("codex cooldown not persisted: %+v", next)
	}
	// 结果入库并确认。
	h.core.candidates = nil
	h.core.titles = []map[string]any{
		{"session_id": claudeSession, "title": "整理回归测试", "generated_at_ms": h.clock.UnixMilli()},
		{"session_id": claudeSession, "title": "重复结果", "generated_at_ms": h.clock.UnixMilli()},
		{"session_id": "codex:bad", "title": "无效", "generated_at_ms": h.clock.UnixMilli()},
	}
	next = h.sync(time.Second)
	if title, mode := h.display(claudeSession); title != "整理回归测试" || mode != "luna" {
		t.Fatalf("stored %q %q", title, mode)
	}
	if len(next.Ack) != 2 {
		t.Fatalf("ack %+v", next.Ack)
	}
	// 搜索继续按显示标题命中。
	if ids, err := h.db.SearchConversationIDs(context.Background(), "回归"); err != nil || len(ids) != 1 || ids[0] != claudeSession {
		t.Fatalf("search %v %v", ids, err)
	}
	// 冷却 30 分钟后可刷新自动名。
	h.core.titles = nil
	h.core.candidates = []string{claudeSession}
	if next = h.sync(31 * time.Minute); strings.Join(next.Approve, ",") != claudeSession {
		t.Fatalf("refresh after cooldown %+v", next)
	}
}

func TestConversationTitlePriorityOverLateResults(t *testing.T) {
	h := newTitleHarness(t)
	ctx := context.Background()
	h.core.candidates = []string{claudeSession}
	h.sync(0)
	reserved := h.clock.UnixMilli()
	// 生成期间到达的手动名优先，迟到结果跳过且确认。
	if _, err := h.db.EditTitles(ctx, "manual", []setting.TitleEdit{{SessionID: claudeSession, Title: "人工名称"}}); err != nil {
		t.Fatal(err)
	}
	h.core.candidates = nil
	h.core.titles = []map[string]any{{"session_id": claudeSession, "title": "迟到的生成名", "generated_at_ms": reserved}}
	next := h.sync(time.Second)
	if title, mode := h.display(claudeSession); title != "人工名称" || mode != "manual" || len(next.Ack) != 1 {
		t.Fatalf("late result overwrote manual: %q %q %+v", title, mode, next)
	}
	// 同步名与固定名同样优先；已同步的候选跳过不批准。
	if err := h.db.SaveConversationTitles(ctx, []setting.ConversationTitle{{SessionID: testSession, Title: "同步名", UpdatedAtMS: 1}}); err != nil {
		t.Fatal(err)
	}
	h.core.titles = nil
	h.core.candidates = []string{testSession}
	h.sync(0)
	if next = h.sync(91 * time.Second); len(next.Approve) != 0 || strings.Join(next.Skip, ",") != testSession {
		t.Fatalf("synced title approved: %+v", next)
	}
	// 未留位、过期或来自未来的结果不入库。
	other := "codex:00000000-0000-4000-8000-000000000009"
	h.core.candidates = nil
	h.core.titles = []map[string]any{
		{"session_id": other, "title": "未留位", "generated_at_ms": h.clock.UnixMilli()},
	}
	h.sync(time.Second)
	if title, _ := h.display(other); title != "" {
		t.Fatal("stored unreserved result")
	}
	for _, at := range []int64{h.clock.Add(-31 * time.Minute).UnixMilli(), h.clock.Add(time.Hour).UnixMilli()} {
		if stored, settled, err := h.db.StoreLunaTitle(ctx, claudeSession, "过期", at, h.clock.UnixMilli()); err != nil || stored || !settled {
			t.Fatal("stale result accepted")
		}
	}
}

func TestConversationTitleFailClosed(t *testing.T) {
	h := newTitleHarness(t)
	h.core.candidates = []string{claudeSession}
	for name, apply := range map[string]func(){
		"disabled":    func() { h.core.enabled = false },
		"wrong-model": func() { h.core.model = "gpt-6.2-sol" },
		"old-core":    func() { h.core.status = http.StatusNotFound },
		"redirect":    func() { h.core.status = http.StatusFound },
	} {
		h.core.enabled, h.core.model, h.core.status = true, "gpt-6-luna", 0
		apply()
		before := len(h.core.requests)
		h.w.Sync(context.Background())
		if len(h.core.requests) != before+1 {
			t.Fatalf("%s: sent follow-up exchange", name)
		}
		states, _ := h.db.TitleStates(context.Background(), []string{claudeSession})
		if states[claudeSession].AttemptMS != 0 {
			t.Fatalf("%s: reserved without a working gateway", name)
		}
	}
	// 只有 POST 交换，凭据只发往配置的管理地址。
	for i, p := range h.core.paths {
		if p != "POST /v0/management/conversation-titles" || h.core.auth[i] != "Bearer "+testKey {
			t.Fatalf("unexpected request %s", p)
		}
	}
	// 不合法的管理地址或缺少凭据时不发请求。
	for _, base := range []string{"", "ftp://127.0.0.1", "http://user:pw@127.0.0.1", "http://127.0.0.1/?x=1", "http://127.0.0.1/", "http://127.0.0.1?", "http://127.0.0.1#x", "http://cpa.example.com:18317", "http://8.8.8.8:18317", "http://localhost:18317", "https://user@cpa.example.com"} {
		w := NewConversationTitles(h.db, func(context.Context) (string, string) { return base, testKey })
		before := len(h.core.requests)
		w.Sync(context.Background())
		if len(h.core.requests) != before {
			t.Fatalf("contacted invalid base %q", base)
		}
	}
	for _, bad := range []string{"", "x", strings.Repeat("长", 37), "含\n换行", "<b>标签</b>"} {
		if _, ok := cleanLunaTitle(bad); ok {
			t.Fatalf("accepted title %q", bad)
		}
	}
}

func TestTitlePolicyCooldown(t *testing.T) {
	for _, provider := range []string{"codex", "claude", "gemini", "gemini-cli", "openai:自建网关", "openai:" + strings.Repeat("a", 256)} {
		r := titleExchangeResult{PolicyVersion: 2, Provider: provider, Model: strings.Repeat("b", 256), IntervalMinutes: 1440}
		if got := r.cooldown(); got != 24*time.Hour {
			t.Errorf("provider %q: cooldown %s", provider, got)
		}
		r.IntervalMinutes = 30
		if got := r.cooldown(); got != 30*time.Minute {
			t.Errorf("provider %q: cooldown %s", provider, got)
		}
	}
}

func TestTitlePolicyInvalidNoReservationOrAck(t *testing.T) {
	h := newTitleHarness(t)
	ctx := context.Background()
	h.core.candidates = []string{claudeSession}
	h.core.titles = []map[string]any{{"session_id": testSession, "title": "不应接收", "generated_at_ms": h.clock.UnixMilli()}}
	for _, invalid := range []map[string]any{
		{"policy_version": 1}, {"policy_version": 3}, {"policy_version": 0},
		{"provider": ""}, {"provider": "unsupported"}, {"provider": "openai:"}, {"provider": "openai: named"},
		{"provider": "openai:name "}, {"provider": "openai:na\tme"}, {"provider": "openai:" + strings.Repeat("界", 86)},
		{"model": ""}, {"model": " with-space"}, {"model": "control\x00"}, {"model": strings.Repeat("界", 86)},
		{"interval_minutes": 0}, {"interval_minutes": 29}, {"interval_minutes": 1441}, {"interval_minutes": 30.5},
		{"interval_minutes": "60"}, {"interval_minutes": int64(1) << 60},
	} {
		h.core.policy = map[string]any{"policy_version": 2, "provider": "codex", "interval_minutes": 60}
		for k, v := range invalid {
			h.core.policy[k] = v
		}
		before := len(h.core.requests)
		h.sync(time.Second)
		states, err := h.db.TitleStates(ctx, []string{claudeSession})
		if err != nil || states[claudeSession].AttemptMS != 0 || len(h.core.requests) != before+1 {
			t.Fatalf("accepted invalid policy %v: %v", invalid, err)
		}
	}
}

func TestTitlePolicyRefreshUsesCurrentIntervalAndPersistedAttempt(t *testing.T) {
	h := newTitleHarness(t)
	h.core.policy = map[string]any{"policy_version": 2, "provider": "gemini", "interval_minutes": 90}
	h.core.model = "gemini-flash"
	h.core.candidates = []string{claudeSession}
	at := h.clock.UnixMilli()
	if next := h.sync(0); len(next.Approve) != 1 {
		t.Fatalf("initial approval: %+v", next)
	}
	h.core.titles = []map[string]any{{"session_id": claudeSession, "title": "自动标题", "generated_at_ms": at}}
	if next := h.sync(time.Second); len(next.Ack) != 1 {
		t.Fatalf("missing ack: %+v", next)
	}
	if name, mode := h.display(claudeSession); name != "自动标题" || mode != "luna" {
		t.Fatalf("unexpected title %q %q", name, mode)
	}
	h.core.titles = nil
	h.w = NewConversationTitles(h.db, h.w.setup)
	h.w.now = func() time.Time { return h.clock }
	if next := h.sync(31 * time.Minute); len(next.Skip) != 1 || len(next.Approve) != 0 {
		t.Fatalf("restart lost 90-minute cooldown: %+v", next)
	}
	h.core.policy["interval_minutes"] = 60
	if next := h.sync(29*time.Minute - time.Second - time.Millisecond); len(next.Skip) != 1 || len(next.Approve) != 0 {
		t.Fatalf("approved early: %+v", next)
	}
	if next := h.sync(time.Millisecond); len(next.Approve) != 1 {
		t.Fatalf("not approved at 60-minute boundary: %+v", next)
	}
}

func TestTitleReservationIntervalBounds(t *testing.T) {
	db := newCatchUpTestStore(t).Settings
	for _, d := range []time.Duration{0, 30*time.Minute - time.Second, 24*time.Hour + time.Second} {
		approve, _, err := db.ReserveLunaTitlesWithInterval(context.Background(), []string{claudeSession}, time.Now().UnixMilli(), 1, d)
		if err == nil || len(approve) != 0 {
			t.Fatalf("accepted cooldown %s", d)
		}
	}
}

func TestConversationTitleApproveBatchBounded(t *testing.T) {
	h := newTitleHarness(t)
	for i := 0; i < 6; i++ {
		h.core.candidates = append(h.core.candidates, "claude:abcdef01-0123-4567-8abc-12345678900"+string(rune('0'+i)))
	}
	if next := h.sync(0); len(next.Approve) != titleApproveLimit {
		t.Fatalf("approved %d", len(next.Approve))
	}
	if next := h.sync(time.Second); len(next.Approve) != titleApproveLimit || len(next.Skip) != titleApproveLimit {
		t.Fatalf("second round %+v", next)
	}
}

// 单独持久化的网关许可：每次留位仅允许一个结果落库，旧 AttemptMS 只作冷却。
func TestLunaGrantSingleUse(t *testing.T) {
	ctx := context.Background()
	db := newCatchUpTestStore(t).Settings
	now := time.Unix(1_800_000_000, 0).UnixMilli()
	id := claudeSession
	if approve, _, err := db.ReserveLunaTitles(ctx, []string{id}, now, 2); err != nil || len(approve) != 1 {
		t.Fatal("reserve", err)
	}
	if stored, settled, err := db.StoreLunaTitle(ctx, id, "新的标题", now+3000, now+3000); err != nil || !stored || !settled {
		t.Fatal("first result", stored, err)
	}
	// 1. 同一次留位下，较早生成的旧结果和重复投递都不能覆盖已落库的标题。
	for _, tc := range []struct {
		title string
		at    int64
	}{{"旧的标题", now - 10000}, {"旧的标题", now + 1000}, {"新的标题", now + 3000}, {"另一个标题", now + 4000}} {
		if stored, settled, err := db.StoreLunaTitle(ctx, id, tc.title, tc.at, now+5000); err != nil || stored || !settled {
			t.Fatalf("grant reused by %q@%d: stored=%v err=%v", tc.title, tc.at, stored, err)
		}
	}
	states, _ := db.TitleStates(ctx, []string{id})
	if states[id].Generated != "新的标题" || states[id].AttemptMS != now {
		t.Fatalf("state changed: %+v", states[id])
	}
}

func TestLunaGrantRequiresFreshReservation(t *testing.T) {
	ctx := context.Background()
	raw, err := sqliterepo.Open(filepath.Join(t.TempDir(), "titles.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = raw.Close() })
	db := setting.New(raw)
	now := time.Unix(1_800_000_000, 0).UnixMilli()
	day := (24 * time.Hour).Milliseconds()
	// 2. 一天前的留位已过期，不能接收现在的结果。
	if approve, _, err := db.ReserveLunaTitles(ctx, []string{claudeSession}, now-day, 2); err != nil || len(approve) != 1 {
		t.Fatal("reserve", err)
	}
	if stored, settled, err := db.StoreLunaTitle(ctx, claudeSession, "过期许可", now, now); err != nil || stored || !settled {
		t.Fatal("stale reservation accepted", stored, err)
	}
	// 旧版按 Key 授权留下的 AttemptMS 只保留冷却作用，不是网关许可。
	legacy := `{"Manual":"","Pinned":"","Generated":"","AttemptMS":` + strconv.FormatInt(now-1000, 10) + `}`
	if _, err := raw.ExecContext(ctx, "insert into settings(key,value,updated_at_ms) values(?,?,1)", "conversation-state:"+testSession, legacy); err != nil {
		t.Fatal(err)
	}
	if stored, _, err := db.StoreLunaTitle(ctx, testSession, "旧授权", now, now); err != nil || stored {
		t.Fatal("legacy AttemptMS treated as grant")
	}
	if approve, skip, err := db.ReserveLunaTitles(ctx, []string{testSession}, now, 2); err != nil || len(approve) != 0 || len(skip) != 1 {
		t.Fatal("legacy cooldown ignored", approve, skip, err)
	}
	// 生成时间必须在本次留位之后、批准加生成时限之内；稍晚收到仍可接收。
	fresh := "codex:00000000-0000-4000-8000-000000000003"
	if approve, _, err := db.ReserveLunaTitles(ctx, []string{fresh}, now, 2); err != nil || len(approve) != 1 {
		t.Fatal("reserve fresh", err)
	}
	for _, at := range []int64{now - 1, now + setting.LunaGrantWindow.Milliseconds() + 1} {
		if stored, _, _ := db.StoreLunaTitle(ctx, fresh, "时间越界", at, now+1000); stored {
			t.Fatalf("out-of-window generation at %d accepted", at)
		}
	}
	// 越界结果不消耗许可；时限内生成、几分钟后才收到的结果仍可接收（模拟 CPAMP 重启后的新 worker）。
	late := now + 10*time.Minute.Milliseconds()
	if stored, settled, err := db.StoreLunaTitle(ctx, fresh, "稍晚收到", now+2000, late); err != nil || !stored || !settled {
		t.Fatal("valid late delivery rejected", stored, err)
	}
}

func TestManagementBasePolicy(t *testing.T) {
	for base, want := range map[string]bool{
		"https://cpa.example.com:18317": true,
		"http://127.0.0.1:18317":        true,
		"http://[::1]:18317":            true,
		"http://10.1.1.201:18417":       true,
		"http://192.168.1.2:8317":       true,
		"http://cpa.example.com:18317":  false,
		"http://8.8.8.8:18317":          false,
		"http://localhost:18317":        false,
		"https://cpa.example.com/?a=1":  false,
		"https://cpa.example.com#x":     false,
	} {
		if got := validManagementBase(base); got != want {
			t.Fatalf("validManagementBase(%q) = %v want %v", base, got, want)
		}
	}
}
