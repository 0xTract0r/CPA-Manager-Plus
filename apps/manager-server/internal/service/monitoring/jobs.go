package monitoring

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sync"
	"time"
)

// 后台分析任务：把长范围用量分析从阻塞式 HTTP 请求里挪到后台队列，
// 让前端能轮询进度、取消、重试并在切换页面后继续等待结果。
//
// 历史背景：origin #87 在仓库层实现了"按天增量扫描 + 进度回调"，任务层据此逐日上报
// processed_calls/processed_tokens 的细粒度进度。HEAD 的 analytics 单体架构用整段 SQL
// 聚合（TimelineWithFilter 等），没有逐日增量钩子，所以本实现保留任务的异步/取消/重试
// 语义与前端 JSON 契约，但进度退化为阶段级（queued→running→done），不再上报逐日计数。
const (
	jobLife = 15 * time.Minute
	maxJobs = 16
)

var (
	ErrJobNotFound = errors.New("analytics job not found")
	ErrJobCapacity = errors.New("analytics queue full")
	ErrJobRequest  = errors.New("invalid analytics job request")
)

// JobStatus 是任务对外的只读视图，字段与前端 analyticsJob.ts 的契约保持一致。
// HEAD 架构下 Completed/Total/ProcessedCalls/ProcessedTokens/Partial 不再被填充
// （始终为零值/省略），前端对此已做条件渲染，不影响其它字段。
type JobStatus struct {
	ProcessedCalls  int64     `json:"processed_calls"`
	ProcessedTokens int64     `json:"processed_tokens"`
	ID              string    `json:"id"`
	Status          string    `json:"status"`
	Stage           string    `json:"stage"`
	Completed       int       `json:"completed"`
	Total           int       `json:"total"`
	ElapsedMS       int64     `json:"elapsed_ms"`
	Partial         *Response `json:"partial,omitempty"`
	Result          *Response `json:"result,omitempty"`
	Error           string    `json:"error,omitempty"`
}

type analysisJob struct {
	JobStatus
	owner, identity   [32]byte
	request           Request
	started, finished time.Time
	cancel            context.CancelFunc
}

func (j *analysisJob) snapshot() JobStatus {
	view := j.JobStatus
	if j.finished.IsZero() {
		view.ElapsedMS = time.Since(j.started).Milliseconds()
	}
	return view
}

type jobQueue struct {
	mu     sync.Mutex
	byID   map[string]*analysisJob
	slots  chan struct{}
	wg     sync.WaitGroup
	closed bool
}

func newJobQueue() *jobQueue {
	return &jobQueue{byID: make(map[string]*analysisJob), slots: make(chan struct{}, 2)}
}

func (s *Service) StartJob(owner [32]byte, req Request) (JobStatus, error) {
	// from_ms==1 到约当下是前端"全部时间"概览/全历史请求（见前端
	// usageAnalyticsModel.ts 的 timeRange==='all' 分支），它合法地超过 10 年窗口，
	// 必须放行；同步兜底路径本身也没有窗口上限。其余请求仍限制在 ~10 年内。
	allEvents := req.FromMS == 1 && req.ToMS <= time.Now().Add(24*time.Hour).UnixMilli()
	if req.FromMS <= 0 || req.FromMS >= req.ToMS ||
		(!allEvents && req.ToMS-req.FromMS > 3660*24*time.Hour.Milliseconds()) ||
		(!req.Include.Summary && !req.Include.FilterSelectors) ||
		req.Include.EventsPage != nil || req.Include.RecentFailures != 0 {
		return JobStatus{}, ErrJobRequest
	}
	if _, err := resolveAnalyticsLocation(req.TimeZone); err != nil {
		return JobStatus{}, ErrJobRequest
	}
	raw, err := json.Marshal(req)
	if err != nil {
		return JobStatus{}, ErrJobRequest
	}
	identity := sha256.Sum256(raw)
	q := s.jobs
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.closed {
		return JobStatus{}, ErrJobCapacity
	}
	var oldest *analysisJob
	for _, j := range q.byID {
		if j.finished.IsZero() {
			if j.owner == owner && j.identity == identity && j.Status != "cancelled" {
				return j.snapshot(), nil
			}
		} else if oldest == nil || j.finished.Before(oldest.finished) {
			oldest = j
		}
	}
	if len(q.byID) >= maxJobs {
		if oldest == nil {
			return JobStatus{}, ErrJobCapacity
		}
		delete(q.byID, oldest.ID)
	}
	var key [16]byte
	if _, err = rand.Read(key[:]); err != nil {
		return JobStatus{}, err
	}
	job := &analysisJob{JobStatus: JobStatus{ID: hex.EncodeToString(key[:])}, owner: owner, identity: identity, request: req}
	q.byID[job.ID] = job
	s.enqueue(job)
	return job.snapshot(), nil
}

func (s *Service) Job(owner [32]byte, id string, action string) (JobStatus, error) {
	q := s.jobs
	q.mu.Lock()
	defer q.mu.Unlock()
	j := q.byID[id]
	if j == nil || j.owner != owner {
		return JobStatus{}, ErrJobNotFound
	}
	switch action {
	case "cancel":
		if j.finished.IsZero() {
			j.cancel()
			j.Status = "cancelled"
		}
	case "retry":
		if j.Status != "failed" || q.closed {
			return JobStatus{}, ErrJobRequest
		}
		s.enqueue(j)
	}
	return j.snapshot(), nil
}

// 任务独立于提交请求。所有状态写入持锁；发布的 Response 只读，轮询不阻塞计算。
func (s *Service) enqueue(j *analysisJob) {
	q := s.jobs
	ctx, cancel := context.WithTimeout(context.Background(), jobLife)
	j.cancel = cancel
	j.started, j.finished = time.Now(), time.Time{}
	j.Status, j.Stage, j.Error = "queued", "queued", ""
	j.Completed, j.Total, j.ProcessedCalls, j.ProcessedTokens = 0, 0, 0, 0
	q.wg.Add(1)
	go func() {
		defer q.wg.Done()
		defer cancel()
		var result Response
		var err error
		select {
		case q.slots <- struct{}{}:
			defer func() { <-q.slots }()
			if err = ctx.Err(); err == nil {
				result, err = s.runJob(ctx, j)
			}
		case <-ctx.Done():
			err = ctx.Err()
		}
		q.mu.Lock()
		defer q.mu.Unlock()
		j.finished = time.Now()
		j.ElapsedMS = j.finished.Sub(j.started).Milliseconds()
		switch {
		case j.Status == "cancelled" || errors.Is(ctx.Err(), context.Canceled):
			j.Status = "cancelled"
		case err != nil || ctx.Err() != nil:
			j.Status = "failed"
			j.Error = "analytics_failed"
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				j.Error = "analytics_deadline"
			}
		default:
			j.Result = &result
			j.Partial = nil
			j.Status, j.Stage = "done", "done"
		}
		id, completion := j.ID, j.finished
		time.AfterFunc(jobLife, func() {
			q.mu.Lock()
			defer q.mu.Unlock()
			if item := q.byID[id]; item != nil && item.finished == completion {
				delete(q.byID, id)
			}
		})
	}()
}

// runJob 把一次分析整体交给 HEAD 的单体 Analytics 执行。HEAD 的 Analytics 已在内部
// 加载价格快照并按需计算上期对比（SummaryComparison），因此这里不再像 origin 那样
// 分步编排 current/comparison/prices，只负责阶段标记与结果透传。
func (s *Service) runJob(ctx context.Context, j *analysisJob) (Response, error) {
	stage := "current"
	if j.request.Include.FilterSelectors && !j.request.Include.Summary {
		stage = "selectors"
	}
	q := s.jobs
	q.mu.Lock()
	if j.Status != "cancelled" {
		j.Status, j.Stage = "running", stage
	}
	q.mu.Unlock()
	return s.Analytics(ctx, j.request)
}

func (s *Service) Shutdown(ctx context.Context) {
	q := s.jobs
	q.mu.Lock()
	q.closed = true
	for _, j := range q.byID {
		j.cancel()
	}
	clear(q.byID)
	q.mu.Unlock()
	done := make(chan struct{})
	go func() { q.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-ctx.Done():
	}
}
