//go:build !darwin && !linux

package main

// loadShellEnvironment does nothing on Windows, where an app started from the
// Start menu already gets the user's environment variables.
func loadShellEnvironment() {}
