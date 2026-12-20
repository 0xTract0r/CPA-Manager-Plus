package usageevent

import (
	"context"
	"database/sql"
	"sort"
	"time"

	"golang.org/x/sync/errgroup"
)

// 每段只保留归并必需的数据。任务保留本段最新候选、边界并列项和所有失败重试，
// 即使失败发生在另一段、且不在那一段的前 500 名中，也能正确匹配。
type dayTask struct {
	MS                    int64
	Timestamp             string
	SourceHash, AuthIndex sql.NullString
	Failed                int
}
type dayChannel struct {
	Auth     sql.NullString
	Fallback string
	Stat     APIKeyModelStat
}
type dayKey struct {
	Hash, Account, Label, Source, Auth sql.NullString
	Stat                               APIKeyModelStat
}
type daySeries struct {
	TaskOverflow   bool
	Points         []TimelinePoint
	Percentiles    []LatencyPercentiles
	Totals         Aggregate
	Zero           []string
	Tasks          []dayTask
	Channels       []dayChannel
	Keys           []dayKey
	Latency, TTFT  []float64
	IncompleteTail bool
}
type dayRange struct {
	from, to int64
	full     bool
}

func localDays(f AnalyticsFilter, loc *time.Location) []dayRange {
	if loc == nil {
		loc = time.UTC
	}
	var days []dayRange
	for end := f.ToMS; end > f.FromMS; {
		start := resolveBucketMS(end-1, "day", loc)
		// 当地午夜不存在时回退到原始逐行路径，避免跳过前一天的最后一小时。
		if start >= end || resolveBucketMS(start, "day", loc) != start || resolveBucketMS(start-1, "day", loc) >= start || end-start > 2*historyDay {
			return nil
		}
		days = append(days, dayRange{max(start, f.FromMS), end, start >= f.FromMS && resolveBucketMS(end, "day", loc) == end})
		end = start
	}
	return days
}

func (r *repository) readDay(ctx context.Context, f AnalyticsFilter, opts SeriesOptions, day dayRange) (daySeries, error) {
	f.FromMS, f.ToMS = day.from, day.to
	build := func() (daySeries, error) {
		var p seriesPart
		p.dimensions.recordTasks = true
		if err := r.scanSeries(ctx, f, opts, &p, nil); err != nil {
			return daySeries{}, err
		}
		block := daySeries{Totals: p.Totals, Percentiles: p.Percentiles, Tasks: p.dimensions.taskLog, TaskOverflow: p.dimensions.taskOverflow,
			Latency: p.latency.values, TTFT: p.ttft.values,
			IncompleteTail: p.latency.count != len(p.latency.values) || p.ttft.count != len(p.ttft.values)}
		for _, k := range p.order {
			block.Points = append(block.Points, *p.grouped[k])
		}
		for name := range p.zeroModels {
			block.Zero = append(block.Zero, name)
		}
		for k, v := range p.dimensions.channels {
			block.Channels = append(block.Channels, dayChannel{k.authIndex, p.dimensions.fallbackProviders[k], *v})
		}
		for k, v := range p.dimensions.keys {
			block.Keys = append(block.Keys, dayKey{k.apiKeyHash, k.account, k.label, k.sourceHash, k.authIndex, *v})
		}
		// 排序使相同毫秒值连续，压缩跨日样本，保留精确排名。
		sort.Float64s(block.Latency)
		sort.Float64s(block.TTFT)
		return block, nil
	}
	if !day.full || !unfiltered(f) {
		return build()
	}
	zone := "UTC"
	if opts.Location != nil {
		zone = opts.Location.String()
	}
	return cachedBlock(ctx, r, f, "series-v2/"+zone+"/"+opts.Granularity, build)
}

// 全局 P95 按值计数，不能平均各日的 P95。常见的整数毫秒走直接寻址，
// 极高基数或单日已压缩过尾部时仍由原 SQL 返回精确结果。
type dayRank struct {
	count    int64
	ms       []int64
	extra    map[float64]int64
	overflow bool
}

func (h *dayRank) add(samples []float64) {
	if len(samples) == 0 || h.overflow {
		return
	}
	if h.ms == nil {
		h.ms = make([]int64, 65536)
		h.extra = make(map[float64]int64)
	}
	h.count += int64(len(samples))
	for _, v := range samples {
		i := int(v)
		if i > 0 && i < len(h.ms) && float64(i) == v {
			h.ms[i]++
			continue
		}
		h.extra[v]++
		if len(h.extra) > p95TailSize {
			h.overflow = true
			return
		}
	}
}
func (h *dayRank) tail() p95Tail {
	if h.overflow {
		return p95Tail{count: p95TailSize * 20}
	}
	if h.count == 0 {
		return p95Tail{}
	}
	rank := (95*h.count + 99) / 100
	values := make([]float64, 0, len(h.extra))
	for v := range h.extra {
		values = append(values, v)
	}
	sort.Float64s(values)
	i := 0
	for n := 0; n < len(h.ms) || i < len(values); {
		var value float64
		if i < len(values) && (n >= len(h.ms) || values[i] < float64(n)) {
			value = values[i]
			rank -= h.extra[value]
			i++
		} else {
			value = float64(n)
			rank -= h.ms[n]
			n++
		}
		if rank <= 0 {
			return p95Tail{count: 1, values: []float64{value}}
		}
	}
	return p95Tail{}
}

func (p *seriesPart) mergeDay(day daySeries, start int64) {
	d := &p.dimensions
	d.tied = d.tied || day.TaskOverflow
	p.Totals.LatencySamples += day.Totals.LatencySamples
	p.Totals.AvgLatencyMS.Float64 += day.Totals.AvgLatencyMS.Float64
	p.Totals.ZeroTokenCalls += day.Totals.ZeroTokenCalls
	p.Totals.CacheHitTokens += day.Totals.CacheHitTokens
	p.Totals.CacheInputTokens += day.Totals.CacheInputTokens
	for _, m := range day.Zero {
		p.zeroModels[m] = true
	}
	if len(day.Points) > 0 {
		p.days[start] = true
	}
	for i := range day.Points {
		v := &day.Points[i]
		key := seriesPointKey{v.BucketMS, seriesModelKey{v.Model, v.BillingModel, v.ServiceTier}}
		p.order = append(p.order, key)
		p.grouped[key] = v
	}
	p.Percentiles = append(p.Percentiles, day.Percentiles...)
	for _, t := range day.Tasks {
		d.taskKey = taskKey{t.Timestamp, t.SourceHash, t.AuthIndex}
		d.addTask(t.MS, t.Failed)
	}
	for i := range day.Channels {
		c := &day.Channels[i]
		v := &c.Stat
		k := channelKey{c.Auth, seriesModelKey{v.Model, v.BillingModel, v.ServiceTier}}
		d.fallbackProviders[k] = max(d.fallbackProviders[k], c.Fallback)
		mergeSeriesStat(d.channels, k, v)
	}
	for i := range day.Keys {
		a := &day.Keys[i]
		v := &a.Stat
		k := apiKeyGroup{a.Hash, a.Account, a.Label, v.AuthProviderSnapshot, a.Source, channelKey{a.Auth, seriesModelKey{v.Model, v.BillingModel, v.ServiceTier}}}
		mergeSeriesStat(d.keys, k, v)
	}
}

func (r *repository) seriesByDay(ctx context.Context, f AnalyticsFilter, opts SeriesOptions, days []dayRange) (UsageSeries, error) {
	var p seriesPart
	p.grouped = make(map[seriesPointKey]*TimelinePoint)
	p.zeroModels = make(map[string]bool)
	p.days = make(map[int64]bool)
	p.dimensions.tasks = make(map[taskKey]bool)
	p.dimensions.channels = make(map[channelKey]*APIKeyModelStat)
	p.dimensions.fallbackProviders = make(map[channelKey]string)
	p.dimensions.keys = make(map[apiKeyGroup]*APIKeyModelStat)
	scanOpts := opts
	if scanOpts.Granularity == "" {
		scanOpts.Granularity = "day"
	}
	if unfiltered(f) {
		scanOpts.ChannelShare = true
		scanOpts.APIKeyStats = true
	}
	var latency, ttft dayRank
	var calls, tokens int64
	width := 1
	if opts.Parallel && r.db.Stats().MaxOpenConnections >= 4 && r.seriesWorker.TryLock() {
		defer r.seriesWorker.Unlock()
		width = 2
	}
	for offset := 0; offset < len(days); offset += width {
		if err := ctx.Err(); err != nil {
			return UsageSeries{}, err
		}
		batch := make([]daySeries, min(width, len(days)-offset))
		group, groupCtx := errgroup.WithContext(ctx)
		for i := range batch {
			group.Go(func() error {
				var err error
				batch[i], err = r.readDay(groupCtx, f, scanOpts, days[offset+i])
				return err
			})
		}
		if err := group.Wait(); err != nil {
			return UsageSeries{}, err
		}
		for i, day := range batch {
			p.mergeDay(day, days[offset+i].from)
			latency.overflow = latency.overflow || day.IncompleteTail
			latency.add(day.Latency)
			ttft.add(day.TTFT)
			if opts.Progress != nil {
				for _, row := range day.Points {
					calls += row.Calls
					tokens += row.Tokens
				}
				opts.Progress(offset+i+1, len(days), calls, tokens)
			}
		}
	}
	p.latency, p.ttft = latency.tail(), ttft.tail()
	if !opts.ChannelShare {
		p.dimensions.channels = nil
	}
	if !opts.APIKeyStats {
		p.dimensions.keys = nil
	}
	if opts.Granularity == "" {
		p.Percentiles = nil
	}
	return r.finishSeries(ctx, f, opts, &p)
}
