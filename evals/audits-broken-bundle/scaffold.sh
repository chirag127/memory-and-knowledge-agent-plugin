#!/usr/bin/env bash
# Builds a small repo with known OKF problems. Runs only with --scaffold.
set -euo pipefail
mkdir -p okf rules src
cat >AGENTS.md <<'EOF'
# Agents

- Style: @rules/style.md
- Deploy: @rules/deploy.md

Build with `src/build.ts`. Old notes were in `docs/history.md`.
EOF
cat >rules/style.md <<'EOF'
# Style

Use short sentences.
EOF
cat >src/build.ts <<'EOF'
console.log('build');
EOF
cat >okf/index.md <<'EOF'
---
okf_version: "0.3"
title: Demo
description: Demo bundle.
---

# Demo

- [Setup](setup.md)
EOF
cat >okf/setup.md <<'EOF'
---
type: Playbook
description: How to set up the demo.
---

# Setup

Run `src/build.ts`.
EOF
cat >okf/orphan.md <<'EOF'
---
type: Reference
description: A note no index links to.
---

# Orphan
EOF
cat >okf/log.md <<'EOF'
# Log

- 2026-01-01: started.
EOF
