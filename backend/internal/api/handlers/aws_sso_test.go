package handlers

import (
	"os"
	"path/filepath"
	"testing"
)

// The context and its user may be in different files of a KUBECONFIG list. The
// file to edit is the one with the user.
func TestUserOfContextFindsTheFileInAKubeconfigList(t *testing.T) {
	dir := t.TempDir()
	contexts, users := filepath.Join(dir, "contexts"), filepath.Join(dir, "users")
	for path, content := range map[string]string{
		contexts: "apiVersion: v1\nkind: Config\ncontexts:\n- name: prod\n  context: {cluster: c, user: prod-user}\n",
		users:    "apiVersion: v1\nkind: Config\nusers:\n- name: prod-user\n  user: {}\n",
	} {
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("KUBECONFIG", contexts+string(filepath.ListSeparator)+users)

	user, path, err := userOfContext("prod")
	if err != nil || user != "prod-user" || path != users {
		t.Fatalf("userOfContext = %q, %q, %v; want prod-user in %s", user, path, err, users)
	}
	if _, _, err := userOfContext("other"); err == nil {
		t.Fatal("an unknown context was found")
	}
}
