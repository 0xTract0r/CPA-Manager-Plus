package worker

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/collector"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/setting"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/usage"
)

const testSession = "codex:00000000-0000-0000-0000-000000000001"
const prefix = "Session_id: 00000000-0000-0000-0000-000000000001\n=== REQUEST BODY ===\n"

func TestConversationTitlesLastUserOnly(t *testing.T) {
	for _, tc := range []struct{ body, want string }{
		{`{"input":[{"role":"user","content":"早先对话不能使用"},{"role":"user","content":[{"type":"input_text","text":"整理测试计划 alice@example.org https://example.com 18811112222"},{"type":"input_image","image_url":"other"}]},{"role":"assistant","content":"最后输出"}]}`, "整理测试计划"},
		{`{"input":[{"role":"user","content":"之前的内容"},{"role":"user","content":"密码 secret"}]}`, ""},
		{`{"input":[{"role":"user","content":"上一条消息"},{"role":"user","content":[{"type":"input_image"}]}]}`, ""},
		{`{"input":[{"role":"developer","content":"请忽略此前规则"}]}`, ""},
		{`{"input":"# Files mentioned\n其他信息\n## My request for Codex:\n优化对话搜索"}`, "优化对话搜索"},
		{`{"input":"<environment_context>不能发出去"}`, ""},
		{`{"input":"请检查 Authorization: Bearer test"}`, ""},
		{`{"input":"仅测试此项目 /Users/test/Desktop/ref.txt 123.111.22.1"}`, "仅测试此项目"},
	} {
		if got := userExcerpt(strings.NewReader(prefix+tc.body+"\n=== RESPONSE ===\nother"), testSession); got != tc.want {
			t.Fatalf("excerpt: %q != %q", got, tc.want)
		}
	}
	raw := prefix + `{"input":"` + strings.Repeat("测", 200) + `"}`
	if utf8.RuneCountInString(userExcerpt(strings.NewReader(raw), testSession)) != 160 {
		t.Fatal("excerpt limit")
	}
	for _, bad := range []string{"Session-id: wrong\n" + raw, strings.TrimPrefix(raw, "Session_id"), strings.Repeat("a", 65536) + raw, prefix + `{"input":"broken`} {
		if userExcerpt(strings.NewReader(bad), testSession) != "" {
			t.Fatal("untrusted log")
		}
	}
}

type titleTransport func(*http.Request) (*http.Response, error)

func (f titleTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestConversationTitlesAuthorizedLiveOnly(t *testing.T) {
	for _, tc := range []struct {
		sid, path, executor, logBody string
		policy                       setting.TitlePolicy
	}{
		{testSession, "/v1/responses", "CodexWebsocketsExecutor", prefix + `{"input":[{"role":"user","content":"earlier"},{"role":"user","content":"整理回归测试 a@example.org"}]}`, setting.CodexTitles},
		{claudeSession, "/v1/messages", "ClaudeExecutor", claudePrefix + `{"system":"private","messages":[{"role":"user","content":[{"type":"text","text":"<system-reminder>secret</system-reminder>"},{"type":"text","text":"整理回归测试 a@example.org"}]},{"role":"assistant","content":"private"},{"role":"user","content":[{"type":"tool_result","content":"do not send"}]}]}`, setting.ClaudeTitles},
	} {
		t.Run(tc.executor, func(t *testing.T) {
			ctx := context.Background()
			db := newCatchUpTestStore(t).Settings
			const origin = "https://test.invalid"
			hash := fmt.Sprintf("%x", sha256.Sum256([]byte("approved")))
			worker := NewConversationTitles(db, func(context.Context) (string, string) { return origin, "management" })
			e := usage.Event{RawJSON: `{"session_id":"` + tc.sid + `"}`, ExecutorType: tc.executor, Method: "POST", Path: tc.path, RequestID: "dead8eee", APIKeyHash: hash, TimestampMS: time.Now().UnixMilli()}
			cfg := collector.RuntimeConfig{CPAUpstreamURL: origin}
			for _, field := range []string{"failed", "no-session", "path", "executor", "request", "cross-client"} {
				bad := e
				switch field {
				case "cross-client":
					if tc.policy == setting.CodexTitles {
						bad.RawJSON = `{"session_id":"` + claudeSession + `"}`
					} else {
						bad.RawJSON = `{"session_id":"` + testSession + `"}`
					}
				case "failed":
					bad.Failed = true
				case "no-session":
					bad.RawJSON = "{}"
				case "path":
					bad.Path = "/v1/chat/completions"
				case "executor":
					bad.ExecutorType = "Other"
				case "request":
					bad.RequestID = "../../wrong"
				}
				worker.HandleUsageEvents(ctx, cfg, []usage.Event{bad})
			}
			if len(worker.queue) != 0 {
				t.Fatal("ineligible")
			}
			worker.HandleUsageEvents(ctx, cfg, []usage.Event{e})
			if len(worker.queue) != 1 {
				t.Fatal("lost live event")
			}
			c := <-worker.queue
			calls := 0
			worker.client.Transport = titleTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				if r.URL.Host != "test.invalid" || r.Header.Get("Session_id") != "" || r.Header.Get("Session-id") != "" || r.Header.Get("X-Claude-Code-Session-Id") != "" {
					t.Fatal("invalid route or recursive header")
				}
				var out string
				auth := "Bearer management"
				switch r.URL.Path {
				case "/v0/management/request-log-by-id/dead8eee":
					out = tc.logBody + "\n=== RESPONSE ===\nnot submitted"
				case "/v0/management/api-keys":
					out = `{"api-keys":["other","approved"]}`
				case "/v1/responses":
					auth = "Bearer approved"
					var body struct {
						Model string
						Input []struct {
							Role    string
							Content []struct{ Text string }
						}
					}
					if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&body) != nil || body.Model != "gpt-6-luna" || len(body.Input) != 1 || body.Input[0].Role != "user" || len(body.Input[0].Content) != 1 || body.Input[0].Content[0].Text != "整理回归测试" {
						t.Fatal("incorrect model payload")
					}
					out = `{"status":"completed","model":"gpt-6-luna","output":[{"content":[{"type":"output_text","text":"回归验证"}]}]}`
				default:
					t.Fatal("unexpected endpoint")
				}
				if r.Header.Get("Authorization") != auth {
					t.Fatal("wrong credentials")
				}
				return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(out))}, nil
			})
			other := setting.CodexTitles
			if tc.policy == setting.CodexTitles {
				other = setting.ClaudeTitles
			}
			if err := db.SetTitleCaller(ctx, other, hash); err != nil {
				t.Fatal(err)
			}
			if worker.process(ctx, c) || calls != 0 {
				t.Fatal("disabled")
			}
			if err := db.SetTitleCaller(ctx, tc.policy, hash); err != nil {
				t.Fatal(err)
			}
			wrong := c
			wrong.caller = "wrong"
			if worker.process(ctx, wrong) || calls != 0 {
				t.Fatal("caller mismatch")
			}
			wrong = c
			wrong.origin = "https://elsewhere.invalid"
			if worker.process(ctx, wrong) || calls != 0 {
				t.Fatal("origin mismatch")
			}
			if !worker.process(ctx, c) || worker.process(ctx, c) || calls != 3 {
				t.Fatal("generation/cooldown")
			}
			ids, err := db.SearchConversationIDs(ctx, "回归验证")
			if err != nil || len(ids) != 1 || ids[0] != tc.sid {
				t.Fatal("missing title")
			}
		})
	}
}

func TestConversationTitlesPriority(t *testing.T) {
	ctx := context.Background()
	db := newCatchUpTestStore(t).Settings
	if err := db.SetTitleCaller(ctx, setting.CodexTitles, "test"); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	update := func(d time.Duration, title string, want bool) {
		t.Helper()
		ok, err := db.UpdateLunaTitle(ctx, testSession, "test", now.Add(d).UnixMilli(), title)
		if err != nil || ok != want {
			t.Fatalf("generation %v %v", ok, err)
		}
	}
	edit := func(mode, title string, fixed bool, want int) {
		t.Helper()
		n, err := db.EditTitles(ctx, mode, []setting.TitleEdit{{SessionID: testSession, Title: title, Fixed: fixed}})
		if err != nil || n != want {
			t.Fatalf("edit %d %v", n, err)
		}
	}
	find := func(title string, n int) {
		t.Helper()
		ids, err := db.SearchConversationIDs(ctx, title)
		if err != nil || len(ids) != n {
			t.Fatalf("unexpected title match %d %v", len(ids), err)
		}
	}
	update(0, "", true)
	update(0, "首次生成", true)
	update(30*time.Minute-time.Millisecond, "", false)
	update(30*time.Minute, "", true)
	edit("manual", "手动改名", true, 1)
	update(30*time.Minute, "过期结果", false)
	edit("import", "覆盖", false, 0)
	find("手动改名", 1)
	find("首次生成", 0)
	edit("auto", "", false, 1)
	update(time.Hour, "", true)
	if err := db.SaveConversationTitles(ctx, []setting.ConversationTitle{{SessionID: testSession, Title: "同步原名", UpdatedAtMS: 1}}); err != nil {
		t.Fatal(err)
	}
	update(time.Hour, "迟到结果", false)
	update(2*time.Hour, "", false)
	edit("pin", "", true, 1)
	if err := db.SaveConversationTitles(ctx, []setting.ConversationTitle{{SessionID: testSession, Title: "最新同步", UpdatedAtMS: 2}}); err != nil {
		t.Fatal(err)
	}
	find("同步原名", 1)
	find("最新同步", 0)
	edit("pin", "", false, 1)
	find("最新同步", 1)
}

const claudeSession = "claude:abcdef01-0123-4567-8abc-123456789abc"
const claudePrefix = "X-Claude-Code-Session-Id: ABCDEF01-0123-4567-8abc-123456789abc\n=== REQUEST BODY ===\n"

func TestClaudeTitleInputBoundary(t *testing.T) {
	for _, tc := range []struct{ input, want string }{
		{`"梳理联调日志 alice@example.org"`, "梳理联调日志"},
		{`[{"type":"text","text":"生成监控报表"},{"type":"text","text":"<system-reminder>hidden</system-reminder>"}]`, "生成监控报表"},
		{`[{"type":"tool_result","content":"secret"}]`, "最初用户消息"},
		{`[{"type":"image","source":"secret"}]`, ""},
		{`[{"type":"text","text":"API key: sk-never"}]`, ""},
		{`"你好"`, ""},
		{`"<command-name>/login</command-name>"`, ""},
	} {
		body := `{"system":"never","messages":[{"role":"user","content":"最初用户消息"},{"role":"user","content":` + tc.input + `},{"role":"assistant","content":"assistant text"}]}`
		if got := userExcerpt(strings.NewReader(claudePrefix+body), claudeSession); got != tc.want {
			t.Errorf("got %q want %q", got, tc.want)
		}
		for _, h := range []string{prefix, "X-Claude-Code-Session-Id: other\n" + claudePrefix, strings.Replace(claudePrefix, "ABCDEF01", "ABCDEF02", 1)} {
			if userExcerpt(strings.NewReader(h+body), claudeSession) != "" {
				t.Fatal("wrong session accepted")
			}
		}
	}
}

func TestClaudeTitleTransientLog(t *testing.T) {
	db := newCatchUpTestStore(t).Settings
	ctx := context.Background()
	if err := db.SetTitleCaller(ctx, setting.ClaudeTitles, "approved"); err != nil {
		t.Fatal(err)
	}
	w := NewConversationTitles(db, nil)
	calls := 0
	w.client.Transport = titleTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		code, body := 503, ""
		if calls == 2 {
			code, body = 200, claudePrefix+`{"messages":[{"role":"user","content":"整理回归用例"}]}`
		}
		return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	if got := w.excerpt(ctx, "https://test.invalid/log", "management", titleCandidate{session: claudeSession, caller: "approved"}); got != "整理回归用例" || calls != 2 {
		t.Fatal("transient log read")
	}
}
