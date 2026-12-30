#!/usr/bin/env bash
# 外部リポジトリ由来の Agent Skills を `gh skill` で `.agents/skills/` に復元・更新する。
#
#   bash scripts/install-skills.sh           # 未導入のスキルを最新版で復元
#   bash scripts/install-skills.sh --update  # 未導入を復元し、導入済みスキルも最新版へ更新
#   bash scripts/install-skills.sh --force   # 導入済みも含めて強制再取得
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SKILLS_DIR="$REPO_ROOT/.agents/skills"

FORCE=false
UPDATE=false

for arg in "$@"; do
  case "$arg" in
    --force) FORCE=true ;;
    --update) UPDATE=true ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: bash scripts/install-skills.sh [--update] [--force]" >&2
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

HONO_SKILLS=(
  hono
  hono-jsx
)

install_repo_skills() {
  local repo="$1"
  shift
  local skill

  for skill in "$@"; do
    local skill_md="$SKILLS_DIR/$skill/SKILL.md"
    if [ "$FORCE" = false ] && [ -f "$skill_md" ] && grep -q "github-repo:" "$skill_md"; then
      echo "skip  $skill ($repo)"
      continue
    fi
    echo "sync  $skill ($repo)"
    gh skill install "$repo" "skills/$skill" --dir "$SKILLS_DIR" --force
  done
}

mkdir -p "$SKILLS_DIR"

install_repo_skills "cloudflare/skills" "${CLOUDFLARE_SKILLS[@]}"
install_repo_skills "honojs/skills" "${HONO_SKILLS[@]}"

if [ "$UPDATE" = true ]; then
  gh skill update --dir "$SKILLS_DIR" --all "${CLOUDFLARE_SKILLS[@]}" "${HONO_SKILLS[@]}"
fi
