package api

import "net/http"

// changesNothing lists the routes that are not GET and still do not change the
// cluster, with the reason. Every other route that is not GET counts as a
// change, so a new one is refused in a protected context until it is listed
// here.
var changesNothing = map[string]string{
	// About Bridge's own list of contexts and its connection.
	"POST /api/v1/contexts/switch":    "selects the context Bridge connects to",
	"POST /api/v1/contexts/reload":    "rebuilds Bridge's own connection",
	"POST /api/v1/contexts/unlock":    "is how a protected context is unlocked",
	"POST /api/v1/contexts/lock":      "makes a context safer, never less safe",
	"PUT /api/v1/contexts/protection": "stores a Bridge setting",

	// About this computer.
	"POST /api/v1/system/open-external":       "opens the browser",
	"POST /api/v1/system/save-file":           "writes a file the user picks",
	"POST /api/v1/system/appearance":          "colours the desktop window",
	"POST /api/v1/system/context/aws-profile": "edits the local kubeconfig",

	// About the AWS sign-in and which role a context uses.
	"POST /api/v1/aws/sso-login":                                 "signs in to AWS",
	"POST /api/v1/aws/sso/sync":                                  "writes local AWS profiles",
	"POST /api/v1/aws/sso/login":                                 "signs in to AWS",
	"POST /api/v1/aws/sso/device/start":                          "signs in to AWS",
	"POST /api/v1/aws/sso/device/complete":                       "signs in to AWS",
	"POST /api/v1/aws/sso/bridge/sessions":                       "stores a session on this computer",
	"POST /api/v1/aws/sso/bridge/sessions/:name/sync":            "reads the accounts of a session",
	"DELETE /api/v1/aws/sso/bridge/sessions/:name":               "removes a session from this computer",
	"POST /api/v1/aws/sso/bridge/context-mapping":                "stores a mapping on this computer",
	"DELETE /api/v1/aws/sso/bridge/context-mapping/*contextName": "removes a mapping from this computer",

	// Port forwards are connections, not objects in the cluster.
	"POST /api/v1/tunnels":       "opens a tunnel from this computer",
	"DELETE /api/v1/tunnels/:id": "closes a tunnel from this computer",
}

// changingReads lists the GET routes that can change the cluster, with the
// reason. Two that look like candidates are left out on purpose:
// /secrets/:namespace/:name/reveal reads a value, and
// /bridge/access/:namespace/:name/kubeconfig at most asks for another token of
// an existing grant, which creates no object.
var changingReads = map[string]string{
	"GET /api/v1/exec": "a shell in a container can change anything",
}

// ChangesCluster reports whether a request to a route, given by its method and
// its pattern as registered with gin, can change the cluster.
func ChangesCluster(method, pattern string) bool {
	route := method + " " + pattern
	if method == http.MethodGet || method == http.MethodHead {
		_, changes := changingReads[route]
		return changes
	}
	_, harmless := changesNothing[route]
	return !harmless
}
