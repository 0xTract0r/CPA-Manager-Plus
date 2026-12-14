package monitoring

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestAnalyticsJobQueueCancelDedupeAndShutdown(t *testing.T) {
	s := New(newMonitoringTestStore(t))
	q := s.jobs
	for range cap(q.slots) {
		q.slots <- struct{}{}
	}
	owner := [32]byte{1}
	req := Request{FromMS: 1700000000000, ToMS: 1710000000000, Include: Include{Summary: true}}
	j, err := s.StartJob(owner, req)
	if err != nil {
		t.Fatal(err)
	}
	duplicate, err := s.StartJob(owner, req)
	if err != nil || duplicate.ID != j.ID {
		t.Fatalf("duplicate: %v %v", duplicate, err)
	}
	for i := 1; i < maxJobs; i++ {
		req.FromMS++
		if _, err = s.StartJob(owner, req); err != nil {
			t.Fatal(err)
		}
	}
	req.FromMS++
	if _, err = s.StartJob(owner, req); !errors.Is(err, ErrJobCapacity) {
		t.Fatalf("capacity: %v", err)
	}
	if got, err := s.Job(owner, j.ID, "cancel"); err != nil || got.Status != "cancelled" {
		t.Fatalf("cancel: %v %v", got, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	s.Shutdown(ctx)
	if ctx.Err() != nil {
		t.Fatal(ctx.Err())
	}
	if _, err = s.StartJob(owner, req); !errors.Is(err, ErrJobCapacity) {
		t.Fatalf("shutdown accepted job: %v", err)
	}
}

func TestAnalyticsJobRetryPreservesCurrentPeriod(t *testing.T) {
	s := New(newMonitoringTestStore(t))
	defer s.Shutdown(context.Background())
	owner := [32]byte{2}
	req := Request{FromMS: 1700000000000, ToMS: 1700000001000, Include: Include{Summary: true, SummaryComparison: true}}
	j := &analysisJob{JobStatus: JobStatus{ID: "retry", Status: "failed", Partial: &Response{Summary: &Summary{TotalCalls: 73}}}, owner: owner, request: req}
	s.jobs.byID[j.ID] = j
	if _, err := s.Job(owner, j.ID, "retry"); err != nil {
		t.Fatal(err)
	}
	s.jobs.wg.Wait()
	got, err := s.Job(owner, j.ID, "status")
	if err != nil || got.Status != "done" || got.Result.Summary.TotalCalls != 73 || got.Result.SummaryComparison == nil {
		t.Fatalf("retry: %+v %v", got, err)
	}
}
