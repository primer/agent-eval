# Starts the host registry proxy when AGENT_EVAL_PACKAGE_SOURCE=cfs.
# Sourced by script/run-*.sh after repository_root is set.
# Scenarios read AGENT_EVAL_NPM_REGISTRY into the NPM_REGISTRY image build arg.

package_source="${AGENT_EVAL_PACKAGE_SOURCE:-public}"
if [[ "$package_source" != "public" && "$package_source" != "cfs" ]]; then
  echo "AGENT_EVAL_PACKAGE_SOURCE must be one of: public, cfs" >&2
  exit 1
fi

registry_proxy_pid=""
registry_proxy_lock=""
package_command_pid=""

stop_registry_proxy() {
  if [[ -n "$registry_proxy_pid" ]]; then
    local pid="$registry_proxy_pid"
    registry_proxy_pid=""
    # The proxy runs in its own process group; signal gh, npm, node, and verdaccio together
    kill -TERM -- "-$pid" 2>/dev/null || true
    local attempt
    for attempt in {1..50}; do
      if ! kill -0 -- "-$pid" 2>/dev/null; then
        break
      fi
      sleep 0.2
    done
    kill -KILL -- "-$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  if [[ -n "$registry_proxy_lock" ]]; then
    rm -f "$registry_proxy_lock/ready"
    rmdir "$registry_proxy_lock" 2>/dev/null || true
    registry_proxy_lock=""
  fi
}

terminate_package_command() {
  local signal="$1"
  local status="$2"
  trap '' INT TERM
  if [[ -n "$package_command_pid" ]]; then
    kill -s "$signal" "$package_command_pid" 2>/dev/null || true
    wait "$package_command_pid" 2>/dev/null || true
    package_command_pid=""
  fi
  exit "$status"
}

run_package_command() {
  if [[ "$package_source" != "cfs" ]]; then
    "$@"
    return
  fi
  set -m
  "$@" &
  package_command_pid=$!
  set +m
  local status=0
  wait "$package_command_pid" || status=$?
  package_command_pid=""
  return "$status"
}

# Exports AGENT_EVAL_NPM_REGISTRY for agent-eval commands that create sandboxes.
# With the public source, a caller-provided AGENT_EVAL_NPM_REGISTRY passes through unchanged.
configure_package_source() {
  if [[ "$package_source" != "cfs" ]]; then
    return
  fi

  local port="${REGISTRY_PROXY_PORT:-4873}"
  if [[ ! "$port" =~ ^[1-9][0-9]{0,4}$ ]] || ((port > 65535)); then
    echo "REGISTRY_PROXY_PORT must be an integer from 1 to 65535" >&2
    exit 1
  fi
  # Binding beyond loopback exposes the CFS-authenticated proxy; registry-proxy.ts parses this value
  local listen_host="${REGISTRY_PROXY_LISTEN_HOST-127.0.0.1}"
  local ping_host="$listen_host"
  local sandbox_host="$listen_host"
  case "$listen_host" in
    127.0.0.1 | localhost | ::1 | 0.0.0.0)
      # Docker Desktop forwards host.docker.internal to host loopback
      ping_host="127.0.0.1"
      sandbox_host="host.docker.internal"
      if [[ "$listen_host" == "::1" ]]; then
        listen_host="127.0.0.1"
      fi
      ;;
    *:*)
      ping_host="[$listen_host]"
      sandbox_host="[$listen_host]"
      ;;
  esac
  local ping_url="http://$ping_host:$port/-/ping"
  local proxy_directory="$repository_root/.registry-proxy"
  local lock_path="$proxy_directory/ports/$port.lock"
  mkdir -p "$proxy_directory/ports"
  if ! mkdir "$lock_path" 2>/dev/null; then
    echo "A registry proxy is already starting or running on port $port ($lock_path)" >&2
    exit 1
  fi
  registry_proxy_lock="$lock_path"
  trap stop_registry_proxy EXIT
  trap 'terminate_package_command INT 130' INT
  trap 'terminate_package_command TERM 143' TERM

  if curl --silent --fail --max-time 2 "$ping_url" >/dev/null 2>&1; then
    echo "A registry already listens on port $port; stop it or set REGISTRY_PROXY_PORT" >&2
    exit 1
  fi

  local log_path="$proxy_directory/$port/proxy.log"
  mkdir -p "$(dirname "$log_path")"

  # Job control gives the proxy its own process group, so terminal signals reach only agent-eval
  set -m
  REGISTRY_PROXY_SCRIPT="$repository_root/script/registry-proxy.ts" \
    REGISTRY_PROXY_LISTEN_HOST="$listen_host" REGISTRY_PROXY_PORT="$port" REGISTRY_PROXY_READY_FILE="$lock_path/ready" \
    gh cfs -- npm exec --yes --package=verdaccio@7.1.2 \
    -c 'node "$REGISTRY_PROXY_SCRIPT"' >"$log_path" 2>&1 &
  registry_proxy_pid=$!
  set +m

  local attempt
  for attempt in {1..60}; do
    if ! kill -0 "$registry_proxy_pid" 2>/dev/null; then
      echo "Registry proxy exited before it was ready. Log tail ($log_path):" >&2
      tail -n 20 "$log_path" >&2
      exit 1
    fi
    if [[ -f "$lock_path/ready" ]] && curl --silent --fail --max-time 2 "$ping_url" >/dev/null 2>&1; then
      export AGENT_EVAL_NPM_REGISTRY="http://$sandbox_host:$port/"
      echo "Registry proxy is ready on port $port (log: $log_path)" >&2
      return
    fi
    sleep 1
  done

  echo "Registry proxy did not become ready in 60 seconds. Log tail ($log_path):" >&2
  tail -n 20 "$log_path" >&2
  exit 1
}
