package k8s

import (
	"testing"

	"k8s.io/client-go/tools/clientcmd/api"
)

func TestExtractClusterName(t *testing.T) {
	const arn = "arn:aws:eks:us-east-1:111122223333:cluster/prod"
	for _, tt := range []struct {
		name, context, cluster, want string
	}{
		{"AWS CLI", arn, arn, "prod"},
		{"AWS CLI with an alias", "production", arn, "prod"},
		{"China partition", "cn", "arn:aws-cn:eks:cn-north-1:111122223333:cluster/prod-cn", "prod-cn"},
		{"GovCloud partition", "gov", "arn:aws-us-gov:eks:us-gov-west-1:111122223333:cluster/prod-gov", "prod-gov"},
		// Before the fix these were "prod.us-east-1.eksctl.io".
		{"eksctl", "dev@prod.us-east-1.eksctl.io", "prod.us-east-1.eksctl.io", "prod"},
		{"eksctl, renamed context", "production", "prod.us-east-1.eksctl.io", "prod"},
		{"eksctl, renamed cluster entry", "jane.doe@example.com@prod.us-east-1.eksctl.io", "kubernetes", "prod"},
		{"ARN only in the context name", arn, "kubernetes", "prod"},
		{"the cluster entry wins", "dev@old.us-east-1.eksctl.io", arn, "prod"},
		{"plain name", "production", "prod", "prod"},
		{"prefixed plain name", "production", "team/prod", "prod"},
		{"not eksctl", "production", "eksctl.io", "eksctl.io"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			config := api.NewConfig()
			config.Contexts[tt.context] = &api.Context{Cluster: tt.cluster}
			config.Clusters[tt.cluster] = &api.Cluster{Server: "https://example.gr7.us-east-1.eks.amazonaws.com"}
			if got := extractClusterName(tt.context, config); got != tt.want {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
	if got := extractClusterName("missing", api.NewConfig()); got != "" {
		t.Errorf("unknown context: got %q", got)
	}
}
