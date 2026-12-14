package usageevent

import (
	"database/sql"
	"sort"
	"time"
)

// 空粒度跳过趋势，汇总请求按需读取任务、渠道与 API Key 维度。
type SeriesOptions struct {
	Progress                                                     func(completed, total int, calls, tokens int64)
	History                                                      bool
	Parallel                                                     bool
	Granularity                                                  string
	Location                                                     *time.Location
	Summary, TaskCounts, ChannelShare, APIKeyStats, AccountStats bool
}

type taskKey struct {
	timestamp             string
	sourceHash, authIndex sql.NullString
}

type channelKey struct {
	authIndex sql.NullString
	seriesModelKey
}

type apiKeyGroup struct {
	apiKeyHash, account, label sql.NullString
	provider                   string
	sourceHash                 sql.NullString
	channelKey
}

type seriesDimensions struct {
	taskOverflow bool
	recordTasks  bool
	taskLog      []dayTask
	taskKey
	apiKeyHash, account, label sql.NullString
	source, snapshot, provider string
	tasks                      map[taskKey]bool
	cutoff                     int64
	tied                       bool
	channels                   map[channelKey]*APIKeyModelStat
	fallbackProviders          map[channelKey]string
	keys                       map[apiKeyGroup]*APIKeyModelStat
}

// 只为调用方要求的分组取列，保留 SQL 分组键中 NULL 与空串的区别。
func (d *seriesDimensions) columns(opts SeriesOptions, dest *[]any) string {
	columns := ""
	if opts.TaskCounts || opts.ChannelShare || opts.APIKeyStats {
		columns += ", auth_index"
		*dest = append(*dest, &d.authIndex)
	}
	if opts.TaskCounts || opts.APIKeyStats {
		columns += ", source_hash"
		*dest = append(*dest, &d.sourceHash)
	}
	if opts.TaskCounts {
		// 旧片只需要识别已选任务的失败记录，跳过成功事件的时间字符串。
		if len(d.tasks) == taskBucketLimit {
			columns += ", case when failed=1 then timestamp else '' end"
		} else {
			columns += ", timestamp"
		}
		*dest = append(*dest, &d.timestamp)
		if d.tasks == nil {
			d.tasks = make(map[taskKey]bool)
		}
	}
	if opts.ChannelShare || opts.APIKeyStats {
		columns += ", coalesce(source,''), account_snapshot, auth_label_snapshot, coalesce(auth_provider_snapshot,''), case when coalesce(auth_provider_snapshot,'')='' then coalesce(provider,'') else '' end"
		*dest = append(*dest, &d.source, &d.account, &d.label, &d.snapshot, &d.provider)
	}
	if opts.ChannelShare {
		d.channels = make(map[channelKey]*APIKeyModelStat)
		d.fallbackProviders = make(map[channelKey]string)
	}
	if opts.APIKeyStats {
		columns += ", api_key_hash"
		*dest = append(*dest, &d.apiKeyHash)
		d.keys = make(map[apiKeyGroup]*APIKeyModelStat)
	}
	return columns
}

// 倒序扫描时最先出现的 500 个不同任务即最近的 500 个。后续仍计入它们的失败重试。
// 截止毫秒有其他任务并列时回退到共享 SQL 分组，保持与任务明细选择一致。
func (d *seriesDimensions) addTask(ms int64, failed int) {
	if d.recordTasks && (len(d.tasks) < taskBucketLimit || ms == d.cutoff || failed == 1) {
		if _, seen := d.tasks[d.taskKey]; !seen || failed == 1 {
			if len(d.taskLog) >= 16384 {
				d.taskOverflow = true
				d.recordTasks = false
				d.taskLog = nil
			} else {
				d.taskLog = append(d.taskLog, dayTask{ms, d.timestamp, d.sourceHash, d.authIndex, failed})
			}
		}
	}
	if len(d.tasks) < taskBucketLimit {
		if _, seen := d.tasks[d.taskKey]; !seen {
			d.tasks[d.taskKey] = false
			d.cutoff = ms
		}
	}
	if ms != d.cutoff && failed == 0 {
		return
	}
	if _, ok := d.tasks[d.taskKey]; ok {
		if failed == 1 {
			d.tasks[d.taskKey] = true
		}
	} else if ms == d.cutoff {
		d.tied = true
	}
}

func (d *seriesDimensions) add(model seriesModelKey, ms int64, failed int, input, output, cached, read, creation, total int64, latency sql.NullFloat64) {
	if d.tasks != nil {
		d.addTask(ms, failed)
	}
	if d.channels == nil && d.keys == nil {
		return
	}
	key := channelKey{d.authIndex, model}
	add := func(s *APIKeyModelStat) {
		s.Calls++
		if failed == 0 {
			s.SuccessCalls++
		} else {
			s.FailureCalls++
		}
		s.Source = max(s.Source, d.source)
		s.LastSeenMS = max(s.LastSeenMS, ms)
		s.InputTokens += input
		s.OutputTokens += output
		s.CachedTokens += cached
		s.CacheReadTokens += read
		s.CacheCreationTokens += creation
		s.TotalTokens += total
		s.AddIfLongContext(input, output, cached, read, creation)
		if latency.Valid && latency.Float64 != 0 {
			s.AvgLatencyMS.Float64 += latency.Float64
			s.LatencySamples++
		}
	}
	if d.channels != nil {
		s := d.channels[key]
		if s == nil {
			s = &APIKeyModelStat{AuthIndex: d.authIndex.String, Model: model.model, BillingModel: model.billingModel, ServiceTier: model.serviceTier}
			d.channels[key] = s
		}
		s.AccountSnapshot = max(s.AccountSnapshot, d.account.String)
		s.AuthLabelSnapshot = max(s.AuthLabelSnapshot, d.label.String)
		s.AuthProviderSnapshot = max(s.AuthProviderSnapshot, d.snapshot)
		if s.AuthProviderSnapshot == "" {
			d.fallbackProviders[key] = max(d.fallbackProviders[key], d.provider)
		}
		add(s)
	}
	if d.keys != nil {
		provider := d.snapshot
		if provider == "" {
			provider = d.provider
		}
		k := apiKeyGroup{d.apiKeyHash, d.account, d.label, provider, d.sourceHash, key}
		s := d.keys[k]
		if s == nil {
			s = &APIKeyModelStat{APIKeyHash: d.apiKeyHash.String, AccountSnapshot: d.account.String, AuthLabelSnapshot: d.label.String,
				AuthProviderSnapshot: provider, AuthIndex: d.authIndex.String, SourceHash: d.sourceHash.String, Model: model.model,
				BillingModel: model.billingModel, ServiceTier: model.serviceTier}
			d.keys[k] = s
		}
		add(s)
	}
}

// 账号 SQL 的分组键正好比 Key 统计少 api_key_hash。在除以样本数前合并，
// 仍按原始 NULL/空串区分来源，并保留按模型、计费模型和服务档位拆分的用量。
func (d *seriesDimensions) accountStats() []AccountModelStat {
	groups := make(map[apiKeyGroup]*APIKeyModelStat)
	for key, stat := range d.keys {
		key.apiKeyHash = sql.NullString{}
		copyStat := *stat // 归并时不能覆盖后续还要输出的 Key 统计。
		mergeSeriesStat(groups, key, &copyStat)
	}
	rows := make([]AccountModelStat, 0, len(groups))
	for _, s := range groups {
		row := AccountModelStat{
			AccountSnapshot: s.AccountSnapshot, AuthLabelSnapshot: s.AuthLabelSnapshot, AuthProviderSnapshot: s.AuthProviderSnapshot,
			AuthIndex: s.AuthIndex, Source: s.Source, SourceHash: s.SourceHash, Model: s.Model, BillingModel: s.BillingModel, ServiceTier: s.ServiceTier,
			Calls: s.Calls, SuccessCalls: s.SuccessCalls, FailureCalls: s.FailureCalls, InputTokens: s.InputTokens, OutputTokens: s.OutputTokens,
			CachedTokens: s.CachedTokens, CacheReadTokens: s.CacheReadTokens, CacheCreationTokens: s.CacheCreationTokens,
			TotalTokens: s.TotalTokens, LongContextTokens: s.LongContextTokens, LastSeenMS: s.LastSeenMS, LatencySamples: s.LatencySamples,
		}
		if s.LatencySamples > 0 {
			row.AvgLatencyMS = sql.NullFloat64{Float64: s.AvgLatencyMS.Float64 / float64(s.LatencySamples), Valid: true}
		}
		rows = append(rows, row)
	}
	sort.Slice(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if a.LastSeenMS != b.LastSeenMS {
			return a.LastSeenMS > b.LastSeenMS
		}
		if a.Calls != b.Calls {
			return a.Calls > b.Calls
		}
		if a.AccountSnapshot != b.AccountSnapshot {
			return a.AccountSnapshot < b.AccountSnapshot
		}
		return a.AuthLabelSnapshot < b.AuthLabelSnapshot
	})
	return rows
}

func (d *seriesDimensions) collect(series *UsageSeries) {
	series.TaskCount = int64(len(d.tasks))
	for _, failed := range d.tasks {
		if failed {
			series.TaskFailures++
		}
	}
	avg := func(s *APIKeyModelStat) sql.NullFloat64 {
		if s.LatencySamples == 0 {
			return sql.NullFloat64{}
		}
		return sql.NullFloat64{Float64: s.AvgLatencyMS.Float64 / float64(s.LatencySamples), Valid: true}
	}
	for key, s := range d.channels {
		if s.AuthProviderSnapshot == "" {
			s.AuthProviderSnapshot = d.fallbackProviders[key]
		}
		series.Channels = append(series.Channels, ChannelModelStat{
			AuthIndex: s.AuthIndex, Source: s.Source, AccountSnapshot: s.AccountSnapshot, AuthLabelSnapshot: s.AuthLabelSnapshot,
			AuthProviderSnapshot: s.AuthProviderSnapshot, Model: s.Model, BillingModel: s.BillingModel, ServiceTier: s.ServiceTier,
			Calls: s.Calls, SuccessCalls: s.SuccessCalls, FailureCalls: s.FailureCalls, InputTokens: s.InputTokens,
			OutputTokens: s.OutputTokens, CachedTokens: s.CachedTokens, CacheReadTokens: s.CacheReadTokens,
			CacheCreationTokens: s.CacheCreationTokens, TotalTokens: s.TotalTokens, LongContextTokens: s.LongContextTokens,
			AvgLatencyMS: avg(s), LatencySamples: s.LatencySamples,
		})
	}
	sort.Slice(series.Channels, func(i, j int) bool {
		a, b := series.Channels[i], series.Channels[j]
		if a.Calls != b.Calls {
			return a.Calls > b.Calls
		}
		if a.AuthIndex != b.AuthIndex {
			return a.AuthIndex < b.AuthIndex
		}
		if a.Model != b.Model {
			return a.Model < b.Model
		}
		if a.BillingModel != b.BillingModel {
			return a.BillingModel < b.BillingModel
		}
		return a.ServiceTier < b.ServiceTier
	})
	for _, s := range d.keys {
		s.AvgLatencyMS = avg(s)
		series.APIKeys = append(series.APIKeys, *s)
	}
	sort.Slice(series.APIKeys, func(i, j int) bool {
		a, b := series.APIKeys[i], series.APIKeys[j]
		if a.LastSeenMS != b.LastSeenMS {
			return a.LastSeenMS > b.LastSeenMS
		}
		if a.Calls != b.Calls {
			return a.Calls > b.Calls
		}
		if a.APIKeyHash != b.APIKeyHash {
			return a.APIKeyHash < b.APIKeyHash
		}
		if a.AccountSnapshot != b.AccountSnapshot {
			return a.AccountSnapshot < b.AccountSnapshot
		}
		if a.AuthLabelSnapshot != b.AuthLabelSnapshot {
			return a.AuthLabelSnapshot < b.AuthLabelSnapshot
		}
		if a.AuthProviderSnapshot != b.AuthProviderSnapshot {
			return a.AuthProviderSnapshot < b.AuthProviderSnapshot
		}
		if a.AuthIndex != b.AuthIndex {
			return a.AuthIndex < b.AuthIndex
		}
		if a.SourceHash != b.SourceHash {
			return a.SourceHash < b.SourceHash
		}
		if a.Model != b.Model {
			return a.Model < b.Model
		}
		if a.BillingModel != b.BillingModel {
			return a.BillingModel < b.BillingModel
		}
		return a.ServiceTier < b.ServiceTier
	})
}
