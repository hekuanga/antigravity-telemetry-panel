#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="${1:-$HOME/.gemini/config/plugins/telemetry-panel}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_PATH="$REPO_ROOT/server.py"
HOOK_PATH="$REPO_ROOT/hooks/telemetry_hook.py"

check_py() {
  local cmd="$1"
  command -v "$cmd" >/dev/null 2>&1 || return 1
  "$cmd" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)' >/dev/null 2>&1
}

PY_CMD=""
if check_py python3; then
  PY_CMD="python3"
elif check_py python; then
  PY_CMD="python"
else
  echo "错误：未检测到 Python 3.9+，请先安装 Python 后再运行本脚本。" >&2
  exit 1
fi

if [[ ! -f "$SERVER_PATH" ]]; then
  echo "错误：未找到 $SERVER_PATH，请在仓库根目录执行 install.sh。" >&2
  exit 1
fi

if [[ -d "$TARGET_DIR" ]] && [[ "$(cd "$TARGET_DIR" && pwd)" == "$REPO_ROOT" ]]; then
  echo "检测到当前仓库目录就是目标插件目录: $TARGET_DIR"
  echo "为避免覆写受 Git 追踪的 plugin.json / mcp_config.json / hooks.json，已跳过写入。"
  echo "当前检测到的 Python 命令: $PY_CMD（如与 mcp_config.json / hooks.json 中的 python 不一致，请按需手动修改。）"
  echo "下一步: 在 Antigravity 设置 -> MCP Servers 中刷新 telemetry-panel_monitor（或重启客户端），然后在右侧栏 + 菜单或左侧 Plugins 打开「用量监控」。"
  exit 0
fi

mkdir -p "$TARGET_DIR"

cat > "$TARGET_DIR/plugin.json" <<EOF
{
  "name": "telemetry-panel",
  "description": "实时展示反重力会话的轮次步数、延迟、Token 速率、本次/会话缓存命中率、上下文占用量与人民币费用估算。"
}
EOF

cat > "$TARGET_DIR/mcp_config.json" <<EOF
{
  "mcpServers": {
    "monitor": {
      "command": "$PY_CMD",
      "args": ["$SERVER_PATH"]
    }
  }
}
EOF

cat > "$TARGET_DIR/hooks.json" <<EOF
{
  "telemetry-timer": {
    "enabled": true,
    "PreInvocation": [
      {
        "type": "command",
        "command": "$PY_CMD \"$HOOK_PATH\"",
        "timeout": 5
      }
    ],
    "PostInvocation": [
      {
        "type": "command",
        "command": "$PY_CMD \"$HOOK_PATH\"",
        "timeout": 5
      }
    ]
  }
}
EOF

echo "已安装 telemetry-panel 插件挂载配置到: $TARGET_DIR"
echo "Python 命令: $PY_CMD"
echo "源码指向: $REPO_ROOT"
echo "下一步: 在 Antigravity 设置 -> MCP Servers 中刷新 telemetry-panel_monitor（或重启客户端），然后在右侧栏 + 菜单或左侧 Plugins 打开「用量监控」。"
