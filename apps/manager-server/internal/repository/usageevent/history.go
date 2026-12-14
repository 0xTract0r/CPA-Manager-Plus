package usageevent

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/gob"
	"errors"
	"io"
	"reflect"
	"slices"
	"sort"
	"time"
)

const (
	historyDay       = int64(24 * time.Hour / time.Millisecond)
	maxHistoryBlocks = 2048
	maxBlockBytes    = 4 << 20
	maxDecodedBlock  = 32 << 20
)

// 不跨筛选范围复用汇总。新增筛选字段默认也会回退到明细。
func unfiltered(f AnalyticsFilter) bool {
	return reflect.DeepEqual(f, AnalyticsFilter{FromMS: f.FromMS, ToMS: f.ToMS, IncludeFailed: true})
}

// 先预留唯一行再计算。并发写入删除该行后，旧计算的 UPDATE 无法复活过期内容。
// 缓存不可写或旧版本无法解码时，原始明细仍为真源。
func cachedBlock[T any](ctx context.Context, r *repository, f AnalyticsFilter, kind string, build func() (T, error)) (T, error) {
	var zero T
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	var id int64
	var data []byte
	err := r.db.QueryRowContext(ctx, `select id,data from usage_analytics_blocks where start_ms=? and end_ms=? and kind=?`, f.FromMS, f.ToMS, kind).Scan(&id, &data)
	if err == nil && len(data) > 0 {
		var result T
		if decodeBlock(data, &result) == nil {
			return result, nil
		}
	}
	if errors.Is(err, sql.ErrNoRows) {
		res, e := r.db.ExecContext(ctx, `insert or ignore into usage_analytics_blocks(start_ms,end_ms,kind) values(?,?,?)`, f.FromMS, f.ToMS, kind)
		if e == nil {
			if n, _ := res.RowsAffected(); n == 1 {
				id, _ = res.LastInsertId()
				// 清理跟随预留行，取消、过大和未完成块同样受容量限制。
				if id > maxHistoryBlocks {
					_, _ = r.db.ExecContext(ctx, `delete from usage_analytics_blocks where id <= (select id from usage_analytics_blocks order by id desc limit 1 offset ?)`, maxHistoryBlocks)
				}
			}
		}
	}
	result, err := build()
	if err != nil {
		return result, err
	}
	if ctx.Err() != nil || id == 0 {
		return result, ctx.Err()
	}
	switch v := any(result).(type) {
	case daySeries:
		if len(v.Keys)+len(v.Channels)+len(v.Points) > 32000 || v.TaskOverflow || v.IncompleteTail {
			return result, nil
		}
	case []ModelStat:
		if len(v) > 32000 {
			return result, nil
		}
	case FilterSelectorValues:
		if len(v.Models)+len(v.APIKeyHashes)+len(v.AuthFiles)+len(v.Providers) > 64000 {
			return result, nil
		}
	}
	var raw bytes.Buffer
	if e := gob.NewEncoder(&raw).Encode(result); e != nil || raw.Len() > maxDecodedBlock {
		return result, nil
	}
	var packed bytes.Buffer
	w, _ := gzip.NewWriterLevel(&packed, gzip.BestSpeed)
	if _, e := w.Write(raw.Bytes()); e != nil || w.Close() != nil || packed.Len() > maxBlockBytes {
		return result, nil
	}
	_, _ = r.db.ExecContext(ctx, "update usage_analytics_blocks set data=? where id=?", packed.Bytes(), id)
	return result, ctx.Err()
}

func decodeBlock(data []byte, dest any) error {
	reader, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return err
	}
	defer reader.Close()
	raw, err := io.ReadAll(io.LimitReader(reader, maxDecodedBlock+1))
	if err != nil || len(raw) > maxDecodedBlock {
		return errors.New("invalid usage rollup")
	}
	return gob.NewDecoder(bytes.NewReader(raw)).Decode(dest)
}

func (r *repository) ModelStatsWithFilter(ctx context.Context, f AnalyticsFilter, limit int) ([]ModelStat, error) {
	if limit > 0 || !useHistory(f) {
		return r.queryModelStats(ctx, f, limit)
	}
	grouped := make(map[seriesModelKey]*ModelStat)
	err := historyRanges(ctx, r, f, "models-v1", func(part AnalyticsFilter) ([]ModelStat, error) { return r.queryModelStats(ctx, part, 0) }, func(stats []ModelStat) {
		for _, v := range stats {
			key := seriesModelKey{v.Model, v.BillingModel, v.ServiceTier}
			a := grouped[key]
			if a == nil {
				grouped[key] = &v
				continue
			}
			a.Calls += v.Calls
			a.SuccessCalls += v.SuccessCalls
			a.InputTokens += v.InputTokens
			a.OutputTokens += v.OutputTokens
			a.ReasoningTokens += v.ReasoningTokens
			a.CachedTokens += v.CachedTokens
			a.CacheReadTokens += v.CacheReadTokens
			a.CacheCreationTokens += v.CacheCreationTokens
			a.LongInputTokens += v.LongInputTokens
			a.LongOutputTokens += v.LongOutputTokens
			a.LongCachedTokens += v.LongCachedTokens
			a.LongCacheReadTokens += v.LongCacheReadTokens
			a.LongCacheCreationTokens += v.LongCacheCreationTokens
			a.TotalTokens += v.TotalTokens
		}
	})
	if err != nil {
		return nil, err
	}
	out := make([]ModelStat, 0, len(grouped))
	for _, stat := range grouped {
		out = append(out, *stat)
	}
	sortSeriesModels(out)
	return out, nil
}

func (r *repository) FilterSelectorValuesWithFilter(ctx context.Context, f AnalyticsFilter) (FilterSelectorValues, error) {
	if !useHistory(f) {
		return r.querySelectors(ctx, f)
	}
	out := FilterSelectorValues{Models: []string{}, APIKeyHashes: []string{}, Providers: []string{}, AuthFiles: []string{}}
	err := historyRanges(ctx, r, f, "options-v1", func(part AnalyticsFilter) (FilterSelectorValues, error) { return r.querySelectors(ctx, part) }, func(opts FilterSelectorValues) {
		out.Models = append(out.Models, opts.Models...)
		out.APIKeyHashes = append(out.APIKeyHashes, opts.APIKeyHashes...)
		out.Providers = append(out.Providers, opts.Providers...)
		out.AuthFiles = append(out.AuthFiles, opts.AuthFiles...)
	})
	if err != nil {
		return FilterSelectorValues{}, err
	}
	for _, list := range []*[]string{&out.Models, &out.APIKeyHashes, &out.Providers, &out.AuthFiles} {
		sort.Strings(*list)
		*list = slices.Compact(*list)
	}
	return out, nil
}

// 这两项不按本地日展示，可按 UTC 对齐；始终先合并原始量，再由服务按当前价目表定价。
func useHistory(f AnalyticsFilter) bool {
	return f.FromMS > 0 && f.ToMS-f.FromMS >= 2*historyDay && f.ToMS-f.FromMS <= 3660*historyDay && unfiltered(f)
}

func historyRanges[T any](ctx context.Context, r *repository, f AnalyticsFilter, kind string, build func(AnalyticsFilter) (T, error), merge func(T)) error {
	for cursor := f.FromMS; cursor < f.ToMS; {
		if err := ctx.Err(); err != nil {
			return err
		}
		part := f
		part.FromMS = cursor
		part.ToMS = cursor + min(historyDay-cursor%historyDay, f.ToMS-cursor)
		var result T
		var err error
		if part.ToMS-cursor == historyDay {
			result, err = cachedBlock(ctx, r, part, kind, func() (T, error) { return build(part) })
		} else {
			result, err = build(part)
		}
		if err != nil {
			return err
		}
		merge(result)
		cursor = part.ToMS
	}
	return nil
}
