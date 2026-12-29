package aws

import (
	"context"
	"fmt"
	"sync"

	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/sso"
	"github.com/aws/aws-sdk-go-v2/service/ssooidc"
)

// maxConcurrentAWSCalls bounds the parallel requests to IAM Identity Center.
// It answers bursts with throttling errors, which the SDK retries with a
// backoff; more parallelism would only trade waiting for retries.
const maxConcurrentAWSCalls = 8

// ssoAPI is the part of the AWS SSO portal client Bridge uses.
type ssoAPI interface {
	ListAccounts(context.Context, *sso.ListAccountsInput, ...func(*sso.Options)) (*sso.ListAccountsOutput, error)
	ListAccountRoles(context.Context, *sso.ListAccountRolesInput, ...func(*sso.Options)) (*sso.ListAccountRolesOutput, error)
	GetRoleCredentials(context.Context, *sso.GetRoleCredentialsInput, ...func(*sso.Options)) (*sso.GetRoleCredentialsOutput, error)
}

// oidcAPI is the part of the AWS SSO OIDC client Bridge uses.
type oidcAPI interface {
	RegisterClient(context.Context, *ssooidc.RegisterClientInput, ...func(*ssooidc.Options)) (*ssooidc.RegisterClientOutput, error)
	StartDeviceAuthorization(context.Context, *ssooidc.StartDeviceAuthorizationInput, ...func(*ssooidc.Options)) (*ssooidc.StartDeviceAuthorizationOutput, error)
	CreateToken(context.Context, *ssooidc.CreateTokenInput, ...func(*ssooidc.Options)) (*ssooidc.CreateTokenOutput, error)
}

// createOIDCClient creates a new SSO OIDC client for the given region
func createOIDCClient(ctx context.Context, region string) (oidcAPI, error) {
	cfg, err := config.LoadDefaultConfig(ctx, config.WithRegion(region))
	if err != nil {
		return nil, fmt.Errorf("failed to load AWS config: %w", err)
	}
	return ssooidc.NewFromConfig(cfg), nil
}

// createSSOClient creates a new SSO client for the given region. Use one
// client for a series of calls: the SDK's retry budget belongs to the client.
func createSSOClient(ctx context.Context, region string) (ssoAPI, error) {
	cfg, err := config.LoadDefaultConfig(ctx, config.WithRegion(region))
	if err != nil {
		return nil, fmt.Errorf("failed to load AWS config: %w", err)
	}
	return sso.NewFromConfig(cfg), nil
}

// forEachBounded calls do for 0..n-1 with at most limit calls at a time and
// returns when all of them have. Once ctx ends no further calls are started,
// so the caller has to check ctx before it trusts the results.
func forEachBounded(ctx context.Context, n, limit int, do func(i int)) {
	indexes := make(chan int)
	var workers sync.WaitGroup
	for range min(n, limit) {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for i := range indexes {
				do(i)
			}
		}()
	}
feed:
	for i := range n {
		select {
		case indexes <- i:
		case <-ctx.Done():
			break feed
		}
	}
	close(indexes)
	workers.Wait()
}
