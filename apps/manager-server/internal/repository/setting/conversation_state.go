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

// 两种客户端独立授权，原 Codex 配置不能自动授权 Claude。
type TitlePolicy string

const (
	CodexTitles  TitlePolicy = "conversation-luna-caller"
	ClaudeTitles TitlePolicy = "conversation-claude-luna-caller"
)

func ThreadPolicy(id string) TitlePolicy {
	if strings.HasPrefix(id, "claude:") {
		return ClaudeTitles
	}
	return CodexTitles
}

type TitleState struct {
	Manual     string
	Pinned     string
	PinnedMode string `json:",omitempty"`
	Generated  string
	AttemptMS  int64
	Synced     string `json:"-"`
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

func (r *repository) TitleCaller(ctx context.Context, policy TitlePolicy) (string, error) {
	if policy != CodexTitles && policy != ClaudeTitles {
		return "", errors.New("unknown title policy")
	}
	var caller string
	err := r.db.QueryRowContext(ctx, "select value from settings where key=?", policy).Scan(&caller)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return caller, err
}

func (r *repository) SetTitleCaller(ctx context.Context, policy TitlePolicy, caller string) error {
	if policy != CodexTitles && policy != ClaudeTitles {
		return errors.New("unknown title policy")
	}
	_, err := r.db.ExecContext(ctx, `insert into settings(key,value,updated_at_ms) values(?,?,?) on conflict(key) do update set value=excluded.value,updated_at_ms=excluded.updated_at_ms`, policy, caller, time.Now().UnixMilli())
	return err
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

func (s TitleState) due(at int64) bool {
	return s.Synced == "" && s.Manual == "" && s.Pinned == "" &&
		(s.AttemptMS == 0 || at-s.AttemptMS >= (30*time.Minute).Milliseconds())
}

// 取日志前检查资格，避免读取已命名或未授权会话。真正发起推理时再原子预留。
func (r *repository) LunaDue(ctx context.Context, id, caller string, at int64) (bool, error) {
	active, err := r.TitleCaller(ctx, ThreadPolicy(id))
	if err != nil || caller == "" || active != caller || !ValidThread(id) {
		return false, err
	}
	states, err := ReadTitles(ctx, r.db, []string{id})
	return err == nil && states[id].due(at), err
}

// 预留生成时间，完成时再次判断优先级。慢响应不能覆盖在途的手动命名或同步更新。
func (r *repository) UpdateLunaTitle(ctx context.Context, id, caller string, at int64, title string) (bool, error) {
	if !ValidThread(id) || caller == "" || at <= 0 {
		return false, nil
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var active string
	if err := tx.QueryRowContext(ctx, "select value from settings where key=?", ThreadPolicy(id)).Scan(&active); err != nil || caller != active {
		return false, err
	}
	states, err := ReadTitles(ctx, tx, []string{id})
	if err != nil {
		return false, err
	}
	s := states[id]
	if s.Synced != "" || s.Manual != "" || s.Pinned != "" {
		return false, nil
	}
	if title == "" {
		if !s.due(at) {
			return false, nil
		}
		s.AttemptMS = at
	} else {
		if s.AttemptMS != at {
			return false, nil
		}
		s.Generated = title
	}
	if err := saveTitleState(ctx, tx, id, s); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}
