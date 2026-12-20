package setting

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"
)

const ConversationTitlePrefix = "conversation-title:"

var codexSessionID = regexp.MustCompile(`^codex:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

type ConversationTitle struct {
	SessionID   string `json:"session_id"`
	Title       string `json:"title"`
	UpdatedAtMS int64  `json:"updated_at_ms"`
}

func (r *repository) SaveConversationTitles(ctx context.Context, items []ConversationTitle) error {
	if len(items) > 500 {
		return errors.New("at most 500 titles per batch")
	}
	for i := range items {
		items[i].Title = strings.TrimSpace(items[i].Title)
		if !codexSessionID.MatchString(items[i].SessionID) || items[i].Title == "" || !utf8.ValidString(items[i].Title) || len(items[i].Title) > 2048 || items[i].UpdatedAtMS <= 0 {
			return errors.New("invalid Codex session ID, title or update time")
		}
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, item := range items {
		_, err = tx.ExecContext(ctx, `insert into settings(key, value, updated_at_ms) values(?, ?, ?)
   on conflict(key) do update set value=excluded.value, updated_at_ms=excluded.updated_at_ms
   where excluded.updated_at_ms >= settings.updated_at_ms`, ConversationTitlePrefix+item.SessionID, item.Title, item.UpdatedAtMS)
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

// SearchConversationIDs 每次检索只解析一次标题，多个聚合与分页查询复用匹配结果。
func (r *repository) SearchConversationIDs(ctx context.Context, query string) ([]string, error) {
	query = strings.ToLower(strings.TrimSpace(query))
	if query == "" {
		return nil, nil
	}
	rows, err := r.db.QueryContext(ctx, "select key, value from settings where key glob ?", ConversationTitlePrefix+"*")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var key, title string
		if err := rows.Scan(&key, &title); err != nil {
			return nil, err
		}
		if strings.Contains(strings.ToLower(title), query) {
			ids = append(ids, strings.TrimPrefix(key, ConversationTitlePrefix))
		}
	}
	return ids, rows.Err()
}
