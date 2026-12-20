package usageevent

import (
	"context"
	"maps"

	"golang.org/x/sync/errgroup"
)

// 一片保留可合并的原始和、样本数和分组键。所有平均值和整体 P95 在最后计算。
type seriesPart struct {
	UsageSeries
	dimensions    seriesDimensions
	grouped       map[seriesPointKey]*TimelinePoint
	order         []seriesPointKey
	zeroModels    map[string]bool
	days          map[int64]bool
	latency, ttft p95Tail
}

// 仅拆分按自然日统计的长窗口，确保分界线不切开小时或日桶。
func seriesSplit(filter AnalyticsFilter, opts SeriesOptions) int64 {
	if !opts.Parallel || !opts.Summary || !opts.TaskCounts || opts.Granularity != "day" || filter.FromMS >= filter.ToMS {
		return 0
	}
	mid := filter.FromMS + (filter.ToMS-filter.FromMS)/2
	split := resolveBucketMS(mid, "day", opts.Location)
	if split <= filter.FromMS || split >= filter.ToMS ||
		resolveBucketMS(split, "day", opts.Location) != split || resolveBucketMS(split-1, "day", opts.Location) >= split {
		return 0
	}
	return split
}

func (r *repository) UsageSeriesWithFilter(ctx context.Context, filter AnalyticsFilter, opts SeriesOptions) (UsageSeries, error) {
	if opts.AccountStats {
		opts.APIKeyStats = true
	}
	// 「全部」用 1 表示无下限。通过时间索引定位第一条记录，避免为 1970 年起的空日期建块。
	if opts.History && opts.AccountStats && filter.FromMS == 1 {
		var first int64
		if err := r.db.QueryRowContext(ctx, "select coalesce(min(timestamp_ms),1) from usage_events where timestamp_ms>=1 and timestamp_ms<?", filter.ToMS).Scan(&first); err != nil {
			return UsageSeries{}, err
		}
		filter.FromMS = first
	}
	if opts.History && opts.Summary && opts.TaskCounts && filter.FromMS > 0 && filter.ToMS-filter.FromMS >= 2*historyDay && filter.ToMS-filter.FromMS <= 3660*historyDay {
		if days := localDays(filter, opts.Location); len(days) > 0 {
			return r.seriesByDay(ctx, filter, opts, days)
		}
	}
	var part seriesPart
	split := seriesSplit(filter, opts)
	if split != 0 && r.db.Stats().MaxOpenConnections >= 4 && r.seriesWorker.TryLock() {
		defer r.seriesWorker.Unlock()
		// 两个读连接采用同一自增 ID 上界。查询期间新写入的历史事件留到下次统计。
		if err := r.db.QueryRowContext(ctx, "select coalesce(max(id), 0) from usage_events").Scan(&filter.maxEventID); err != nil {
			return UsageSeries{}, err
		}
		if filter.maxEventID > 0 {
			if err := r.scanSeriesPair(ctx, filter, opts, split, &part); err != nil {
				return UsageSeries{}, err
			}
			return r.finishSeries(ctx, filter, opts, &part)
		}
	}
	if err := r.scanSeries(ctx, filter, opts, &part, nil); err != nil {
		return UsageSeries{}, err
	}
	return r.finishSeries(ctx, filter, opts, &part)
}

func (r *repository) scanSeriesPair(ctx context.Context, filter AnalyticsFilter, opts SeriesOptions, split int64, recent *seriesPart) error {
	olderFilter, recentFilter := filter, filter
	olderFilter.ToMS, recentFilter.FromMS = split, split
	var older seriesPart
	g, groupCtx := errgroup.WithContext(ctx)
	g.Go(func() error {
		// 新片倒序确定全局最近 500 个任务，再让旧片独立寻找这些任务的失败重试。
		// 新片不足 500 个时，等它读完后再由旧片补齐，不会在两个片内分别截断。
		startOlder := func() {
			older.dimensions.tasks = maps.Clone(recent.dimensions.tasks)
			older.dimensions.cutoff = recent.dimensions.cutoff
			g.Go(func() error { return r.scanSeries(groupCtx, olderFilter, opts, &older, nil) })
		}
		return r.scanSeries(groupCtx, recentFilter, opts, recent, startOlder)
	})
	if err := g.Wait(); err != nil {
		return err
	}
	// 保持倒序扫描的顺序，最终统一翻转成时间正序。
	recent.order = append(recent.order, older.order...)
	maps.Copy(recent.grouped, older.grouped)
	maps.Copy(recent.zeroModels, older.zeroModels)
	maps.Copy(recent.days, older.days)
	recent.Percentiles = append(recent.Percentiles, older.Percentiles...)
	recent.Totals.ZeroTokenCalls += older.Totals.ZeroTokenCalls
	recent.Totals.CacheHitTokens += older.Totals.CacheHitTokens
	recent.Totals.CacheInputTokens += older.Totals.CacheInputTokens
	recent.Totals.LatencySamples += older.Totals.LatencySamples
	recent.Totals.AvgLatencyMS.Float64 += older.Totals.AvgLatencyMS.Float64
	recent.latency.merge(older.latency)
	recent.ttft.merge(older.ttft)
	recent.dimensions.merge(&older.dimensions)
	return ctx.Err()
}

func (d *seriesDimensions) merge(other *seriesDimensions) {
	for k, failed := range other.tasks {
		d.tasks[k] = d.tasks[k] || failed
	}
	d.tied = d.tied || other.tied
	for k, v := range other.fallbackProviders {
		d.fallbackProviders[k] = max(d.fallbackProviders[k], v)
	}
	mergeSeriesStats(d.channels, other.channels)
	mergeSeriesStats(d.keys, other.keys)
}

func mergeSeriesStats[K comparable](dst, src map[K]*APIKeyModelStat) {
	for key, b := range src {
		mergeSeriesStat(dst, key, b)
	}
}
func mergeSeriesStat[K comparable](dst map[K]*APIKeyModelStat, key K, b *APIKeyModelStat) {
	a := dst[key]
	if a == nil {
		dst[key] = b
		return
	}
	a.Source = max(a.Source, b.Source)
	a.AccountSnapshot = max(a.AccountSnapshot, b.AccountSnapshot)
	a.AuthLabelSnapshot = max(a.AuthLabelSnapshot, b.AuthLabelSnapshot)
	a.AuthProviderSnapshot = max(a.AuthProviderSnapshot, b.AuthProviderSnapshot)
	a.LastSeenMS = max(a.LastSeenMS, b.LastSeenMS)
	a.Calls += b.Calls
	a.SuccessCalls += b.SuccessCalls
	a.FailureCalls += b.FailureCalls
	a.InputTokens += b.InputTokens
	a.OutputTokens += b.OutputTokens
	a.CachedTokens += b.CachedTokens
	a.CacheReadTokens += b.CacheReadTokens
	a.CacheCreationTokens += b.CacheCreationTokens
	a.TotalTokens += b.TotalTokens
	a.LongInputTokens += b.LongInputTokens
	a.LongOutputTokens += b.LongOutputTokens
	a.LongCachedTokens += b.LongCachedTokens
	a.LongCacheReadTokens += b.LongCacheReadTokens
	a.LongCacheCreationTokens += b.LongCacheCreationTokens
	a.LatencySamples += b.LatencySamples
	a.AvgLatencyMS.Float64 += b.AvgLatencyMS.Float64
}

// 分片已压缩过尾部时，样本总数仍按原始数量累加。每片前 K 名的并集必含全局前 K。
func (t *p95Tail) merge(other p95Tail) {
	t.count += other.count
	if t.overflow() {
		return
	}
	for _, v := range other.values {
		t.keep(v)
	}
}
