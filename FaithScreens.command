#!/bin/bash
# Double-click this file to launch FaithScreens.
cd "$(dirname "$0")"
if [ ! -d node_modules ]; then
  echo "First run: installing dependencies (one time only)..."
  npm install --no-audit --no-fund
fi
exec npx electron .
