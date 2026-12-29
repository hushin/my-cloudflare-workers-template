#!/usr/bin/env bash
# 外部リポジトリ由来の Agent Skills を `gh skill` で `.agents/skills/` に復元する。
#
#   bash scripts/install-skills.sh           # 固定した commit SHA で復元（一致済みはスキップ）
#   bash scripts/install-skills.sh --force   # 一致済みでも再取得
#   bash scripts/install-skills.sh --update  # 各リポジトリの最新 HEAD へ SHA を更新して復元
set -euo pipefail

SCRIPT_PATH="${BASH_SOURCE[0]}"
REPO_ROOT="$(cd "$(dirname "$SCRIPT_PATH")/.." && pwd)"
SKILLS_DIR="$REPO_ROOT/.agents/skills"

FORCE=false
UPDATE=false

for arg in "$@"; do
  case "$arg" in
    --force) FORCE=true ;;
    --update) UPDATE=true ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: bash scripts/install-skills.sh [--force] [--update]" >&2
      exit 1
      ;;
  esac
done

if ! command -v gh >/dev/null 2>&1; then
  echo "gh CLI が見つかりません。GitHub CLI (v2.90.0 以上) をインストールしてください。" >&2
  exit 1
fi

if ! gh skill --help >/dev/null 2>&1; then
  echo "gh skill が利用できません。GitHub CLI を v2.90.0 以上へ更新してください。" >&2
  exit 1
fi

CLOUDFLARE_SKILLS_REV="632f781b4a1f889050af7dbf70e83375135ba1ad"
CLOUDFLARE_SKILLS=(
  cf-cli
  cloudflare
  cloudflare-email-service
  cloudflare-one
  nextjs-on-cloudflare
  turnstile-spin
  web-perf
  workers-best-practices
)

HONO_SKILLS_REV="e54ce51f6effaeb574ebd2629e89e086e14a2db3"
HONO_SKILLS=(
  hono
  hono-jsx
)

update_rev() {
  local var_name="$1"
  local repo="$2"
  local current_rev="$3"
  local latest_rev

  latest_rev="$(gh api "repos/$repo/commits/HEAD" --jq .sha)"
  if [ "$latest_rev" != "$current_rev" ]; then
    echo "Updating $repo: ${current_rev:0:7} -> ${latest_rev:0:7}"
    sed -i.bak -E "s|^${var_name}=\"[^\"]+\"|${var_name}=\"${latest_rev}\"|" "$SCRIPT_PATH"
    rm -f "${SCRIPT_PATH}.bak"
  else
    echo "$repo is already up to date (${current_rev:0:7})"
  fi
  printf -v "$var_name" '%s' "$latest_rev"
}

install_repo_skills() {
  local repo="$1"
  local rev="$2"
  shift 2
  local skill

  for skill in "$@"; do
    local skill_md="$SKILLS_DIR/$skill/SKILL.md"
    if [ "$FORCE" = false ] && [ -f "$skill_md" ] && grep -q "github-pinned: ${rev}" "$skill_md"; then
      echo "skip  $skill ($repo@${rev:0:7})"
      continue
    fi
    echo "sync  $skill ($repo@${rev:0:7})"
    gh skill install "$repo" "skills/$skill" --pin "$rev" --dir "$SKILLS_DIR" --force
  done
}

mkdir -p "$SKILLS_DIR"

if [ "$UPDATE" = true ]; then
  update_rev CLOUDFLARE_SKILLS_REV "cloudflare/skills" "$CLOUDFLARE_SKILLS_REV"
  update_rev HONO_SKILLS_REV "honojs/skills" "$HONO_SKILLS_REV"
fi

install_repo_skills "cloudflare/skills" "$CLOUDFLARE_SKILLS_REV" "${CLOUDFLARE_SKILLS[@]}"
install_repo_skills "honojs/skills" "$HONO_SKILLS_REV" "${HONO_SKILLS[@]}"
