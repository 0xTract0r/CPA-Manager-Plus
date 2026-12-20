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

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/store"
)

const (
	jobLife = 15 * time.Minute
	maxJobs = 16
)

var (
	ErrJobNotFound = errors.New("analytics job not found")
	ErrJobCapacity = errors.New("analytics queue full")
	ErrJobRequest  = errors.New("invalid analytics job request")
)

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
	prices            map[string]store.ModelPrice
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
	allEvents := req.FromMS == 1 && req.Include.monitoringOverview() && req.ToMS <= time.Now().Add(24*time.Hour).UnixMilli()
	if req.FromMS <= 0 || req.FromMS >= req.ToMS || (!allEvents && req.ToMS-req.FromMS > 3660*24*time.Hour.Milliseconds()) ||
		(!req.Include.Summary && !req.Include.FilterSelectors) || req.Include.EventsPage != nil || req.Include.RecentFailures != 0 {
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
			j.prices = nil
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

func (s *Service) runJob(ctx context.Context, j *analysisJob) (Response, error) {
	q := s.jobs
	publish := func(stage string, done, total int, partial *Response) {
		q.mu.Lock()
		defer q.mu.Unlock()
		if j.Status == "cancelled" {
			return
		}
		j.Status, j.Stage, j.Completed, j.Total = "running", stage, done, total
		if partial != nil {
			j.Partial = partial
		}
	}
	req := j.request
	if req.Include.FilterSelectors && !req.Include.Summary {
		publish("selectors", 0, 0, nil)
		return s.Analytics(ctx, req)
	}
	if j.prices == nil {
		prices, err := s.store.LoadModelPrices(ctx)
		if err != nil {
			return Response{}, err
		}
		j.prices = prices
	}
	var result Response
	if j.Partial != nil {
		result = *j.Partial
	} else {
		publish("current", 0, 0, nil)
		current := req
		current.Include.SummaryComparison = false
		var err error
		result, err = s.analytics(ctx, current, func(done, total int, calls, tokens int64) {
			q.mu.Lock()
			defer q.mu.Unlock()
			if j.Status == "cancelled" {
				return
			}
			j.Completed, j.Total, j.ProcessedCalls, j.ProcessedTokens = done, total, calls, tokens
		}, j.prices)
		if err != nil {
			return Response{}, err
		}
	}
	if prev := req.FromMS - (req.ToMS - req.FromMS); req.Include.SummaryComparison && prev > 0 {
		first := result
		publish("comparison", 0, 0, &first)
		filter, err := s.analyticsFilter(ctx, req)
		if err != nil {
			return Response{}, err
		}
		filter.FromMS, filter.ToMS = prev, req.FromMS
		comparison, err := s.comparison(ctx, filter, j.prices)
		if err != nil {
			return Response{}, err
		}
		result.SummaryComparison = comparison
	}
	return result, nil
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
