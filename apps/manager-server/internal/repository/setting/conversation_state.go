package setting

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

const statePrefix = "conversation-state:"

type TitleState struct {
	Manual     string
	Pinned     string
	PinnedMode string `json:",omitempty"`
	Generated  string
	// AttemptMS 仅表示冷却起点（含旧版按 Key 授权留下的值），不代表可落库许可。
	AttemptMS int64
	// GrantMS 是本轮网关留位的一次性许可，落库或明确丢弃后清零。
	GrantMS int64  `json:",omitempty"`
	Synced  string `json:"-"`
}

func (s TitleState) Display() (string, string, bool) {
	if s.Manual != "" {
		return s.Manual, "manual", s.Pinned != ""
	}
	if s.Pinned != "" {
		// 老数据只保存了固定文本。生成名仍在原字段，优先匹配明确的来源。
		if s.PinnedMode == "luna" || (s.PinnedMode == "" && s.Pinned == s.Generated && s.Pinned != s.Synced) {
			return s.Pinned, "luna", true
		}
		return s.Pinned, "synced", true
	}
	if s.Synced != "" {
		return s.Synced, "synced", false
	}
	if s.Generated != "" {
		return s.Generated, "luna", false
	}
	return "", "", false
}

func ValidThread(id string) bool { return threadID.MatchString(id) }

type titleReader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

// 同步值与人工覆盖各自保存，解除固定后立刻恢复最新同步名。nil 表示搜索全部标题。
func ReadTitles(ctx context.Context, db titleReader, ids []string) (map[string]TitleState, error) {
	result := make(map[string]TitleState)
	query := "select key,value from settings where key glob ? or key glob ?"
	args := []any{ConversationTitlePrefix + "*", statePrefix + "*"}
	if ids != nil {
		if len(ids) == 0 {
			return result, nil
		}
		args = nil
		for _, id := range ids {
			args = append(args, ConversationTitlePrefix+id, statePrefix+id)
		}
		// json_each 避免大分页占满 SQLite 参数。
		keys, err := json.Marshal(args)
		if err != nil {
			return nil, err
		}
		args = []any{string(keys)}
		query = "select key,value from settings where key in (select value from json_each(?))"
	}
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var k, v string
		if err = rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		if id, ok := strings.CutPrefix(k, ConversationTitlePrefix); ok {
			s := result[id]
			s.Synced = v
			result[id] = s
		} else {
			id := strings.TrimPrefix(k, statePrefix)
			s := result[id]
			if err = json.Unmarshal([]byte(v), &s); err != nil {
				return nil, err
			}
			result[id] = s
		}
	}
	return result, rows.Err()
}

// TitleStates 读取指定会话的标题状态。
func (r *repository) TitleStates(ctx context.Context, ids []string) (map[string]TitleState, error) {
	return ReadTitles(ctx, r.db, ids)
}

func saveTitleState(ctx context.Context, tx *sql.Tx, id string, s TitleState) error {
	b, err := json.Marshal(s)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `insert into settings(key,value,updated_at_ms) values(?,?,?) on conflict(key) do update set value=excluded.value,updated_at_ms=excluded.updated_at_ms`, statePrefix+id, string(b), time.Now().UnixMilli())
	return err
}

type TitleEdit struct {
	SessionID string `json:"session_id"`
	Title     string `json:"title"`
	Fixed     bool   `json:"fixed"`
}

func (r *repository) EditTitles(ctx context.Context, mode string, items []TitleEdit) (int, error) {
	if len(items) == 0 || len(items) > 500 || (mode != "import" && len(items) != 1) {
		return 0, errors.New("invalid batch")
	}
	ids := make([]string, 0, len(items))
	seen := map[string]bool{}
	for _, item := range items {
		if !ValidThread(item.SessionID) || seen[item.SessionID] || len(item.Title) > 2048 || !utf8.ValidString(item.Title) || strings.ContainsAny(item.Title, "\n\r\x00") {
			return 0, errors.New("invalid title")
		}
		ids = append(ids, item.SessionID)
		seen[item.SessionID] = true
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	states, err := ReadTitles(ctx, tx, ids)
	if err != nil {
		return 0, err
	}
	n := 0
	for _, item := range items {
		s := states[item.SessionID]
		switch mode {
		case "manual", "import":
			if mode == "import" && s.Pinned != "" {
				continue
			}
			s.Manual = strings.TrimSpace(item.Title)
			if s.Manual == "" {
				return 0, errors.New("empty title")
			}
		case "auto":
			s.Manual = ""
		case "pin":
		default:
			return 0, errors.New("invalid action")
		}
		s.Pinned, s.PinnedMode = "", ""
		if item.Fixed && mode != "import" {
			s.Pinned, s.PinnedMode, _ = s.Display()
			if s.Pinned == "" {
				return 0, errors.New("no title to pin")
			}
		}
		if err := saveTitleState(ctx, tx, item.SessionID, s); err != nil {
			return 0, err
		}
		n++
	}
	return n, tx.Commit()
}

// 冷却使用当前策略的间隔，从持久化的上次留位时间起算，重启后仍然有效。
const (
	LunaCooldown     = 30 * time.Minute
	MaxTitleInterval = 24 * time.Hour
)

func (s TitleState) due(at int64, interval time.Duration) bool {
	return s.Synced == "" && s.Manual == "" && s.Pinned == "" &&
		(s.AttemptMS == 0 || at-s.AttemptMS >= interval.Milliseconds())
}

// ReserveLunaTitles 保留旧调用方的 30 分钟默认间隔。
func (r *repository) ReserveLunaTitles(ctx context.Context, ids []string, at int64, limit int) (approve, skip []string, err error) {
	return r.ReserveLunaTitlesWithInterval(ctx, ids, at, limit, LunaCooldown)
}

// ReserveLunaTitlesWithInterval 在一个事务内为可命名的活跃会话留位并写入 AttemptMS。
// approve 为本轮交给 Core 批准的 ID（最多 limit 个）；skip 为已同步、手动、固定
// 或仍在冷却、可确认跳过的 ID。超出 limit 的会话下一轮再处理。
func (r *repository) ReserveLunaTitlesWithInterval(ctx context.Context, ids []string, at int64, limit int, interval time.Duration) (approve, skip []string, err error) {
	if interval < LunaCooldown || interval > MaxTitleInterval {
		return nil, nil, errors.New("invalid title interval")
	}
	if at <= 0 || limit <= 0 || len(ids) == 0 {
		return nil, nil, nil
	}
	valid := make([]string, 0, len(ids))
	seen := map[string]bool{}
	for _, id := range ids {
		if ValidThread(id) && !seen[id] {
			seen[id] = true
			valid = append(valid, id)
		}
	}
	if len(valid) == 0 {
		return nil, nil, nil
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer tx.Rollback()
	states, err := ReadTitles(ctx, tx, valid)
	if err != nil {
		return nil, nil, err
	}
	for _, id := range valid {
		s := states[id]
		if !s.due(at, interval) {
			skip = append(skip, id)
			continue
		}
		if len(approve) == limit {
			continue
		}
		s.AttemptMS, s.GrantMS = at, at
		if err := saveTitleState(ctx, tx, id, s); err != nil {
			return nil, nil, err
		}
		approve = append(approve, id)
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	return approve, skip, nil
}

// LunaGrantWindow 是批准加生成的合理时限：结果的生成时间必须在留位之后、此时限之内。
// 只看生成时间，因此时限内生成但稍晚才收到（如 CPAMP 重启）的结果仍可接收。
const LunaGrantWindow = 5 * time.Minute

// StoreLunaTitle 在事务中核对一次性网关许可后写入生成名。
// 只有本次留位（GrantMS）未消费、生成时间位于 [GrantMS, GrantMS+LunaGrantWindow] 时才允许落库；
// 落库或因优先级明确丢弃时使许可失效，冷却（AttemptMS）与优先级保持不变，重复投递不会覆盖。
// stored 表示已落库，settled 表示可以向 Core 确认（已落库或可确认跳过）。
func (r *repository) StoreLunaTitle(ctx context.Context, id, title string, generatedAt, now int64) (stored, settled bool, err error) {
	if !ValidThread(id) || title == "" || generatedAt <= 0 || generatedAt > now+time.Minute.Milliseconds() {
		return false, true, nil
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return false, false, err
	}
	defer tx.Rollback()
	states, err := ReadTitles(ctx, tx, []string{id})
	if err != nil {
		return false, false, err
	}
	s := states[id]
	grant := s.GrantMS
	if grant == 0 || generatedAt < grant || generatedAt > grant+LunaGrantWindow.Milliseconds() {
		// 没有本次许可或时间不符：不落库，也不消耗仍然有效的许可。
		if grant != 0 && now > grant+LunaGrantWindow.Milliseconds()+LunaCooldown.Milliseconds() {
			// 许可早已过期，顺带清理，避免陈旧许可长期保留。
			s.GrantMS = 0
			if err := saveTitleState(ctx, tx, id, s); err != nil {
				return false, false, err
			}
			if err := tx.Commit(); err != nil {
				return false, false, err
			}
		}
		return false, true, nil
	}
	s.GrantMS = 0
	if s.Synced == "" && s.Manual == "" && s.Pinned == "" {
		s.Generated = title
		stored = true
	}
	if err := saveTitleState(ctx, tx, id, s); err != nil {
		return false, false, err
	}
	if err := tx.Commit(); err != nil {
		return false, false, err
	}
	return stored, true, nil
}
