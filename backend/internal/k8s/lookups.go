package k8s

import (
	"context"
	"sync"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

// Availability names the kinds a response could not include because listing
// them failed. Without it a reader cannot tell "there are none" from "Bridge
// was not allowed to look". Both lists are always present, possibly empty.
type Availability struct {
	// Unavailable is every kind that could not be listed.
	Unavailable []string `json:"unavailable"`
	// Forbidden is the part of Unavailable the user has no permission to list.
	Forbidden []string `json:"forbidden"`
}

// lookup is one of several independent reads that answer a single request.
type lookup struct {
	kind string
	run  func(ctx context.Context) error
}

// runLookups runs the lookups concurrently and waits for all of them, so none
// outlives the request. errs has one entry per lookup, in the order given. A
// lookup must only write to variables no other lookup touches.
func runLookups(ctx context.Context, lookups ...lookup) (errs []error) {
	errs = make([]error, len(lookups))
	var wg sync.WaitGroup
	for i, l := range lookups {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs[i] = l.run(ctx)
		}()
	}
	wg.Wait()
	return errs
}

// availabilityOf reports the lookups that failed, in the order they were given.
func availabilityOf(lookups []lookup, errs []error) Availability {
	availability := Availability{Unavailable: []string{}, Forbidden: []string{}}
	for i, err := range errs {
		if err == nil {
			continue
		}
		availability.Unavailable = append(availability.Unavailable, lookups[i].kind)
		if apierrors.IsForbidden(err) {
			availability.Forbidden = append(availability.Forbidden, lookups[i].kind)
		}
	}
	return availability
}
