#!/bin/sh
set -eu
npm run build
export NODE_ENV=production
exec ./node_modules/.bin/tsx server.ts
