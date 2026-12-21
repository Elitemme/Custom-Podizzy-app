#!/bin/bash
cd "$(dirname "$0")" || exit 1
node scripts/prepare-for-editing.mjs "$@"
read -r -p "Press Enter to close. "
