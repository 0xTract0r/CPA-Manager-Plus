package worker

import (
	"bufio"
	"encoding/json"
	"io"
	"regexp"
	"strings"
	"unicode/utf8"
)

var (
	sensitiveLine = regexp.MustCompile(`(?i)bearer|authorization|password|passphrase|secret|private[ _-]?key|api[ _-]?key|cookie|token\s*[:=]|credential|auth[-_ ]?key|passwd|ssh-rsa|signing|住址|地址|姓名|手机号|电话|联系人|access[ _-]?key|凭据|密钥|密码|验证码|口令|私钥|身份证|银行卡|\x60|^\s*[<{[]`)
	privateToken  = regexp.MustCompile(`(?i)\S*[@/\\:=]\S*|(?:sk|ghp|github_pat|xox[baprs])[-_][a-z0-9_-]+|[a-z0-9_-]{16,}|[0-9][0-9 .()-]{5,}[0-9]|[a-z0-9-]+(?:\.[a-z0-9-]+){1,}`)
)

func userExcerpt(raw io.Reader, session string) string {
	// 仅解析同一会话的第一个请求对象。上游请求和模型输出不进入后续处理。
	body := bufio.NewReaderSize(raw, 64<<10)
	claude := strings.HasPrefix(session, "claude:")
	match := false
	for total := 0; ; {
		part, err := body.ReadSlice('\n')
		total += len(part)
		if err != nil || total > 64<<10 {
			return ""
		}
		line := strings.TrimRight(string(part), "\r\n")
		if line == "=== REQUEST BODY ===" {
			break
		}
		k, v, ok := strings.Cut(line, ":")
		if claude {
			if !ok || !strings.EqualFold(k, "x-claude-code-session-id") {
				continue
			}
			if match || "claude:"+strings.ToLower(strings.TrimSpace(v)) != session {
				return ""
			}
			match = true
			continue
		}
		if !ok || (!strings.EqualFold(k, "session_id") && !strings.EqualFold(k, "session-id")) {
			continue
		}
		if "codex:"+strings.TrimSpace(v) != session {
			return ""
		}
		match = true
	}
	if !match {
		return ""
	}
	if claude {
		return sanitizeExcerpt(claudeUserText(body))
	}
	var data struct {
		Input json.RawMessage `json:"input"`
	}
	if json.NewDecoder(body).Decode(&data) != nil {
		return ""
	}
	var text string
	if json.Unmarshal(data.Input, &text) != nil {
		var msgs []struct {
			Role    string
			Content json.RawMessage
		}
		if json.Unmarshal(data.Input, &msgs) != nil {
			return ""
		}
		for i := len(msgs) - 1; i >= 0; i-- {
			if msgs[i].Role != "user" {
				continue
			}
			msg := msgs[i].Content
			if json.Unmarshal(msg, &text) != nil {
				var parts []struct{ Type, Text string }
				if json.Unmarshal(msg, &parts) != nil {
					return ""
				}
				for j := len(parts) - 1; j >= 0; j-- {
					if parts[j].Type == "input_text" && strings.TrimSpace(parts[j].Text) != "" {
						text = parts[j].Text
						break
					}
				}
			}
			break
		}
	}
	text = strings.TrimSpace(text)
	if _, request, ok := strings.Cut(text, "## My request"); ok {
		text = strings.TrimLeft(strings.TrimPrefix(request, " for Codex"), ": \n\t")
	}
	return sanitizeExcerpt(text)
}

func sanitizeExcerpt(text string) string {
	if text == "" || sensitiveLine.MatchString(text) || strings.ContainsAny(text, "<>{}") {
		return ""
	}
	clean := strings.Join(strings.Fields(privateToken.ReplaceAllString(text, " ")), " ")
	if utf8.RuneCountInString(clean) < 4 {
		return ""
	}
	return string([]rune(clean)[:min(160, utf8.RuneCountInString(clean))])
}

// Claude Code 把工具结果也放在 user 角色下。只跳过纯工具回合，
// 遇到真实用户回合后即停止，不能因图片、指令或敏感内容回退到旧消息。
func claudeUserText(body io.Reader) string {
	var data struct {
		Messages []struct {
			Role    string
			Content json.RawMessage
		}
	}
	if json.NewDecoder(body).Decode(&data) != nil {
		return ""
	}
	for i := len(data.Messages) - 1; i >= 0; i-- {
		m := data.Messages[i]
		if m.Role != "user" {
			continue
		}
		var text string
		if json.Unmarshal(m.Content, &text) == nil {
			return strings.TrimSpace(text)
		}
		var parts []struct{ Type, Text string }
		if json.Unmarshal(m.Content, &parts) != nil || len(parts) == 0 {
			return ""
		}
		hasTool := false
		for j := len(parts) - 1; j >= 0; j-- {
			part := parts[j]
			if part.Type == "tool_result" {
				hasTool = true
				continue
			}
			if part.Type != "text" {
				return ""
			}
			t := strings.TrimSpace(part.Text)
			if strings.HasPrefix(t, "<system-reminder>") && strings.HasSuffix(t, "</system-reminder>") {
				continue
			}
			return t
		}
		if !hasTool {
			return ""
		}
	}
	return ""
}
