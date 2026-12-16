#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_REPOSITORY:?Set GITHUB_REPOSITORY to owner/repo}"
workspace="${GITHUB_WORKSPACE:-.}"
api="${GITHUB_API_URL:-https://api.github.com}"
repository_api="${api%/}/repos/$GITHUB_REPOSITORY"
inventory=$(mktemp)
trap 'rm -f "$inventory"' EXIT

# Buffer each complete query. A failure on a later page must not publish a
# partial list as though it were a complete inventory.
section() {
  local title="$1" filter="$2" result response
  shift 2
  printf '\n## %s\n' "$title"
  if response=$("$@") && result=$(printf '%s' "$response" | jq -r "$filter"); then
    if [[ -n "$result" ]]; then
      printf '%s\n' "$result"
    else
      printf '%s\n' '- None found.'
    fi
  else
    printf '%s\n' '- UNAVAILABLE: GitHub query failed; do not treat this section as empty.'
  fi
}

{
  printf '# Agent inventory (check before starting work)\n'
  section 'Open PRs by bots' \
    '.[][] | select(.user.type == "Bot" or (.user.login | test("copilot"; "i"))) | "- #\(.number) \(.user.login): \(.title | gsub("[\r\n]"; " "))"' \
    gh api "$repository_api/pulls?state=open&per_page=100" --paginate --slurp
  section 'Issues labelled agent:claimed' \
    '.[][] | select(.pull_request == null) | "- #\(.number) \(.title | gsub("[\r\n]"; " "))"' \
    gh api "$repository_api/issues?state=open&labels=agent%3Aclaimed&per_page=100" --paginate --slurp
  section 'Workflows in the 30 most recent runs' \
    '[.workflow_runs[].name] | unique[] | "- \(.)"' \
    gh api "$repository_api/actions/runs?per_page=30"
} > "$inventory"

cat "$inventory" > "$workspace/.agent-inventory.md"
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  cat "$inventory" >> "$GITHUB_STEP_SUMMARY"
fi
cat "$inventory"
