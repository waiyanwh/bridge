#!/bin/bash

# Ensure we're in the backend directory
cd "$(dirname "$0")"

# Create dummy dist directory if it doesn't exist
if [ ! -d "dist" ]; then
    echo "Creating dummy dist directory for development..."
    mkdir -p dist
    touch dist/index.html
    echo "<h1>Backend Development Mode</h1><p>Run frontend separately.</p>" > dist/index.html
fi

# The Vite dev server (port 3000) proxies /api to this backend and passes on
# the browser's Origin header. Bridge only accepts requests from its own
# origin, so the dev server's origins have to be allowed explicitly.
# A value that is already set is kept.
export BRIDGE_ALLOWED_ORIGINS="${BRIDGE_ALLOWED_ORIGINS:-http://localhost:3000,http://127.0.0.1:3000}"

# Run the backend
echo "Starting backend (allowed origins: ${BRIDGE_ALLOWED_ORIGINS})..."
go run .
