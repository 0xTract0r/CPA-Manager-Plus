package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/setting"
)

// Core 网关持有短摘、调度与标题生成；CPAMP 只经已鉴权的管理连接交换会话 ID、批准和结果。
const (
	titleExchangePath = "/v0/management/conversation-titles"
	titleModel        = "gpt-6-luna"
	titlePollInterval = 20 * time.Second
	// 给本机 Codex 标题同步留出时间。从首次看到候选起算，持续活动不会推迟。
	codexSyncGrace = 90 * time.Second
	// 每轮最多批准的会话数，Core 同时只运行 2 个生成任务。
	titleApproveLimit = 2
	maxTitleTracked   = 512
	maxTitleResponse  = 1 << 20
)

type titleSetup func(context.Context) (base, key string)

type ConversationTitles struct {
	db       setting.Repository
	setup    titleSetup
	client   *http.Client
	now      func() time.Time
	interval time.Duration
	base     string
	firstSee map[string]time.Time
}

func NewConversationTitles(db setting.Repository, setup titleSetup) *ConversationTitles {
	return &ConversationTitles{
		db: db, setup: setup, now: time.Now, interval: titlePollInterval,
		firstSee: map[string]time.Time{},
		// 不跟随重定向，管理凭据只发往当前配置的 CPA 地址。
		client: &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}
}

func (w *ConversationTitles) Run(ctx context.Context) {
	ticker := time.NewTicker(w.interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.Sync(ctx)
		}
	}
}

type titleExchange struct {
	Approve []string `json:"approve"`
	Skip    []string `json:"skip"`
	Ack     []string `json:"ack"`
}

type titleExchangeResult struct {
	Enabled         bool   `json:"enabled"`
	PolicyVersion   int    `json:"policy_version"`
	Provider        string `json:"provider"`
	Model           string `json:"model"`
	IntervalMinutes int    `json:"interval_minutes"`
	Candidates      []struct {
		SessionID string `json:"session_id"`
	} `json:"candidates"`
	Titles []struct {
		SessionID     string `json:"session_id"`
		Title         string `json:"title"`
		GeneratedAtMS int64  `json:"generated_at_ms"`
	} `json:"titles"`
}

// 旧协议只允许固定的 Luna 模型。新版以 Core 已配置的路由为准，不接受残缺或未知策略。
func (r titleExchangeResult) cooldown() time.Duration {
	if r.PolicyVersion == 0 && r.Provider == "" && r.Model == titleModel && r.IntervalMinutes == 0 {
		return setting.LunaCooldown
	}
	if r.PolicyVersion != 2 || r.IntervalMinutes < int(setting.LunaCooldown/time.Minute) || r.IntervalMinutes > int(setting.MaxTitleInterval/time.Minute) {
		return 0
	}
	valid := func(s string) bool {
		return len(s) > 0 && len(s) <= 256 && utf8.ValidString(s) && strings.TrimSpace(s) == s && strings.IndexFunc(s, unicode.IsControl) < 0
	}
	if !valid(r.Model) {
		return 0
	}
	switch r.Provider {
	case "codex", "claude", "gemini", "gemini-cli":
	default:
		if name, ok := strings.CutPrefix(r.Provider, "openai:"); !ok || !valid(name) {
			return 0
		}
	}
	return time.Duration(r.IntervalMinutes) * time.Minute
}

// Sync 执行一轮交换。旧 Core 不支持、开关关闭或连接失败时不留位、不批准，也不回退到其他方案。
func (w *ConversationTitles) Sync(ctx context.Context) {
	base, key := w.setup(ctx)
	if !validManagementBase(base) || key == "" {
		w.reset("")
		return
	}
	if base != w.base {
		w.reset(base)
	}
	state, err := w.exchange(ctx, base, key, titleExchange{})
	interval := state.cooldown()
	if err != nil || !state.Enabled || interval == 0 {
		w.reset(base)
		return
	}
	now := w.now()
	var next titleExchange
	seen := map[string]bool{}
	for _, t := range state.Titles {
		if seen[t.SessionID] {
			continue
		}
		seen[t.SessionID] = true
		title, ok := cleanLunaTitle(t.Title)
		if !ok || !setting.ValidThread(t.SessionID) {
			// 无效结果直接确认丢弃，不写库。
			next.Ack = append(next.Ack, t.SessionID)
			continue
		}
		// 入库失败时不确认，留待下一轮重试。
		if _, settled, err := w.db.StoreLunaTitle(ctx, t.SessionID, title, t.GeneratedAtMS, now.UnixMilli()); err == nil && settled {
			next.Ack = append(next.Ack, t.SessionID)
		}
	}
	var ready []string
	active := map[string]bool{}
	for _, c := range state.Candidates {
		id := c.SessionID
		if !setting.ValidThread(id) || active[id] {
			continue
		}
		active[id] = true
		first, ok := w.firstSee[id]
		if !ok {
			if len(w.firstSee) >= maxTitleTracked {
				continue
			}
			first = now
			w.firstSee[id] = now
		}
		if strings.HasPrefix(id, "codex:") && now.Sub(first) < codexSyncGrace {
			continue
		}
		ready = append(ready, id)
	}
	for id := range w.firstSee {
		if !active[id] {
			delete(w.firstSee, id)
		}
	}
	if len(ready) > 0 {
		approve, skip, err := w.db.ReserveLunaTitlesWithInterval(ctx, ready, now.UnixMilli(), titleApproveLimit, interval)
		if err == nil {
			next.Approve, next.Skip = approve, skip
			for _, id := range append(append([]string(nil), approve...), skip...) {
				delete(w.firstSee, id)
			}
		}
	}
	if len(next.Approve)+len(next.Skip)+len(next.Ack) > 0 {
		// 失败时确认会重发，留位按冷却保护，不会重复生成。
		_, _ = w.exchange(ctx, base, key, next)
	}
}

func (w *ConversationTitles) reset(base string) {
	w.base = base
	clear(w.firstSee)
}

func (w *ConversationTitles) exchange(ctx context.Context, base, key string, body titleExchange) (titleExchangeResult, error) {
	var out titleExchangeResult
	if body.Approve == nil {
		body.Approve = []string{}
	}
	if body.Skip == nil {
		body.Skip = []string{}
	}
	if body.Ack == nil {
		body.Ack = []string{}
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return out, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+titleExchangePath, bytes.NewReader(payload))
	if err != nil {
		return out, err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "cpamp-conversation-title/2")
	res, err := w.client.Do(req)
	if err != nil {
		return out, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return out, errors.New("title exchange unavailable")
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, maxTitleResponse)).Decode(&out); err != nil {
		return out, err
	}
	return out, nil
}

// 只允许不含凭据、查询和片段的管理地址。HTTPS 不限主机；明文 HTTP 只允许 loopback
// 或显式私网 IP（如隔离的 201 测试实例），禁止把管理密钥明文发往公网或主机名。
func validManagementBase(base string) bool {
	u, err := url.Parse(base)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.HasSuffix(base, "/") {
		return false
	}
	switch u.Scheme {
	case "https":
		return true
	case "http":
		ip := net.ParseIP(u.Hostname())
		return ip != nil && (ip.IsLoopback() || ip.IsPrivate())
	}
	return false
}

func cleanLunaTitle(raw string) (string, bool) {
	title := strings.TrimSpace(raw)
	n := utf8.RuneCountInString(title)
	if !utf8.ValidString(title) || n < 2 || n > 36 || strings.ContainsAny(title, "<>{}") || strings.IndexFunc(title, unicode.IsControl) >= 0 {
		return "", false
	}
	return title, true
}
