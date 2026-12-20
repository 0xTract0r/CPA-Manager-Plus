package usageevent

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/setting"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/usage"
)

var (
	longContextThresholdSQL = strconv.FormatInt(usage.LongContextInputTokenThreshold, 10)
	// compatCachedExpr 是"缓存"列(CachedTokens)的口径:实际被命中/写入的缓存量。
	// 现代上报格式直接给 cache_read_tokens/cache_creation_tokens 拆分字段,应取其和,
	// 与"总 Token"(total_tokens 同样计入 cache_read/cache_creation)和"缓存命中率"
	// (取 raw cache_read_tokens)保持一致的实际缓存用量口径。
	// 但历史行只回填了旧版合并字段 cached_tokens/cache_tokens、拆分字段为 0,若直接取
	// 拆分之和会让这些历史行的"缓存"列退化为 0(比旧实现更糟),并使喂给成本计算的缓存量
	// 为 0、丢失缓存折扣、成本被高估。因此做稳健回退:拆分之和 > 0 时用拆分之和;否则回退
	// 到 legacy 合并字段 max(cached_tokens, cache_tokens)。
	compatCachedSplit  = "(coalesce(cache_read_tokens, 0) + coalesce(cache_creation_tokens, 0))"
	compatCachedLegacy = "max(coalesce(cached_tokens, 0), coalesce(cache_tokens, 0))"
	compatCachedExpr   = "(case when " + compatCachedSplit + " > 0 then " + compatCachedSplit + " else " + compatCachedLegacy + " end)"

	// 监控命中率按事件区分输入口径。写入不是命中，仅在无拆分数据时回退旧缓存字段。
	cacheWriteExpr = "max(0, coalesce(cache_creation_tokens, 0))"
	cacheHitExpr   = "(case when cache_read_tokens > 0 or cache_creation_tokens > 0 then max(0, coalesce(cache_read_tokens, 0)) else max(0, " + compatCachedLegacy + ") end)"
	// 仅检查最后一级模型名，避免把 anthropic/gpt-* 的渠道前缀当成模型。
	modelSlugExpr  = `lower(case when instr(model, '/') = 0 then trim(model) else json_extract(replace(json_array(trim(model)), '/', '","'), '$[#-1]') end)`
	cacheInputExpr = "(" + cacheWriteExpr + " + case when " + modelSlugExpr + " like 'claude%' or " + modelSlugExpr + " like 'anthropic%' then max(0, coalesce(input_tokens, 0)) + " + cacheHitExpr + " else max(0, coalesce(input_tokens, 0), " + cacheHitExpr + ") end)"

	compatCachedSplitF  = "(coalesce(f.cache_read_tokens, 0) + coalesce(f.cache_creation_tokens, 0))"
	compatCachedLegacyF = "max(coalesce(f.cached_tokens, 0), coalesce(f.cache_tokens, 0))"
	compatCachedFExpr   = "(case when " + compatCachedSplitF + " > 0 then " + compatCachedSplitF + " else " + compatCachedLegacyF + " end)"

	longInputExpr          = "case when input_tokens > " + longContextThresholdSQL + " then input_tokens else 0 end"
	longOutputExpr         = "case when input_tokens > " + longContextThresholdSQL + " then output_tokens else 0 end"
	longCachedExpr         = "case when input_tokens > " + longContextThresholdSQL + " then " + compatCachedExpr + " else 0 end"
	longCacheReadExpr      = "case when input_tokens > " + longContextThresholdSQL + " then cache_read_tokens else 0 end"
	longCacheCreationExpr  = "case when input_tokens > " + longContextThresholdSQL + " then cache_creation_tokens else 0 end"
	longInputFExpr         = "case when f.input_tokens > " + longContextThresholdSQL + " then f.input_tokens else 0 end"
	longOutputFExpr        = "case when f.input_tokens > " + longContextThresholdSQL + " then f.output_tokens else 0 end"
	longCachedFExpr        = "case when f.input_tokens > " + longContextThresholdSQL + " then " + compatCachedFExpr + " else 0 end"
	longCacheReadFExpr     = "case when f.input_tokens > " + longContextThresholdSQL + " then f.cache_read_tokens else 0 end"
	longCacheCreationFExpr = "case when f.input_tokens > " + longContextThresholdSQL + " then f.cache_creation_tokens else 0 end"
)

type AnalyticsFilter struct {
	maxEventID       int64 // 仅用于分片读取时统一新增事件的截止位置。
	UnresolvedModels []string
	ResolvedModels   []string
	RequestIDs       []string
	FromMS           int64
	ToMS             int64
	SearchQuery      string
	SearchAPIKeyHash string
	// SearchAuthIndices 只扩展 SearchQuery 的 OR 分支；AuthIndices 仍是独立的范围筛选。
	SearchAuthIndices []string
	SearchSessionIDs  []string
	Models            []string
	Providers         []string
	Accounts          []string
	AuthFiles         []string
	AuthIndices       []string
	APIKeyHashes      []string
	SourceHashes      []string
	ProjectIDs        []string
	RequestTypes      []string
	IncludeFailed     bool
	FailedOnly        bool
	MinLatencyMS      int64
	CacheStatus       string
	HeaderErrorKinds  []string
	HeaderErrorCodes  []string
	HeaderQuotaPlans  []string
	HeaderTraceIDs    []string
	// MaxCacheHitRate筛选"低命中率"事件(命中率 < 阈值)。用指针而非 float64
	// 表达"未启用"与"阈值恰好为 0"的区别(0 是合法阈值,理论上排除所有命中率>=0的行)。
	// nil = 不筛选;非 nil = 只保留命中率严格小于该阈值的行(命中率不可计算的行始终排除,
	// 对齐前端 rate === null 时隐藏该行的语义)。
	MaxCacheHitRate *float64
}

var analyticsSearchTextColumns = []string{
	"request_id",
	"event_hash",
	"model",
	"resolved_model",
	"endpoint",
	"method",
	"path",
	"source",
	"source_hash",
	"api_key_hash",
	"auth_index",
	"account_snapshot",
	"auth_label_snapshot",
	"auth_file_snapshot",
	"auth_provider_snapshot",
	"auth_project_id_snapshot",
	"reasoning_effort",
	"service_tier",
	"executor_type",
	"fail_summary",
	"header_quota_plan_type",
	"header_error_kind",
	"header_error_code",
	"header_trace_id",
}

type LatencyPercentiles struct {
	BucketMS     int64
	P95LatencyMS sql.NullFloat64
	P95TTFTMS    sql.NullFloat64
}

type LatencySummary struct {
	P95LatencyMS sql.NullFloat64
	P95TTFTMS    sql.NullFloat64
}

type FilterOptionValues struct {
	Providers        []string
	AuthFiles        []string
	ProjectIDs       []string
	RequestTypes     []string
	HeaderErrorKinds []string
	HeaderErrorCodes []string
	HeaderQuotaPlans []string
	HeaderTraceIDs   []string
}

type FilterSelectorValues struct {
	Models       []string
	APIKeyHashes []string
	Providers    []string
	AuthFiles    []string
}

type TimelinePoint struct {
	usage.LongContextTokens
	BucketMS            int64
	Model               string
	BillingModel        string
	ServiceTier         string
	Calls               int64
	Tokens              int64
	Success             int64
	Failure             int64
	InputTokens         int64
	OutputTokens        int64
	ReasoningTokens     int64
	CachedTokens        int64
	CacheReadTokens     int64
	CacheCreationTokens int64
	AvgLatencyMS        sql.NullFloat64
	LatencySamples      int64
}

type HourlyPoint struct {
	Hour   int
	Calls  int64
	Tokens int64
}

type HeatmapPoint struct {
	usage.LongContextTokens
	Weekday             int
	Hour                int
	Model               string
	BillingModel        string
	ServiceTier         string
	APIKeyHash          string
	Provider            string
	Calls               int64
	SuccessCalls        int64
	FailureCalls        int64
	InputTokens         int64
	OutputTokens        int64
	CachedTokens        int64
	CacheReadTokens     int64
	CacheCreationTokens int64
	TotalTokens         int64
}

type ChannelModelStat struct {
	usage.LongContextTokens
	AuthIndex            string
	Source               string
	AccountSnapshot      string
	AuthLabelSnapshot    string
	AuthProviderSnapshot string
	Model                string
	BillingModel         string
	ServiceTier          string
	Calls                int64
	SuccessCalls         int64
	FailureCalls         int64
	InputTokens          int64
	OutputTokens         int64
	CachedTokens         int64
	CacheReadTokens      int64
	CacheCreationTokens  int64
	TotalTokens          int64
	AvgLatencyMS         sql.NullFloat64
	LatencySamples       int64
}

type FailureSourceStat struct {
	Source               string
	SourceHash           string
	AuthIndex            string
	AccountSnapshot      string
	AuthLabelSnapshot    string
	AuthProviderSnapshot string
	Calls                int64
	FailureCalls         int64
	LastSeenMS           int64
	AvgLatencyMS         sql.NullFloat64
}

type AccountModelStat struct {
	usage.LongContextTokens
	AccountSnapshot      string
	AuthLabelSnapshot    string
	AuthProviderSnapshot string
	AuthIndex            string
	Source               string
	SourceHash           string
	Model                string
	BillingModel         string
	ServiceTier          string
	Calls                int64
	SuccessCalls         int64
	FailureCalls         int64
	InputTokens          int64
	OutputTokens         int64
	CachedTokens         int64
	CacheReadTokens      int64
	CacheCreationTokens  int64
	TotalTokens          int64
	LastSeenMS           int64
	AvgLatencyMS         sql.NullFloat64
	LatencySamples       int64
}

type CredentialModelStat struct {
	usage.LongContextTokens
	ID                    string
	AuthFileSnapshot      string
	AuthIndex             string
	Source                string
	SourceHash            string
	AccountSnapshot       string
	AuthLabelSnapshot     string
	AuthProviderSnapshot  string
	AuthProjectIDSnapshot string
	Model                 string
	BillingModel          string
	ServiceTier           string
	Calls                 int64
	SuccessCalls          int64
	FailureCalls          int64
	InputTokens           int64
	OutputTokens          int64
	CachedTokens          int64
	CacheReadTokens       int64
	CacheCreationTokens   int64
	TotalTokens           int64
	LastSeenMS            int64
	AvgLatencyMS          sql.NullFloat64
	LatencySamples        int64
}

type CredentialTimelinePoint struct {
	usage.LongContextTokens
	ID                    string
	AuthFileSnapshot      string
	AuthIndex             string
	Source                string
	SourceHash            string
	AccountSnapshot       string
	AuthLabelSnapshot     string
	AuthProviderSnapshot  string
	AuthProjectIDSnapshot string
	BucketMS              int64
	Model                 string
	BillingModel          string
	ServiceTier           string
	Calls                 int64
	Tokens                int64
	Success               int64
	Failure               int64
	InputTokens           int64
	OutputTokens          int64
	ReasoningTokens       int64
	CachedTokens          int64
	CacheReadTokens       int64
	CacheCreationTokens   int64
	AvgLatencyMS          sql.NullFloat64
	LatencySamples        int64
}

type APIKeyModelStat struct {
	usage.LongContextTokens
	APIKeyHash           string
	AccountSnapshot      string
	AuthLabelSnapshot    string
	AuthProviderSnapshot string
	AuthIndex            string
	Source               string
	SourceHash           string
	Model                string
	BillingModel         string
	ServiceTier          string
	Calls                int64
	SuccessCalls         int64
	FailureCalls         int64
	InputTokens          int64
	OutputTokens         int64
	CachedTokens         int64
	CacheReadTokens      int64
	CacheCreationTokens  int64
	TotalTokens          int64
	LastSeenMS           int64
	AvgLatencyMS         sql.NullFloat64
	LatencySamples       int64
}

type TaskBucket struct {
	BucketKey           string
	Total               int64
	Success             int64
	Failure             int64
	FirstMS             int64
	LastMS              int64
	Source              string
	SourceHash          string
	AuthIndex           string
	Models              string
	Endpoints           string
	InputTokens         int64
	OutputTokens        int64
	CachedTokens        int64
	CacheReadTokens     int64
	CacheCreationTokens int64
	TotalTokens         int64
	AvgLatencyMS        sql.NullFloat64
	MaxLatencyMS        sql.NullInt64
}

type EventPageItem struct {
	SessionID              string
	ConversationTitle      string
	Telemetry              *usage.Telemetry
	ID                     int64
	RequestID              string
	EventHash              string
	TimestampMS            int64
	Timestamp              string
	Model                  string
	ResolvedModel          string
	Endpoint               string
	Method                 string
	Path                   string
	AuthIndex              string
	Source                 string
	SourceHash             string
	APIKeyHash             string
	AccountSnapshot        string
	AuthLabelSnapshot      string
	AuthFileSnapshot       string
	AuthProviderSnapshot   string
	AuthProjectIDSnapshot  string
	ReasoningEffort        string
	ServiceTier            string
	ExecutorType           string
	InputTokens            int64
	OutputTokens           int64
	CachedTokens           int64
	CacheReadTokens        int64
	CacheCreationTokens    int64
	ReasoningTokens        int64
	TotalTokens            int64
	LatencyMS              sql.NullInt64
	TTFTMS                 sql.NullInt64
	Failed                 bool
	FailStatusCode         sql.NullInt64
	FailSummary            string
	ResponseMetadata       *usage.ResponseHeaderMetadata
	HeaderQuotaRecoverAtMS sql.NullInt64
	HeaderQuotaUsedPercent sql.NullFloat64
	HeaderQuotaPlanType    string
	HeaderErrorKind        string
	HeaderErrorCode        string
	HeaderTraceID          string
}

type EventsPage struct {
	Items        []EventPageItem
	NextBeforeMS int64
	NextBeforeID int64
	HasMore      bool
}

type HeaderSnapshot struct {
	ID                     int64
	EventHash              string
	TimestampMS            int64
	AuthFileSnapshot       string
	AuthIndex              string
	AccountSnapshot        string
	AuthLabelSnapshot      string
	AuthProviderSnapshot   string
	AuthProjectIDSnapshot  string
	Source                 string
	SourceHash             string
	ResponseMetadata       *usage.ResponseHeaderMetadata
	HeaderQuotaRecoverAtMS sql.NullInt64
	HeaderQuotaUsedPercent sql.NullFloat64
	HeaderQuotaPlanType    string
	HeaderErrorKind        string
	HeaderErrorCode        string
	HeaderTraceID          string
}

func (r *repository) AggregateWithFilter(ctx context.Context, filter AnalyticsFilter) (Aggregate, error) {
	where, args := analyticsWhere(filter)
	row := r.db.QueryRowContext(ctx, `select
	count(*) as calls,
	sum(case when failed = 0 then 1 else 0 end),
	sum(case when failed = 1 then 1 else 0 end),
	coalesce(sum(input_tokens), 0),
	coalesce(sum(output_tokens), 0),
	coalesce(sum(reasoning_tokens), 0),
	coalesce(sum(`+compatCachedExpr+`), 0),
	coalesce(sum(`+cacheHitExpr+`), 0),
	coalesce(sum(`+cacheInputExpr+`), 0),
	coalesce(sum(cache_read_tokens), 0),
	coalesce(sum(cache_creation_tokens), 0),
	coalesce(sum(total_tokens), 0),
	avg(nullif(latency_ms, 0)),
	coalesce(sum(case when total_tokens = 0 and failed = 0 then 1 else 0 end), 0)
from usage_events `+where, args...)

	var agg Aggregate
	var success, failure sql.NullInt64
	if err := row.Scan(
		&agg.TotalCalls,
		&success,
		&failure,
		&agg.InputTokens,
		&agg.OutputTokens,
		&agg.ReasoningTokens,
		&agg.CachedTokens,
		&agg.CacheHitTokens,
		&agg.CacheInputTokens,
		&agg.CacheReadTokens,
		&agg.CacheCreationTokens,
		&agg.TotalTokens,
		&agg.AvgLatencyMS,
		&agg.ZeroTokenCalls,
	); err != nil {
		return Aggregate{}, err
	}
	agg.SuccessCalls = success.Int64
	agg.FailureCalls = failure.Int64
	return agg, nil
}

func (r *repository) queryModelStats(ctx context.Context, filter AnalyticsFilter, limit int) ([]ModelStat, error) {
	where, args := analyticsWhere(filter)
	query := `select
	model,
	coalesce(nullif(resolved_model, ''), model) as billing_model,
	coalesce(service_tier, '') as service_tier,
	count(*) as calls,
	sum(case when failed = 0 then 1 else 0 end) as success,
	coalesce(sum(input_tokens), 0),
	coalesce(sum(output_tokens), 0),
	coalesce(sum(reasoning_tokens), 0),
	coalesce(sum(` + compatCachedExpr + `), 0),
	coalesce(sum(cache_read_tokens), 0),
	coalesce(sum(cache_creation_tokens), 0),
	coalesce(sum(` + longInputExpr + `), 0),
	coalesce(sum(` + longOutputExpr + `), 0),
	coalesce(sum(` + longCachedExpr + `), 0),
	coalesce(sum(` + longCacheReadExpr + `), 0),
	coalesce(sum(` + longCacheCreationExpr + `), 0),
	coalesce(sum(total_tokens), 0)
from usage_events ` + where + `
group by model, billing_model, coalesce(service_tier, '')
order by calls desc`
	if limit > 0 {
		query = `with filtered as (
	select * from usage_events ` + where + `
),
top_models as (
	select model, count(*) as model_calls
	from filtered
	group by model
	order by model_calls desc
	limit ?
)
select
	f.model,
	coalesce(nullif(f.resolved_model, ''), f.model) as billing_model,
	coalesce(f.service_tier, '') as service_tier,
	count(*) as calls,
	sum(case when f.failed = 0 then 1 else 0 end) as success,
	coalesce(sum(f.input_tokens), 0),
	coalesce(sum(f.output_tokens), 0),
	coalesce(sum(f.reasoning_tokens), 0),
	coalesce(sum(` + compatCachedFExpr + `), 0),
	coalesce(sum(f.cache_read_tokens), 0),
	coalesce(sum(f.cache_creation_tokens), 0),
	coalesce(sum(` + longInputFExpr + `), 0),
	coalesce(sum(` + longOutputFExpr + `), 0),
	coalesce(sum(` + longCachedFExpr + `), 0),
	coalesce(sum(` + longCacheReadFExpr + `), 0),
	coalesce(sum(` + longCacheCreationFExpr + `), 0),
	coalesce(sum(f.total_tokens), 0)
from filtered f
join top_models t on t.model = f.model
group by f.model, billing_model, coalesce(f.service_tier, '')
order by max(t.model_calls) desc, f.model, calls desc`
		args = append(args, limit)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	stats := make([]ModelStat, 0)
	for rows.Next() {
		var stat ModelStat
		if err := rows.Scan(
			&stat.Model,
			&stat.BillingModel,
			&stat.ServiceTier,
			&stat.Calls,
			&stat.SuccessCalls,
			&stat.InputTokens,
			&stat.OutputTokens,
			&stat.ReasoningTokens,
			&stat.CachedTokens,
			&stat.CacheReadTokens,
			&stat.CacheCreationTokens,
			&stat.LongInputTokens,
			&stat.LongOutputTokens,
			&stat.LongCachedTokens,
			&stat.LongCacheReadTokens,
			&stat.LongCacheCreationTokens,
			&stat.TotalTokens,
		); err != nil {
			return nil, err
		}
		stats = append(stats, stat)
	}
	return stats, rows.Err()
}

func resolveBucketMS(timestampMS int64, granularity string, location *time.Location) int64 {
	if location == nil {
		location = time.UTC
	}
	tm := time.UnixMilli(timestampMS).In(location)
	if granularity == "day" {
		return time.Date(tm.Year(), tm.Month(), tm.Day(), 0, 0, 0, 0, location).UnixMilli()
	}
	return time.Date(tm.Year(), tm.Month(), tm.Day(), tm.Hour(), 0, 0, 0, location).UnixMilli()
}

// UsageSeries 把概览和趋势共享的统计放在同一次过滤扫描中。空粒度只算汇总。
type UsageSeries struct {
	Accounts                []AccountModelStat
	Channels                []ChannelModelStat
	APIKeys                 []APIKeyModelStat
	TaskCount, TaskFailures int64
	Points                  []TimelinePoint
	Percentiles             []LatencyPercentiles
	Latency                 LatencySummary
	Totals                  Aggregate
	ActiveDays              int64
	ZeroTokenModels         []string
	Models                  []ModelStat
}

type seriesModelKey struct{ model, billingModel, serviceTier string }
type seriesPointKey struct {
	bucketMS int64
	seriesModelKey
}

func (r *repository) scanSeries(ctx context.Context, filter AnalyticsFilter, opts SeriesOptions, part *seriesPart, startOlder func()) error {
	var timestampMS, inputTokens, outputTokens, reasoningTokens, cachedTokens, cacheReadTokens, cacheCreationTokens, totalTokens int64
	var model, billingModel, serviceTier string
	var failed int
	var latency, ttft sql.NullFloat64
	granularity, location, summary := opts.Granularity, opts.Location, opts.Summary
	dimensions := &part.dimensions
	dest := []any{
		&timestampMS,
		&model,
		&billingModel,
		&serviceTier,
		&failed,
		&inputTokens,
		&outputTokens,
		&reasoningTokens,
		&cachedTokens,
		&cacheReadTokens,
		&cacheCreationTokens,
		&totalTokens,
		&latency,
		&ttft,
	}
	columns := dimensions.columns(opts, &dest)
	where, args := analyticsWhere(filter)
	query := fmt.Sprintf(`select
	timestamp_ms,
	model,
	coalesce(resolved_model, ''),
	coalesce(service_tier, '') as service_tier,
	failed,
	input_tokens,
	output_tokens,
	reasoning_tokens,
	`+compatCachedExpr+`,
	cache_read_tokens,
	cache_creation_tokens,
	total_tokens,
	cast(latency_ms as real), cast(ttft_ms as real) %s
from usage_events %s
order by timestamp_ms`, columns, where)
	if opts.TaskCounts {
		query += " desc"
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()

	part.grouped = make(map[seriesPointKey]*TimelinePoint)
	part.zeroModels = make(map[string]bool)
	part.days = make(map[int64]bool)
	var latencies, ttfts []float64
	var bucketMS int64
	var bucketStarted bool

	flush := func() {
		if len(latencies) == 0 && len(ttfts) == 0 {
			return
		}
		part.Percentiles = append(part.Percentiles, LatencyPercentiles{
			BucketMS: bucketMS, P95LatencyMS: nearestP95(latencies), P95TTFTMS: nearestP95(ttfts),
		})
		latencies, ttfts = latencies[:0], ttfts[:0]
	}
	for rows.Next() {
		if err := rows.Scan(dest...); err != nil {
			return err
		}
		if billingModel == "" {
			billingModel = model
		}
		if granularity != "" {
			// 夏令时可能跳过当地午夜，桶标签不能作为判断同一天的时间下界。
			next := resolveBucketMS(timestampMS, granularity, location)
			if !bucketStarted || bucketMS != next {
				flush()
				bucketMS = next
				bucketStarted = true
			}
			if latency.Valid && latency.Float64 > 0 {
				latencies = append(latencies, latency.Float64)
			}
			if ttft.Valid && ttft.Float64 > 0 {
				ttfts = append(ttfts, ttft.Float64)
			}
		}
		if summary {
			// 与 cacheHitExpr、cacheInputExpr 对齐。先按单条归一化，避免混合模型与旧缓存字段重复计入。
			hit := max(int64(0), cacheReadTokens)
			if cacheReadTokens <= 0 && cacheCreationTokens <= 0 {
				hit = max(int64(0), cachedTokens)
			}
			input := max(int64(0), inputTokens)
			slug := strings.TrimSpace(model)
			slug = strings.ToLower(slug[strings.LastIndexByte(slug, '/')+1:])
			if strings.HasPrefix(slug, "claude") || strings.HasPrefix(slug, "anthropic") {
				input += hit
			} else {
				input = max(input, hit)
			}
			part.Totals.CacheHitTokens += hit
			part.Totals.CacheInputTokens += input + max(int64(0), cacheCreationTokens)
			part.latency.add(latency)
			part.ttft.add(ttft)
			day := bucketMS
			if granularity != "day" {
				day = resolveBucketMS(timestampMS, "day", location)
			}
			part.days[day] = true
			if totalTokens == 0 && failed == 0 {
				part.Totals.ZeroTokenCalls++
				if strings.TrimSpace(model) != "" {
					part.zeroModels[model] = true
				}
			}
			// 与原先 avg(nullif(latency_ms, 0)) 保持一致。
			if latency.Valid && latency.Float64 != 0 {
				part.Totals.AvgLatencyMS.Float64 += latency.Float64
				part.Totals.LatencySamples++
			}
		}
		mapKey := seriesPointKey{bucketMS, seriesModelKey{model, billingModel, serviceTier}}
		dimensions.add(mapKey.seriesModelKey, timestampMS, failed, inputTokens, outputTokens, cachedTokens, cacheReadTokens, cacheCreationTokens, totalTokens, latency)
		if startOlder != nil && len(dimensions.tasks) == taskBucketLimit {
			startOlder()
			startOlder = nil
		}
		point := part.grouped[mapKey]
		if point == nil {
			point = &TimelinePoint{
				BucketMS:     mapKey.bucketMS,
				Model:        model,
				BillingModel: billingModel,
				ServiceTier:  serviceTier,
			}
			part.grouped[mapKey] = point
			part.order = append(part.order, mapKey)
		}
		point.Calls += 1
		point.Tokens += totalTokens
		if failed != 0 {
			point.Failure += 1
		} else {
			point.Success += 1
		}
		point.InputTokens += inputTokens
		point.OutputTokens += outputTokens
		point.ReasoningTokens += reasoningTokens
		point.CachedTokens += cachedTokens
		point.CacheReadTokens += cacheReadTokens
		point.CacheCreationTokens += cacheCreationTokens
		point.AddIfLongContext(inputTokens, outputTokens, cachedTokens, cacheReadTokens, cacheCreationTokens)
		if latency.Valid && latency.Float64 > 0 {
			point.AvgLatencyMS.Float64 += latency.Float64
			point.LatencySamples += 1
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if granularity != "" {
		flush()
	}
	if startOlder != nil {
		startOlder()
	}
	return nil
}

func (r *repository) finishSeries(ctx context.Context, filter AnalyticsFilter, opts SeriesOptions, part *seriesPart) (UsageSeries, error) {
	series := part.UsageSeries
	var err error
	if opts.Summary {
		if part.latency.overflow() || part.ttft.overflow() {
			series.Latency, err = r.LatencySummaryWithFilter(ctx, filter)
			if err != nil {
				return UsageSeries{}, err
			}
		} else {
			series.Latency = LatencySummary{P95LatencyMS: part.latency.p95(), P95TTFTMS: part.ttft.p95()}
		}
		if series.Totals.LatencySamples > 0 {
			series.Totals.AvgLatencyMS.Float64 /= float64(series.Totals.LatencySamples)
			series.Totals.AvgLatencyMS.Valid = true
		}
		series.ActiveDays = int64(len(part.days))
		series.ZeroTokenModels = make([]string, 0, len(part.zeroModels))
		for name := range part.zeroModels {
			series.ZeroTokenModels = append(series.ZeroTokenModels, name)
		}
		sort.Strings(series.ZeroTokenModels)
	}
	if opts.TaskCounts {
		slices.Reverse(part.order)
		slices.Reverse(series.Percentiles)
	}
	if opts.AccountStats {
		series.Accounts = part.dimensions.accountStats()
	}
	part.dimensions.collect(&series)
	if part.dimensions.tied {
		series.TaskCount, series.TaskFailures, err = r.TaskCountsWithFilter(ctx, filter)
		if err != nil {
			return UsageSeries{}, err
		}
	}
	series.collectPoints(part.grouped, part.order, opts.Granularity != "", opts.Summary)
	return series, nil
}

func (series *UsageSeries) collectPoints(grouped map[seriesPointKey]*TimelinePoint, order []seriesPointKey, timeline, summary bool) {
	models := make(map[seriesModelKey]*ModelStat)
	for _, k := range order {
		point := grouped[k]
		if timeline {
			if point.LatencySamples > 0 {
				point.AvgLatencyMS.Float64 /= float64(point.LatencySamples)
				point.AvgLatencyMS.Valid = true
			}
			series.Points = append(series.Points, *point)
		}
		if !summary {
			continue
		}
		stat := models[k.seriesModelKey]
		if stat == nil {
			stat = &ModelStat{Model: k.model, BillingModel: k.billingModel, ServiceTier: k.serviceTier}
			models[k.seriesModelKey] = stat
		}
		stat.Calls += point.Calls
		stat.SuccessCalls += point.Success
		stat.InputTokens += point.InputTokens
		stat.OutputTokens += point.OutputTokens
		stat.ReasoningTokens += point.ReasoningTokens
		stat.CachedTokens += point.CachedTokens
		stat.CacheReadTokens += point.CacheReadTokens
		stat.CacheCreationTokens += point.CacheCreationTokens
		stat.TotalTokens += point.Tokens
		stat.LongInputTokens += point.LongInputTokens
		stat.LongOutputTokens += point.LongOutputTokens
		stat.LongCachedTokens += point.LongCachedTokens
		stat.LongCacheReadTokens += point.LongCacheReadTokens
		stat.LongCacheCreationTokens += point.LongCacheCreationTokens
	}
	for _, stat := range models {
		series.Models = append(series.Models, *stat)
		series.Totals.TotalCalls += stat.Calls
		series.Totals.SuccessCalls += stat.SuccessCalls
		series.Totals.FailureCalls += stat.Calls - stat.SuccessCalls
		series.Totals.InputTokens += stat.InputTokens
		series.Totals.OutputTokens += stat.OutputTokens
		series.Totals.ReasoningTokens += stat.ReasoningTokens
		series.Totals.CachedTokens += stat.CachedTokens
		series.Totals.CacheReadTokens += stat.CacheReadTokens
		series.Totals.CacheCreationTokens += stat.CacheCreationTokens
		series.Totals.TotalTokens += stat.TotalTokens
	}
	// 维持原 SQL 按调用量倒序、同量按分组键排列的顺序。
	sortSeriesModels(series.Models)
}

func sortSeriesModels(models []ModelStat) {
	sort.Slice(models, func(i, j int) bool {
		a, b := models[i], models[j]
		if a.Calls != b.Calls {
			return a.Calls > b.Calls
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

// 最近秩 P95 是从大到小第 floor(n/20)+1 个正样本。每批只保留最大的 K 个值，
// 无论毫秒值的重复率如何都能精确计算。每个指标最多暂存 2K 个 float64（4 MiB）。
// 如果目标秩超过 K（约 524 万个正样本），交给原有的 SQLite 窗口查询。
const p95TailSize = 1 << 18

type p95Tail struct {
	values []float64
	count  int
}

func (t *p95Tail) overflow() bool { return t.count/20 >= p95TailSize }

func (t *p95Tail) add(sample sql.NullFloat64) {
	if !sample.Valid || sample.Float64 <= 0 || t.overflow() {
		return
	}
	t.count++
	t.keep(sample.Float64)
}

func (t *p95Tail) keep(value float64) {
	if len(t.values) == 2*p95TailSize {
		selectRank(t.values, p95TailSize)
		copy(t.values, t.values[p95TailSize:])
		t.values = t.values[:p95TailSize]
	}
	t.values = append(t.values, value)
}

func (t *p95Tail) p95() sql.NullFloat64 {
	if t.count == 0 {
		return sql.NullFloat64{}
	}
	return sql.NullFloat64{Float64: selectRank(t.values, len(t.values)-1-t.count/20), Valid: true}
}

func nearestP95(samples []float64) sql.NullFloat64 {
	value, ok := percentile95(samples)
	return sql.NullFloat64{Float64: value, Valid: ok}
}

func (r *repository) LatencyPercentilesWithFilter(ctx context.Context, filter AnalyticsFilter, granularity string, location *time.Location) ([]LatencyPercentiles, error) {
	where, args := analyticsWhere(filter)
	query := fmt.Sprintf(`select
	timestamp_ms,
	latency_ms,
	ttft_ms
from usage_events %s
and (latency_ms > 0 or ttft_ms > 0)
order by timestamp_ms`, where)
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	result := make([]LatencyPercentiles, 0)
	var currentBucketMS int64
	hasCurrentBucket := false
	latencies := make([]float64, 0)
	ttfts := make([]float64, 0)
	flushBucket := func() {
		if !hasCurrentBucket {
			return
		}
		point := LatencyPercentiles{BucketMS: currentBucketMS}
		if value, ok := percentile95(latencies); ok {
			point.P95LatencyMS = sql.NullFloat64{Float64: value, Valid: true}
		}
		if value, ok := percentile95(ttfts); ok {
			point.P95TTFTMS = sql.NullFloat64{Float64: value, Valid: true}
		}
		result = append(result, point)
		latencies = latencies[:0]
		ttfts = ttfts[:0]
	}
	for rows.Next() {
		var timestampMS int64
		var latency sql.NullFloat64
		var ttft sql.NullFloat64
		if err := rows.Scan(&timestampMS, &latency, &ttft); err != nil {
			return nil, err
		}
		bucketMS := resolveBucketMS(timestampMS, granularity, location)
		if !hasCurrentBucket || bucketMS != currentBucketMS {
			flushBucket()
			currentBucketMS = bucketMS
			hasCurrentBucket = true
		}
		if latency.Valid && latency.Float64 > 0 {
			latencies = append(latencies, latency.Float64)
		}
		if ttft.Valid && ttft.Float64 > 0 {
			ttfts = append(ttfts, ttft.Float64)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	flushBucket()
	return result, nil
}

func (r *repository) LatencySummaryWithFilter(ctx context.Context, filter AnalyticsFilter) (LatencySummary, error) {
	where, args := analyticsWhere(filter)
	query := fmt.Sprintf(`with samples(kind, value) as (
	select 'latency', latency_ms from usage_events %s and latency_ms > 0
	union all
	select 'ttft', ttft_ms from usage_events %s and ttft_ms > 0
), ranked as (
	select
		kind,
		value,
		row_number() over (partition by kind order by value) as sample_number,
		count(*) over (partition by kind) as sample_count
	from samples
)
select kind, value
from ranked
where sample_number = ((sample_count * 95) + 99) / 100`, where, where)
	queryArgs := make([]any, 0, len(args)*2)
	queryArgs = append(queryArgs, args...)
	queryArgs = append(queryArgs, args...)
	rows, err := r.db.QueryContext(ctx, query, queryArgs...)
	if err != nil {
		return LatencySummary{}, err
	}
	defer rows.Close()

	var summary LatencySummary
	for rows.Next() {
		var kind string
		var value float64
		if err := rows.Scan(&kind, &value); err != nil {
			return LatencySummary{}, err
		}
		switch kind {
		case "latency":
			summary.P95LatencyMS = sql.NullFloat64{Float64: value, Valid: true}
		case "ttft":
			summary.P95TTFTMS = sql.NullFloat64{Float64: value, Valid: true}
		}
	}
	if err := rows.Err(); err != nil {
		return LatencySummary{}, err
	}
	return summary, nil
}

// 用三向分区查找第 k 个样本。重复延迟可整段跳过，极端分布退回标准排序。
func selectRank(a []float64, k int) float64 {
	for depth := 0; len(a) > 32 && depth < 32; depth++ {
		pivot := a[len(a)/2]
		lo, hi := 0, len(a)
		for i := 0; i < hi; {
			switch {
			case a[i] < pivot:
				a[lo], a[i] = a[i], a[lo]
				lo++
				i++
			case a[i] > pivot:
				hi--
				a[hi], a[i] = a[i], a[hi]
			default:
				i++
			}
		}
		if k < lo {
			a = a[:lo]
		} else if k >= hi {
			a = a[hi:]
			k -= hi
		} else {
			return pivot
		}
	}
	sort.Float64s(a)
	return a[k]
}

func percentile95(values []float64) (float64, bool) {
	if len(values) == 0 {
		return 0, false
	}
	return selectRank(values, len(values)-1-len(values)/20), true
}

func (r *repository) HourlyDistributionWithFilter(ctx context.Context, filter AnalyticsFilter, location *time.Location) ([]HourlyPoint, error) {
	if location == nil {
		location = time.UTC
	}
	where, args := analyticsWhere(filter)
	rows, err := r.db.QueryContext(ctx, `select timestamp_ms, total_tokens
from usage_events `+where+`
order by timestamp_ms`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	pointsByHour := map[int]*HourlyPoint{}
	for rows.Next() {
		var timestampMS int64
		var totalTokens int64
		if err := rows.Scan(&timestampMS, &totalTokens); err != nil {
			return nil, err
		}
		hour := time.UnixMilli(timestampMS).In(location).Hour()
		point := pointsByHour[hour]
		if point == nil {
			point = &HourlyPoint{Hour: hour}
			pointsByHour[hour] = point
		}
		point.Calls += 1
		point.Tokens += totalTokens
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	hours := make([]int, 0, len(pointsByHour))
	for hour := range pointsByHour {
		hours = append(hours, hour)
	}
	sort.Ints(hours)
	points := make([]HourlyPoint, 0, len(hours))
	for _, hour := range hours {
		point := pointsByHour[hour]
		points = append(points, *point)
	}
	return points, nil
}

func (r *repository) FilterOptionValuesWithFilter(ctx context.Context, filter AnalyticsFilter) (FilterOptionValues, error) {
	providers, err := r.distinctFilterValues(ctx, filter, "coalesce(nullif(auth_provider_snapshot, ''), nullif(provider, ''), '')")
	if err != nil {
		return FilterOptionValues{}, err
	}
	authFiles, err := r.distinctFilterValues(ctx, filter, "coalesce(auth_file_snapshot, '')")
	if err != nil {
		return FilterOptionValues{}, err
	}
	projectIDs, err := r.distinctFilterValues(ctx, filter, "coalesce(auth_project_id_snapshot, '')")
	if err != nil {
		return FilterOptionValues{}, err
	}
	requestTypes, err := r.distinctFilterValues(ctx, filter, "coalesce(executor_type, '')")
	if err != nil {
		return FilterOptionValues{}, err
	}
	headerErrorKinds, err := r.distinctFilterValues(ctx, filter, "coalesce(header_error_kind, '')")
	if err != nil {
		return FilterOptionValues{}, err
	}
	headerErrorCodes, err := r.distinctFilterValues(ctx, filter, "coalesce(header_error_code, '')")
	if err != nil {
		return FilterOptionValues{}, err
	}
	headerQuotaPlans, err := r.distinctFilterValues(ctx, filter, "coalesce(header_quota_plan_type, '')")
	if err != nil {
		return FilterOptionValues{}, err
	}
	headerTraceIDs, err := r.distinctFilterValues(ctx, filter, "coalesce(header_trace_id, '')")
	if err != nil {
		return FilterOptionValues{}, err
	}
	return FilterOptionValues{
		Providers:        providers,
		AuthFiles:        authFiles,
		ProjectIDs:       projectIDs,
		RequestTypes:     requestTypes,
		HeaderErrorKinds: headerErrorKinds,
		HeaderErrorCodes: headerErrorCodes,
		HeaderQuotaPlans: headerQuotaPlans,
		HeaderTraceIDs:   headerTraceIDs,
	}, nil
}

func (r *repository) querySelectors(ctx context.Context, filter AnalyticsFilter) (FilterSelectorValues, error) {
	// 共用过滤扫描，各列独立去重，临时集合的大小只取决于各选项数而非组合数。
	where, args := analyticsWhere(filter)
	row := r.db.QueryRowContext(ctx, `select
	json_group_array(distinct model) filter (where model <> ''),
	json_group_array(distinct api_key_hash) filter (where api_key_hash <> ''),
	json_group_array(distinct provider_name) filter (where provider_name <> ''),
	json_group_array(distinct auth_file_snapshot) filter (where auth_file_snapshot <> '')
from (
	select model, api_key_hash, coalesce(nullif(auth_provider_snapshot, ''), provider) as provider_name, auth_file_snapshot
	from usage_events `+where+`
)`, args...)
	var models, keys, providers, files []byte
	if err := row.Scan(&models, &keys, &providers, &files); err != nil {
		return FilterSelectorValues{}, err
	}
	var options FilterSelectorValues
	for _, field := range []struct {
		data   []byte
		values *[]string
	}{
		{models, &options.Models},
		{keys, &options.APIKeyHashes},
		{providers, &options.Providers},
		{files, &options.AuthFiles},
	} {
		if err := json.Unmarshal(field.data, field.values); err != nil {
			return FilterSelectorValues{}, err
		}
		sort.Strings(*field.values)
	}
	return options, nil
}

func (r *repository) distinctFilterValues(ctx context.Context, filter AnalyticsFilter, expression string) ([]string, error) {
	where, args := analyticsWhere(filter)
	rows, err := r.db.QueryContext(ctx, `select distinct `+expression+` as value
from usage_events `+where+`
and `+expression+` <> ''
order by value`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	values := make([]string, 0)
	for rows.Next() {
		var value string
		if err := rows.Scan(&value); err != nil {
			return nil, err
		}
		values = append(values, value)
	}
	return values, rows.Err()
}

func (r *repository) HeatmapWithFilter(ctx context.Context, filter AnalyticsFilter, location *time.Location) ([]HeatmapPoint, error) {
	where, args := analyticsWhere(filter)
	rows, err := r.db.QueryContext(ctx, `select
	timestamp_ms,
	model,
	coalesce(nullif(resolved_model, ''), model) as billing_model,
	coalesce(service_tier, '') as service_tier,
	coalesce(api_key_hash, ''),
	coalesce(nullif(auth_provider_snapshot, ''), provider, ''),
	failed,
	input_tokens,
	output_tokens,
	`+compatCachedExpr+`,
	cache_read_tokens,
	cache_creation_tokens,
	total_tokens
from usage_events `+where+`
order by timestamp_ms, model`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	if location == nil {
		location = time.UTC
	}
	type key struct {
		weekday      int
		hour         int
		model        string
		billingModel string
		serviceTier  string
		apiKeyHash   string
		provider     string
	}
	grouped := map[key]*HeatmapPoint{}
	order := make([]key, 0)
	for rows.Next() {
		var timestampMS int64
		var model string
		var billingModel string
		var serviceTier string
		var apiKeyHash string
		var provider string
		var failed int
		var inputTokens int64
		var outputTokens int64
		var cachedTokens int64
		var cacheReadTokens int64
		var cacheCreationTokens int64
		var totalTokens int64
		if err := rows.Scan(
			&timestampMS,
			&model,
			&billingModel,
			&serviceTier,
			&apiKeyHash,
			&provider,
			&failed,
			&inputTokens,
			&outputTokens,
			&cachedTokens,
			&cacheReadTokens,
			&cacheCreationTokens,
			&totalTokens,
		); err != nil {
			return nil, err
		}
		tm := time.UnixMilli(timestampMS).In(location)
		mapKey := key{
			weekday:      int(tm.Weekday()),
			hour:         tm.Hour(),
			model:        model,
			billingModel: billingModel,
			serviceTier:  serviceTier,
			apiKeyHash:   apiKeyHash,
			provider:     provider,
		}
		point := grouped[mapKey]
		if point == nil {
			point = &HeatmapPoint{
				Weekday:      mapKey.weekday,
				Hour:         mapKey.hour,
				Model:        model,
				BillingModel: billingModel,
				ServiceTier:  serviceTier,
				APIKeyHash:   apiKeyHash,
				Provider:     provider,
			}
			grouped[mapKey] = point
			order = append(order, mapKey)
		}
		point.Calls += 1
		if failed != 0 {
			point.FailureCalls += 1
		} else {
			point.SuccessCalls += 1
		}
		point.InputTokens += inputTokens
		point.OutputTokens += outputTokens
		point.CachedTokens += cachedTokens
		point.CacheReadTokens += cacheReadTokens
		point.CacheCreationTokens += cacheCreationTokens
		point.AddIfLongContext(inputTokens, outputTokens, cachedTokens, cacheReadTokens, cacheCreationTokens)
		point.TotalTokens += totalTokens
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	points := make([]HeatmapPoint, 0, len(order))
	for _, mapKey := range order {
		points = append(points, *grouped[mapKey])
	}
	return points, nil
}

func (r *repository) ChannelModelStatsWithFilter(ctx context.Context, filter AnalyticsFilter) ([]ChannelModelStat, error) {
	where, args := analyticsWhere(filter)
	rows, err := r.db.QueryContext(ctx, `select
	coalesce(auth_index, ''),
	coalesce(max(source), ''),
	coalesce(max(account_snapshot), ''),
	coalesce(max(auth_label_snapshot), ''),
	coalesce(nullif(max(auth_provider_snapshot), ''), max(provider), ''),
	model,
	coalesce(nullif(resolved_model, ''), model) as billing_model,
	coalesce(service_tier, '') as service_tier,
	count(*),
	sum(case when failed = 0 then 1 else 0 end),
	sum(case when failed = 1 then 1 else 0 end),
	coalesce(sum(input_tokens), 0),
	coalesce(sum(output_tokens), 0),
	coalesce(sum(`+compatCachedExpr+`), 0),
	coalesce(sum(cache_read_tokens), 0),
	coalesce(sum(cache_creation_tokens), 0),
	coalesce(sum(`+longInputExpr+`), 0),
	coalesce(sum(`+longOutputExpr+`), 0),
	coalesce(sum(`+longCachedExpr+`), 0),
	coalesce(sum(`+longCacheReadExpr+`), 0),
	coalesce(sum(`+longCacheCreationExpr+`), 0),
	coalesce(sum(total_tokens), 0),
	avg(nullif(latency_ms, 0)),
	count(nullif(latency_ms, 0))
from usage_events `+where+`
group by auth_index, model, billing_model, coalesce(service_tier, '')
order by count(*) desc`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	stats := make([]ChannelModelStat, 0)
	for rows.Next() {
		var stat ChannelModelStat
		if err := rows.Scan(
			&stat.AuthIndex,
			&stat.Source,
			&stat.AccountSnapshot,
			&stat.AuthLabelSnapshot,
			&stat.AuthProviderSnapshot,
			&stat.Model,
			&stat.BillingModel,
			&stat.ServiceTier,
			&stat.Calls,
			&stat.SuccessCalls,
			&stat.FailureCalls,
			&stat.InputTokens,
			&stat.OutputTokens,
			&stat.CachedTokens,
			&stat.CacheReadTokens,
			&stat.CacheCreationTokens,
			&stat.LongInputTokens,
			&stat.LongOutputTokens,
			&stat.LongCachedTokens,
			&stat.LongCacheReadTokens,
			&stat.LongCacheCreationTokens,
			&stat.TotalTokens,
			&stat.AvgLatencyMS,
			&stat.LatencySamples,
		); err != nil {
			return nil, err
		}
		stats = append(stats, stat)
	}
	return stats, rows.Err()
}

func (r *repository) FailureSourcesWithFilter(ctx context.Context, filter AnalyticsFilter) ([]FailureSourceStat, error) {
	where, args := analyticsWhere(filter)
	rows, err := r.db.QueryContext(ctx, `select
	coalesce(max(source), ''),
	coalesce(source_hash, ''),
	coalesce(auth_index, ''),
	coalesce(max(account_snapshot), ''),
	coalesce(max(auth_label_snapshot), ''),
	coalesce(nullif(max(auth_provider_snapshot), ''), max(provider), ''),
	count(*),
	sum(case when failed = 1 then 1 else 0 end),
	max(timestamp_ms),
	avg(nullif(latency_ms, 0))
from usage_events `+where+`
group by source_hash, auth_index
having sum(case when failed = 1 then 1 else 0 end) > 0
order by sum(case when failed = 1 then 1 else 0 end) desc, max(timestamp_ms) desc`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	stats := make([]FailureSourceStat, 0)
	for rows.Next() {
		var stat FailureSourceStat
		if err := rows.Scan(
			&stat.Source,
			&stat.SourceHash,
			&stat.AuthIndex,
			&stat.AccountSnapshot,
			&stat.AuthLabelSnapshot,
			&stat.AuthProviderSnapshot,
			&stat.Calls,
			&stat.FailureCalls,
			&stat.LastSeenMS,
			&stat.AvgLatencyMS,
		); err != nil {
			return nil, err
		}
		stats = append(stats, stat)
	}
	return stats, rows.Err()
}

func (r *repository) AccountModelStatsWithFilter(ctx context.Context, filter AnalyticsFilter) ([]AccountModelStat, error) {
	where, args := analyticsWhere(filter)
	rows, err := r.db.QueryContext(ctx, `select
	coalesce(account_snapshot, ''),
	coalesce(auth_label_snapshot, ''),
	coalesce(nullif(auth_provider_snapshot, ''), provider, ''),
	coalesce(auth_index, ''),
	coalesce(max(source), ''),
	coalesce(source_hash, ''),
	model,
	coalesce(nullif(resolved_model, ''), model) as billing_model,
	coalesce(service_tier, '') as service_tier,
	count(*),
	sum(case when failed = 0 then 1 else 0 end),
	sum(case when failed = 1 then 1 else 0 end),
	coalesce(sum(input_tokens), 0),
	coalesce(sum(output_tokens), 0),
	coalesce(sum(`+compatCachedExpr+`), 0),
	coalesce(sum(cache_read_tokens), 0),
	coalesce(sum(cache_creation_tokens), 0),
	coalesce(sum(`+longInputExpr+`), 0),
	coalesce(sum(`+longOutputExpr+`), 0),
	coalesce(sum(`+longCachedExpr+`), 0),
	coalesce(sum(`+longCacheReadExpr+`), 0),
	coalesce(sum(`+longCacheCreationExpr+`), 0),
	coalesce(sum(total_tokens), 0),
	max(timestamp_ms),
	avg(nullif(latency_ms, 0)),
	count(nullif(latency_ms, 0))
from usage_events `+where+`
group by account_snapshot, auth_label_snapshot, coalesce(nullif(auth_provider_snapshot, ''), provider, ''), auth_index, source_hash, model, billing_model, coalesce(service_tier, '')
order by max(timestamp_ms) desc, count(*) desc`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	stats := make([]AccountModelStat, 0)
	for rows.Next() {
		var stat AccountModelStat
		if err := rows.Scan(
			&stat.AccountSnapshot,
			&stat.AuthLabelSnapshot,
			&stat.AuthProviderSnapshot,
			&stat.AuthIndex,
			&stat.Source,
			&stat.SourceHash,
			&stat.Model,
			&stat.BillingModel,
			&stat.ServiceTier,
			&stat.Calls,
			&stat.SuccessCalls,
			&stat.FailureCalls,
			&stat.InputTokens,
			&stat.OutputTokens,
			&stat.CachedTokens,
			&stat.CacheReadTokens,
			&stat.CacheCreationTokens,
			&stat.LongInputTokens,
			&stat.LongOutputTokens,
			&stat.LongCachedTokens,
			&stat.LongCacheReadTokens,
			&stat.LongCacheCreationTokens,
			&stat.TotalTokens,
			&stat.LastSeenMS,
			&stat.AvgLatencyMS,
			&stat.LatencySamples,
		); err != nil {
			return nil, err
		}
		stats = append(stats, stat)
	}
	return stats, rows.Err()
}

func (r *repository) CredentialModelStatsWithFilter(ctx context.Context, filter AnalyticsFilter) ([]CredentialModelStat, error) {
	where, args := analyticsWhere(filter)
	rows, err := r.db.QueryContext(ctx, `select
	coalesce(nullif(auth_file_snapshot, ''), nullif(auth_index, ''), nullif(source_hash, ''), nullif(source, ''), '-') as credential_id,
	coalesce(auth_file_snapshot, ''),
	coalesce(auth_index, ''),
	coalesce(max(source), ''),
	coalesce(source_hash, ''),
	coalesce(max(account_snapshot), ''),
	coalesce(max(auth_label_snapshot), ''),
	coalesce(nullif(max(auth_provider_snapshot), ''), max(provider), ''),
	coalesce(max(auth_project_id_snapshot), ''),
	model,
	coalesce(nullif(resolved_model, ''), model) as billing_model,
	coalesce(service_tier, '') as service_tier,
	count(*),
	sum(case when failed = 0 then 1 else 0 end),
	sum(case when failed = 1 then 1 else 0 end),
	coalesce(sum(input_tokens), 0),
	coalesce(sum(output_tokens), 0),
	coalesce(sum(`+compatCachedExpr+`), 0),
	coalesce(sum(cache_read_tokens), 0),
	coalesce(sum(cache_creation_tokens), 0),
	coalesce(sum(`+longInputExpr+`), 0),
	coalesce(sum(`+longOutputExpr+`), 0),
	coalesce(sum(`+longCachedExpr+`), 0),
	coalesce(sum(`+longCacheReadExpr+`), 0),
	coalesce(sum(`+longCacheCreationExpr+`), 0),
	coalesce(sum(total_tokens), 0),
	max(timestamp_ms),
	avg(nullif(latency_ms, 0)),
	count(nullif(latency_ms, 0))
from usage_events `+where+`
group by credential_id, auth_file_snapshot, auth_index, source_hash, model, billing_model, coalesce(service_tier, '')
order by max(timestamp_ms) desc, count(*) desc`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	stats := make([]CredentialModelStat, 0)
	for rows.Next() {
		var stat CredentialModelStat
		if err := rows.Scan(
			&stat.ID,
			&stat.AuthFileSnapshot,
			&stat.AuthIndex,
			&stat.Source,
			&stat.SourceHash,
			&stat.AccountSnapshot,
			&stat.AuthLabelSnapshot,
			&stat.AuthProviderSnapshot,
			&stat.AuthProjectIDSnapshot,
			&stat.Model,
			&stat.BillingModel,
			&stat.ServiceTier,
			&stat.Calls,
			&stat.SuccessCalls,
			&stat.FailureCalls,
			&stat.InputTokens,
			&stat.OutputTokens,
			&stat.CachedTokens,
			&stat.CacheReadTokens,
			&stat.CacheCreationTokens,
			&stat.LongInputTokens,
			&stat.LongOutputTokens,
			&stat.LongCachedTokens,
			&stat.LongCacheReadTokens,
			&stat.LongCacheCreationTokens,
			&stat.TotalTokens,
			&stat.LastSeenMS,
			&stat.AvgLatencyMS,
			&stat.LatencySamples,
		); err != nil {
			return nil, err
		}
		stats = append(stats, stat)
	}
	return stats, rows.Err()
}

func (r *repository) CredentialTimelineWithFilter(ctx context.Context, filter AnalyticsFilter, granularity string, location *time.Location) ([]CredentialTimelinePoint, error) {
	where, args := analyticsWhere(filter)
	query := fmt.Sprintf(`select
	timestamp_ms,
	coalesce(nullif(auth_file_snapshot, ''), nullif(auth_index, ''), nullif(source_hash, ''), nullif(source, ''), '-') as credential_id,
	coalesce(auth_file_snapshot, ''),
	coalesce(auth_index, ''),
	coalesce(source, ''),
	coalesce(source_hash, ''),
	coalesce(account_snapshot, ''),
	coalesce(auth_label_snapshot, ''),
	coalesce(nullif(auth_provider_snapshot, ''), provider, ''),
	coalesce(auth_project_id_snapshot, ''),
	model,
	coalesce(nullif(resolved_model, ''), model) as billing_model,
	coalesce(service_tier, '') as service_tier,
	failed,
	input_tokens,
	output_tokens,
	reasoning_tokens,
	`+compatCachedExpr+`,
	cache_read_tokens,
	cache_creation_tokens,
	total_tokens,
	latency_ms
from usage_events %s
order by timestamp_ms, credential_id, model`, where)
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	type key struct {
		id               string
		authFileSnapshot string
		authIndex        string
		sourceHash       string
		bucketMS         int64
		model            string
		billingModel     string
		serviceTier      string
	}
	grouped := map[key]*CredentialTimelinePoint{}
	order := make([]key, 0)
	for rows.Next() {
		var timestampMS int64
		var point CredentialTimelinePoint
		var failed int
		var latency sql.NullFloat64
		var totalTokens int64
		if err := rows.Scan(
			&timestampMS,
			&point.ID,
			&point.AuthFileSnapshot,
			&point.AuthIndex,
			&point.Source,
			&point.SourceHash,
			&point.AccountSnapshot,
			&point.AuthLabelSnapshot,
			&point.AuthProviderSnapshot,
			&point.AuthProjectIDSnapshot,
			&point.Model,
			&point.BillingModel,
			&point.ServiceTier,
			&failed,
			&point.InputTokens,
			&point.OutputTokens,
			&point.ReasoningTokens,
			&point.CachedTokens,
			&point.CacheReadTokens,
			&point.CacheCreationTokens,
			&totalTokens,
			&latency,
		); err != nil {
			return nil, err
		}
		bucketMS := resolveBucketMS(timestampMS, granularity, location)
		mapKey := key{
			id:               point.ID,
			authFileSnapshot: point.AuthFileSnapshot,
			authIndex:        point.AuthIndex,
			sourceHash:       point.SourceHash,
			bucketMS:         bucketMS,
			model:            point.Model,
			billingModel:     point.BillingModel,
			serviceTier:      point.ServiceTier,
		}
		entry := grouped[mapKey]
		if entry == nil {
			entry = &CredentialTimelinePoint{
				ID:                    point.ID,
				AuthFileSnapshot:      point.AuthFileSnapshot,
				AuthIndex:             point.AuthIndex,
				Source:                point.Source,
				SourceHash:            point.SourceHash,
				AccountSnapshot:       point.AccountSnapshot,
				AuthLabelSnapshot:     point.AuthLabelSnapshot,
				AuthProviderSnapshot:  point.AuthProviderSnapshot,
				AuthProjectIDSnapshot: point.AuthProjectIDSnapshot,
				BucketMS:              bucketMS,
				Model:                 point.Model,
				BillingModel:          point.BillingModel,
				ServiceTier:           point.ServiceTier,
			}
			grouped[mapKey] = entry
			order = append(order, mapKey)
		}
		entry.Calls += 1
		entry.Tokens += totalTokens
		if failed != 0 {
			entry.Failure += 1
		} else {
			entry.Success += 1
		}
		entry.InputTokens += point.InputTokens
		entry.OutputTokens += point.OutputTokens
		entry.ReasoningTokens += point.ReasoningTokens
		entry.CachedTokens += point.CachedTokens
		entry.CacheReadTokens += point.CacheReadTokens
		entry.CacheCreationTokens += point.CacheCreationTokens
		entry.AddIfLongContext(point.InputTokens, point.OutputTokens, point.CachedTokens, point.CacheReadTokens, point.CacheCreationTokens)
		if latency.Valid && latency.Float64 > 0 {
			entry.AvgLatencyMS.Float64 += latency.Float64
			entry.LatencySamples += 1
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	points := make([]CredentialTimelinePoint, 0, len(order))
	for _, mapKey := range order {
		point := grouped[mapKey]
		if point.LatencySamples > 0 {
			point.AvgLatencyMS.Float64 = point.AvgLatencyMS.Float64 / float64(point.LatencySamples)
			point.AvgLatencyMS.Valid = true
		}
		points = append(points, *point)
	}
	return points, nil
}

func (r *repository) APIKeyModelStatsWithFilter(ctx context.Context, filter AnalyticsFilter) ([]APIKeyModelStat, error) {
	where, args := analyticsWhere(filter)
	rows, err := r.db.QueryContext(ctx, `select
	coalesce(api_key_hash, ''),
	coalesce(account_snapshot, ''),
	coalesce(auth_label_snapshot, ''),
	coalesce(nullif(auth_provider_snapshot, ''), provider, ''),
	coalesce(auth_index, ''),
	coalesce(max(source), ''),
	coalesce(source_hash, ''),
	model,
	coalesce(nullif(resolved_model, ''), model) as billing_model,
	coalesce(service_tier, '') as service_tier,
	count(*),
	sum(case when failed = 0 then 1 else 0 end),
	sum(case when failed = 1 then 1 else 0 end),
	coalesce(sum(input_tokens), 0),
	coalesce(sum(output_tokens), 0),
	coalesce(sum(`+compatCachedExpr+`), 0),
	coalesce(sum(cache_read_tokens), 0),
	coalesce(sum(cache_creation_tokens), 0),
	coalesce(sum(`+longInputExpr+`), 0),
	coalesce(sum(`+longOutputExpr+`), 0),
	coalesce(sum(`+longCachedExpr+`), 0),
	coalesce(sum(`+longCacheReadExpr+`), 0),
	coalesce(sum(`+longCacheCreationExpr+`), 0),
	coalesce(sum(total_tokens), 0),
	max(timestamp_ms),
	avg(nullif(latency_ms, 0)),
	count(nullif(latency_ms, 0))
from usage_events `+where+`
group by api_key_hash, account_snapshot, auth_label_snapshot, coalesce(nullif(auth_provider_snapshot, ''), provider, ''), auth_index, source_hash, model, billing_model, coalesce(service_tier, '')
order by max(timestamp_ms) desc, count(*) desc`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	stats := make([]APIKeyModelStat, 0)
	for rows.Next() {
		var stat APIKeyModelStat
		if err := rows.Scan(
			&stat.APIKeyHash,
			&stat.AccountSnapshot,
			&stat.AuthLabelSnapshot,
			&stat.AuthProviderSnapshot,
			&stat.AuthIndex,
			&stat.Source,
			&stat.SourceHash,
			&stat.Model,
			&stat.BillingModel,
			&stat.ServiceTier,
			&stat.Calls,
			&stat.SuccessCalls,
			&stat.FailureCalls,
			&stat.InputTokens,
			&stat.OutputTokens,
			&stat.CachedTokens,
			&stat.CacheReadTokens,
			&stat.CacheCreationTokens,
			&stat.LongInputTokens,
			&stat.LongOutputTokens,
			&stat.LongCachedTokens,
			&stat.LongCacheReadTokens,
			&stat.LongCacheCreationTokens,
			&stat.TotalTokens,
			&stat.LastSeenMS,
			&stat.AvgLatencyMS,
			&stat.LatencySamples,
		); err != nil {
			return nil, err
		}
		stats = append(stats, stat)
	}
	return stats, rows.Err()
}

const taskBucketLimit = 500
const taskBucketKey = "coalesce(timestamp, '') || '|' || coalesce(source_hash, '') || '|' || coalesce(auth_index, '')"

var taskBucketGrouping = `
group by bucket_key, source_hash, auth_index
order by max(timestamp_ms) desc
limit ` + strconv.Itoa(taskBucketLimit)

// 仅请求汇总时不构造每个任务的模型、端点列表和令牌明细。保留完整分组后再截取，
// 因为同一任务可能有多条记录，最近 500 条事件并不等于最近 500 个任务。
func (r *repository) TaskCountsWithFilter(ctx context.Context, filter AnalyticsFilter) (int64, int64, error) {
	where, args := analyticsWhere(filter)
	var tasks, failures int64
	err := r.db.QueryRowContext(ctx, `select count(*), coalesce(sum(has_failure), 0) from (
	select `+taskBucketKey+` as bucket_key, max(failed = 1) as has_failure
	from usage_events `+where+taskBucketGrouping+`)`, args...).Scan(&tasks, &failures)
	return tasks, failures, err
}

func (r *repository) TaskBucketsWithFilter(ctx context.Context, filter AnalyticsFilter) ([]TaskBucket, error) {
	where, args := analyticsWhere(filter)
	rows, err := r.db.QueryContext(ctx, `select
	`+taskBucketKey+` as bucket_key,
	count(*),
	sum(case when failed = 0 then 1 else 0 end),
	sum(case when failed = 1 then 1 else 0 end),
	min(timestamp_ms),
	max(timestamp_ms),
	coalesce(max(source), ''),
	coalesce(source_hash, ''),
	coalesce(auth_index, ''),
	coalesce(group_concat(distinct model), ''),
	coalesce(group_concat(distinct endpoint), ''),
	coalesce(sum(input_tokens), 0),
	coalesce(sum(output_tokens), 0),
	coalesce(sum(`+compatCachedExpr+`), 0),
	coalesce(sum(cache_read_tokens), 0),
	coalesce(sum(cache_creation_tokens), 0),
	coalesce(sum(total_tokens), 0),
	avg(nullif(latency_ms, 0)),
	max(latency_ms)
from usage_events `+where+taskBucketGrouping, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	buckets := make([]TaskBucket, 0)
	for rows.Next() {
		var bucket TaskBucket
		if err := rows.Scan(
			&bucket.BucketKey,
			&bucket.Total,
			&bucket.Success,
			&bucket.Failure,
			&bucket.FirstMS,
			&bucket.LastMS,
			&bucket.Source,
			&bucket.SourceHash,
			&bucket.AuthIndex,
			&bucket.Models,
			&bucket.Endpoints,
			&bucket.InputTokens,
			&bucket.OutputTokens,
			&bucket.CachedTokens,
			&bucket.CacheReadTokens,
			&bucket.CacheCreationTokens,
			&bucket.TotalTokens,
			&bucket.AvgLatencyMS,
			&bucket.MaxLatencyMS,
		); err != nil {
			return nil, err
		}
		buckets = append(buckets, bucket)
	}
	return buckets, rows.Err()
}

func (r *repository) RecentFailuresWithFilter(ctx context.Context, filter AnalyticsFilter, limit int) ([]RecentFailure, error) {
	if limit <= 0 {
		return nil, nil
	}
	filter.IncludeFailed = true
	where, args := analyticsWhere(filter)
	args = append(args, limit)
	rows, err := r.db.QueryContext(ctx, `select
	timestamp_ms,
	model,
	coalesce(api_key_hash, ''),
	coalesce(source, ''),
	coalesce(source_hash, ''),
	coalesce(auth_index, ''),
	coalesce(endpoint, ''),
	latency_ms,
	coalesce(account_snapshot, ''),
	coalesce(auth_label_snapshot, ''),
	coalesce(nullif(auth_provider_snapshot, ''), provider, ''),
	coalesce(auth_project_id_snapshot, ''),
	fail_status_code,
	coalesce(fail_summary, ''),
	coalesce(response_metadata_json, ''),
	header_quota_recover_at_ms,
	header_quota_used_percent,
	coalesce(header_quota_plan_type, ''),
	coalesce(header_error_kind, ''),
	coalesce(header_error_code, ''),
	coalesce(header_trace_id, '')
from usage_events `+where+`
and failed = 1
order by timestamp_ms desc, id desc
limit ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	failures := make([]RecentFailure, 0, limit)
	for rows.Next() {
		var failure RecentFailure
		var responseMetadataJSON string
		if err := rows.Scan(
			&failure.TimestampMS,
			&failure.Model,
			&failure.APIKeyHash,
			&failure.Source,
			&failure.SourceHash,
			&failure.AuthIndex,
			&failure.Endpoint,
			&failure.LatencyMS,
			&failure.AccountSnapshot,
			&failure.AuthLabelSnapshot,
			&failure.AuthProviderSnapshot,
			&failure.AuthProjectIDSnapshot,
			&failure.FailStatusCode,
			&failure.FailSummary,
			&responseMetadataJSON,
			&failure.HeaderQuotaRecoverAtMS,
			&failure.HeaderQuotaUsedPercent,
			&failure.HeaderQuotaPlanType,
			&failure.HeaderErrorKind,
			&failure.HeaderErrorCode,
			&failure.HeaderTraceID,
		); err != nil {
			return nil, err
		}
		failure.ResponseMetadata = usage.ResponseHeaderMetadataFromJSON(responseMetadataJSON)
		failures = append(failures, failure)
	}
	return failures, rows.Err()
}

func (r *repository) EventsCountWithFilter(ctx context.Context, filter AnalyticsFilter) (int64, error) {
	where, args := analyticsWhere(filter)
	var total int64
	if err := r.db.QueryRowContext(ctx, `select count(*) from usage_events `+where, args...).Scan(&total); err != nil {
		return 0, err
	}
	return total, nil
}

func (r *repository) EventsPageWithFilter(ctx context.Context, filter AnalyticsFilter, beforeMS int64, beforeID int64, limit int) (EventsPage, error) {
	if limit <= 0 {
		return EventsPage{}, nil
	}
	queryLimit := limit + 1
	where, args := analyticsWhere(filter)
	// Keyset pagination cursor. The non-unique timestamp index implicitly
	// carries the rowid (id is "integer primary key"), so ordering by
	// (timestamp_ms desc, id desc) stays index-backed. Using the compound
	// (timestamp_ms, id) cursor instead of only timestamp_ms guarantees that
	// many rows sharing one timestamp_ms are never skipped across pages.
	// beforeID <= 0 falls back to the legacy timestamp-only cursor for old
	// clients that do not send before_id yet.
	if beforeMS > 0 {
		if beforeID > 0 {
			where += " and (timestamp_ms < ? or (timestamp_ms = ? and id < ?))"
			args = append(args, beforeMS, beforeMS, beforeID)
		} else {
			where += " and timestamp_ms < ?"
			args = append(args, beforeMS)
		}
	}
	args = append(args, queryLimit)
	rows, err := r.db.QueryContext(ctx, `select
	id,
	coalesce(request_id, ''),
	event_hash,
	timestamp_ms,
	timestamp,
	model,
	coalesce(resolved_model, ''),
	coalesce(endpoint, ''),
	coalesce(method, ''),
	coalesce(path, ''),
	coalesce(auth_index, ''),
	coalesce(source, ''),
	coalesce(source_hash, ''),
	coalesce(api_key_hash, ''),
	coalesce(account_snapshot, ''),
	coalesce(auth_label_snapshot, ''),
	coalesce(auth_file_snapshot, ''),
	coalesce(nullif(auth_provider_snapshot, ''), provider, ''),
	coalesce(auth_project_id_snapshot, ''),
	coalesce(reasoning_effort, ''),
	coalesce(service_tier, ''),
	coalesce(executor_type, ''),
	input_tokens,
	output_tokens,
	`+compatCachedExpr+`,
	cache_read_tokens,
	cache_creation_tokens,
	reasoning_tokens,
	total_tokens,
	latency_ms,
	ttft_ms,
	failed,
	fail_status_code,
	coalesce(fail_summary, ''),
	coalesce(response_metadata_json, ''),
	header_quota_recover_at_ms,
	header_quota_used_percent,
	coalesce(header_quota_plan_type, ''),
	coalesce(header_error_kind, ''),
	coalesce(header_error_code, ''),
	coalesce(header_trace_id, ''), coalesce(telemetry_json, ''), coalesce(raw_json, '')
from usage_events `+where+`
order by timestamp_ms desc, id desc
limit ?`, args...)
	if err != nil {
		return EventsPage{}, err
	}
	defer rows.Close()

	items := make([]EventPageItem, 0, limit)
	for rows.Next() {
		var item EventPageItem
		var failed int
		var responseMetadataJSON, telemetryJSON, rawJSON string
		if err := rows.Scan(
			&item.ID,
			&item.RequestID,
			&item.EventHash,
			&item.TimestampMS,
			&item.Timestamp,
			&item.Model,
			&item.ResolvedModel,
			&item.Endpoint,
			&item.Method,
			&item.Path,
			&item.AuthIndex,
			&item.Source,
			&item.SourceHash,
			&item.APIKeyHash,
			&item.AccountSnapshot,
			&item.AuthLabelSnapshot,
			&item.AuthFileSnapshot,
			&item.AuthProviderSnapshot,
			&item.AuthProjectIDSnapshot,
			&item.ReasoningEffort,
			&item.ServiceTier,
			&item.ExecutorType,
			&item.InputTokens,
			&item.OutputTokens,
			&item.CachedTokens,
			&item.CacheReadTokens,
			&item.CacheCreationTokens,
			&item.ReasoningTokens,
			&item.TotalTokens,
			&item.LatencyMS,
			&item.TTFTMS,
			&failed,
			&item.FailStatusCode,
			&item.FailSummary,
			&responseMetadataJSON,
			&item.HeaderQuotaRecoverAtMS,
			&item.HeaderQuotaUsedPercent,
			&item.HeaderQuotaPlanType,
			&item.HeaderErrorKind,
			&item.HeaderErrorCode,
			&item.HeaderTraceID,
			&telemetryJSON,
			&rawJSON,
		); err != nil {
			return EventsPage{}, err
		}
		item.SessionID = usage.SessionIDFromRawJSON(rawJSON)
		item.Telemetry = usage.TelemetryFromJSON(telemetryJSON)
		item.Failed = failed != 0
		item.ResponseMetadata = usage.ResponseHeaderMetadataFromJSON(responseMetadataJSON)
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return EventsPage{}, err
	}

	// Release the result set before looking up titles (also works with one DB connection).
	if err := rows.Close(); err != nil {
		return EventsPage{}, err
	}
	keys := make([]any, 0, len(items))
	seen := map[string]bool{}
	for _, item := range items {
		if item.SessionID != "" && !seen[item.SessionID] {
			keys = append(keys, setting.ConversationTitlePrefix+item.SessionID)
			seen[item.SessionID] = true
		}
	}
	if len(keys) > 0 {
		placeholders := strings.TrimSuffix(strings.Repeat("?,", len(keys)), ",")
		titleRows, err := r.db.QueryContext(ctx, "select key, value from settings where key in ("+placeholders+")", keys...)
		if err != nil {
			return EventsPage{}, err
		}
		titles := map[string]string{}
		for titleRows.Next() {
			var key, title string
			if err := titleRows.Scan(&key, &title); err != nil {
				titleRows.Close()
				return EventsPage{}, err
			}
			titles[strings.TrimPrefix(key, setting.ConversationTitlePrefix)] = title
		}
		err = titleRows.Err()
		titleRows.Close()
		if err != nil {
			return EventsPage{}, err
		}
		for i := range items {
			items[i].ConversationTitle = titles[items[i].SessionID]
		}
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	nextBeforeMS := int64(0)
	nextBeforeID := int64(0)
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		nextBeforeMS = last.TimestampMS
		nextBeforeID = last.ID
	}
	return EventsPage{Items: items, NextBeforeMS: nextBeforeMS, NextBeforeID: nextBeforeID, HasMore: hasMore}, nil
}

func (r *repository) LatestHeaderSnapshots(ctx context.Context, sinceMS int64, limit int) ([]HeaderSnapshot, error) {
	if limit <= 0 {
		return nil, nil
	}
	rows, err := r.db.QueryContext(ctx, `with candidates as (
	select
		id,
		event_hash,
		timestamp_ms,
		coalesce(auth_file_snapshot, '') as auth_file_snapshot,
		coalesce(auth_index, '') as auth_index,
		coalesce(account_snapshot, '') as account_snapshot,
		coalesce(auth_label_snapshot, '') as auth_label_snapshot,
		coalesce(nullif(auth_provider_snapshot, ''), provider, '') as auth_provider_snapshot,
		coalesce(auth_project_id_snapshot, '') as auth_project_id_snapshot,
		coalesce(source, '') as source,
		coalesce(source_hash, '') as source_hash,
		coalesce(response_metadata_json, '') as response_metadata_json,
		header_quota_recover_at_ms,
		header_quota_used_percent,
		coalesce(header_quota_plan_type, '') as header_quota_plan_type,
		coalesce(header_error_kind, '') as header_error_kind,
		coalesce(header_error_code, '') as header_error_code,
		coalesce(header_trace_id, '') as header_trace_id,
		case
			when coalesce(auth_file_snapshot, '') <> '' and coalesce(auth_index, '') <> '' then coalesce(auth_file_snapshot, '') || '::' || coalesce(auth_index, '')
			when coalesce(auth_file_snapshot, '') <> '' then 'file::' || coalesce(auth_file_snapshot, '')
			when coalesce(auth_index, '') <> '' then 'auth::' || coalesce(auth_index, '')
			when coalesce(account_snapshot, '') <> '' then 'account::' || lower(coalesce(account_snapshot, ''))
			when coalesce(source_hash, '') <> '' then 'source::' || coalesce(source_hash, '')
			else 'event::' || event_hash
		end as snapshot_key
	from usage_events
	where timestamp_ms >= ?
	and (
		coalesce(response_metadata_json, '') <> ''
		or header_quota_recover_at_ms is not null
		or header_quota_used_percent is not null
		or coalesce(header_quota_plan_type, '') <> ''
		or coalesce(header_error_kind, '') <> ''
		or coalesce(header_error_code, '') <> ''
		or coalesce(header_trace_id, '') <> ''
	)
	and (
		coalesce(auth_file_snapshot, '') <> ''
		or coalesce(auth_index, '') <> ''
		or coalesce(account_snapshot, '') <> ''
		or coalesce(source_hash, '') <> ''
	)
), ranked as (
	select *, row_number() over (partition by snapshot_key order by timestamp_ms desc, id desc) as rn
	from candidates
)
select
	id,
	event_hash,
	timestamp_ms,
	auth_file_snapshot,
	auth_index,
	account_snapshot,
	auth_label_snapshot,
	auth_provider_snapshot,
	auth_project_id_snapshot,
	source,
	source_hash,
	response_metadata_json,
	header_quota_recover_at_ms,
	header_quota_used_percent,
	header_quota_plan_type,
	header_error_kind,
	header_error_code,
	header_trace_id
from ranked
where rn = 1
order by timestamp_ms desc, id desc
limit ?`, sinceMS, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]HeaderSnapshot, 0, limit)
	for rows.Next() {
		var item HeaderSnapshot
		var responseMetadataJSON string
		if err := rows.Scan(
			&item.ID,
			&item.EventHash,
			&item.TimestampMS,
			&item.AuthFileSnapshot,
			&item.AuthIndex,
			&item.AccountSnapshot,
			&item.AuthLabelSnapshot,
			&item.AuthProviderSnapshot,
			&item.AuthProjectIDSnapshot,
			&item.Source,
			&item.SourceHash,
			&responseMetadataJSON,
			&item.HeaderQuotaRecoverAtMS,
			&item.HeaderQuotaUsedPercent,
			&item.HeaderQuotaPlanType,
			&item.HeaderErrorKind,
			&item.HeaderErrorCode,
			&item.HeaderTraceID,
		); err != nil {
			return nil, err
		}
		item.ResponseMetadata = usage.ResponseHeaderMetadataFromJSON(responseMetadataJSON)
		items = append(items, item)
	}
	return items, rows.Err()
}

func (r *repository) ActiveDaysWithFilter(ctx context.Context, filter AnalyticsFilter, location *time.Location) (int64, error) {
	if location == nil {
		location = time.UTC
	}
	where, args := analyticsWhere(filter)
	rows, err := r.db.QueryContext(ctx, `select timestamp_ms from usage_events `+where, args...)
	if err != nil {
		return 0, err
	}
	defer rows.Close()

	activeDays := map[string]struct{}{}
	for rows.Next() {
		var timestampMS int64
		if err := rows.Scan(&timestampMS); err != nil {
			return 0, err
		}
		activeDays[time.UnixMilli(timestampMS).In(location).Format("2006-01-02")] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	return int64(len(activeDays)), nil
}

func (r *repository) ZeroTokenModelsWithFilter(ctx context.Context, filter AnalyticsFilter) ([]string, error) {
	where, args := analyticsWhere(filter)
	rows, err := r.db.QueryContext(ctx, `select distinct coalesce(model, '')
from usage_events `+where+`
and total_tokens = 0
and failed = 0
order by model`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	models := make([]string, 0)
	for rows.Next() {
		var model string
		if err := rows.Scan(&model); err != nil {
			return nil, err
		}
		if strings.TrimSpace(model) == "" {
			continue
		}
		models = append(models, model)
	}
	return models, rows.Err()
}

func analyticsWhere(filter AnalyticsFilter) (string, []any) {
	conditions := []string{"timestamp_ms >= ?", "timestamp_ms < ?"}
	args := []any{filter.FromMS, filter.ToMS}
	if filter.maxEventID > 0 {
		conditions = append(conditions, "id <= ?")
		args = append(args, filter.maxEventID)
	}

	query := strings.TrimSpace(strings.ToLower(filter.SearchQuery))
	hash := strings.TrimSpace(strings.ToLower(filter.SearchAPIKeyHash))
	if query != "" {
		like := "%" + query + "%"
		searchConditions := make([]string, 0, len(analyticsSearchTextColumns)+1)
		for _, column := range analyticsSearchTextColumns {
			searchConditions = append(searchConditions, fmt.Sprintf("lower(coalesce(%s, '')) like ?", column))
			args = append(args, like)
		}
		if hash != "" {
			searchConditions = append(searchConditions, "lower(coalesce(api_key_hash, '')) = ?")
			args = append(args, hash)
		}
		if len(filter.SearchSessionIDs) > 0 {
			// 标题只匹配已同步会话。兼容两种历史结构，坏 JSON 不得中断整页查询。
			ids, _ := json.Marshal(filter.SearchSessionIDs)
			searchConditions = append(searchConditions, `case when json_valid(raw_json) then
				coalesce(nullif(trim(json_extract(raw_json,'$.session_id')), ''), trim(json_extract(raw_json,'$.detail.session_id')))
				end in (select value from json_each(?))`)
			args = append(args, string(ids))
		}
		searchAuthIndices := normalizeFilterValues(filter.SearchAuthIndices)
		if len(searchAuthIndices) > 0 {
			placeholders := strings.TrimRight(strings.Repeat("?,", len(searchAuthIndices)), ",")
			searchConditions = append(searchConditions, fmt.Sprintf("coalesce(auth_index, '') in (%s)", placeholders))
			for _, value := range searchAuthIndices {
				args = append(args, value)
			}
		}
		conditions = append(conditions, "("+strings.Join(searchConditions, " or ")+")")
	} else if hash != "" {
		conditions = append(conditions, "lower(coalesce(api_key_hash, '')) = ?")
		args = append(args, hash)
	}
	addInCondition := func(column string, values []string) {
		normalized := normalizeFilterValues(values)
		if len(normalized) == 0 {
			return
		}
		placeholders := strings.TrimRight(strings.Repeat("?,", len(normalized)), ",")
		conditions = append(conditions, fmt.Sprintf("coalesce(%s, '') in (%s)", column, placeholders))
		for _, value := range normalized {
			args = append(args, value)
		}
	}
	addInCondition("request_id", filter.RequestIDs)
	addInCondition("model", filter.Models)
	addInCondition("resolved_model", filter.ResolvedModels)
	addInCondition("case when nullif(resolved_model,'') is null then model else null end", filter.UnresolvedModels)
	addProviderCondition(filter.Providers, &conditions, &args)
	addAccountCondition(filter.Accounts, &conditions, &args)
	addInCondition("auth_file_snapshot", filter.AuthFiles)
	addInCondition("auth_index", filter.AuthIndices)
	addInCondition("api_key_hash", filter.APIKeyHashes)
	addInCondition("source_hash", filter.SourceHashes)
	addInCondition("auth_project_id_snapshot", filter.ProjectIDs)
	addInCondition("executor_type", filter.RequestTypes)
	addInCondition("header_error_kind", filter.HeaderErrorKinds)
	addInCondition("header_error_code", filter.HeaderErrorCodes)
	addInCondition("header_quota_plan_type", filter.HeaderQuotaPlans)
	addInCondition("header_trace_id", filter.HeaderTraceIDs)
	if !filter.IncludeFailed {
		conditions = append(conditions, "failed = 0")
	}
	if filter.FailedOnly {
		conditions = append(conditions, "failed = 1")
	}
	if filter.MinLatencyMS > 0 {
		conditions = append(conditions, "latency_ms >= ?")
		args = append(args, filter.MinLatencyMS)
	}
	// 兼容旧筛选：cache_status 按是否有缓存活动（含创建），与命中率分开。
	cacheHitCondition := strings.Join([]string{
		"(coalesce(cached_tokens, 0) > 0",
		"or coalesce(cache_tokens, 0) > 0",
		"or coalesce(cache_read_tokens, 0) > 0",
		"or coalesce(cache_creation_tokens, 0) > 0)",
	}, " ")
	switch strings.TrimSpace(strings.ToLower(filter.CacheStatus)) {
	case "hit":
		conditions = append(conditions, cacheHitCondition)
	case "miss":
		conditions = append(conditions, "not "+cacheHitCondition)
	case "read":
		conditions = append(conditions, "coalesce(cache_read_tokens, 0) > 0")
	case "creation":
		conditions = append(conditions, "coalesce(cache_creation_tokens, 0) > 0")
	}

	if filter.MaxCacheHitRate != nil {
		// SQLite 对零分母返回 NULL，无法计算的请求不参与低命中筛选。
		conditions = append(conditions, "("+cacheHitExpr+" * 1.0 / nullif("+cacheInputExpr+", 0)) < ?")
		args = append(args, *filter.MaxCacheHitRate)
	}

	return "where " + strings.Join(conditions, " and "), args
}

func addProviderCondition(values []string, conditions *[]string, args *[]any) {
	normalized := normalizeLowerFilterValues(values)
	if len(normalized) == 0 {
		return
	}
	placeholders := strings.TrimRight(strings.Repeat("?,", len(normalized)), ",")
	providerConditions := []string{
		fmt.Sprintf("lower(coalesce(provider, '')) in (%s)", placeholders),
		fmt.Sprintf("lower(coalesce(auth_provider_snapshot, '')) in (%s)", placeholders),
	}
	*conditions = append(*conditions, "("+strings.Join(providerConditions, " or ")+")")
	for range providerConditions {
		for _, value := range normalized {
			*args = append(*args, value)
		}
	}
}

func addAccountCondition(values []string, conditions *[]string, args *[]any) {
	normalized := normalizeLowerFilterValues(values)
	if len(normalized) == 0 {
		return
	}
	placeholders := strings.TrimRight(strings.Repeat("?,", len(normalized)), ",")
	accountConditions := []string{
		fmt.Sprintf("lower(coalesce(account_snapshot, '')) in (%s)", placeholders),
		fmt.Sprintf("lower(coalesce(auth_label_snapshot, '')) in (%s)", placeholders),
		fmt.Sprintf("lower(coalesce(source, '')) in (%s)", placeholders),
		fmt.Sprintf("lower(coalesce(auth_index, '')) in (%s)", placeholders),
	}
	*conditions = append(*conditions, "("+strings.Join(accountConditions, " or ")+")")
	for range accountConditions {
		for _, value := range normalized {
			*args = append(*args, value)
		}
	}
}

func normalizeFilterValues(values []string) []string {
	seen := map[string]struct{}{}
	result := make([]string, 0, len(values))
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		result = append(result, trimmed)
	}
	return result
}

func normalizeLowerFilterValues(values []string) []string {
	normalized := normalizeFilterValues(values)
	for index, value := range normalized {
		normalized[index] = strings.ToLower(value)
	}
	return normalized
}
