// Package mcp is a Model Context Protocol server that lets an AI agent look at
// the clusters Bridge can reach, with the identities Bridge uses, over stdin and
// stdout. It cannot change a cluster:
//
//   - A tool gets a Reader and nothing else. Reader lists every operation there
//     is, and all of them read.
//   - Every connection goes through readOnlyTransport, which refuses anything
//     but plain GET and HEAD requests before it leaves the process.
//   - The server refuses to start with a tool that is not marked read-only.
//
// It also never hands out the value of a Secret: Reader has no method that
// returns one, and the transport refuses to fetch a single Secret.
//
// It opens no network listener, and every call names the context it is for.
package mcp
