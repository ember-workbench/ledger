#!/usr/bin/env bash
set -eo pipefail

pnpm site:check
pnpm site:demo
mkdir _site
cp -R site/. _site/
rm -rf _site/_src
