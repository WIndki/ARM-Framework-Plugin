from concurrent.futures import Future, ThreadPoolExecutor
from contextvars import copy_context
from http.client import RemoteDisconnected
import json
import os
import pathlib
import shutil
import socket
import subprocess
import threading
import urllib.error
import urllib.request

try:
    from agent.memory_provider import MemoryProvider as _BaseMemoryProvider
except ImportError:
    _BaseMemoryProvider = object

# Python 3.9 的 socket.timeout 仍是单独的异常类型。
REQUEST_TIMEOUT_ERRORS = (TimeoutError, socket.timeout)
DAEMON_CONNECTION_ERRORS = (
    FileNotFoundError, UnicodeDecodeError, json.JSONDecodeError, KeyError, urllib.error.URLError,
    *REQUEST_TIMEOUT_ERRORS, ConnectionResetError, ConnectionAbortedError, BrokenPipeError,
    RemoteDisconnected,
)


def windows_batch_invocation(command, env):
    if any(any(char in value for char in '"\r\n\0') for value in command):
        raise ValueError("Windows batch arguments cannot contain quotes, line breaks, or NUL")
    shell = os.environ.get("ComSpec") or env.get("COMSPEC") or shutil.which("cmd.exe")
    if not shell:
        raise FileNotFoundError("cmd.exe was not found on PATH")
    arguments = []
    for index, value in enumerate(command):
        name = f"ARM_BATCH_ARGUMENT_{index}"
        env[name] = value
        arguments.append(f'"%{name}%"')
    return shell, f'"{shell}" /d /v:off /s /c "{" ".join(arguments)}"'


class ArmMemoryProvider(_BaseMemoryProvider):
    @property
    def name(self) -> str:
        return "arm-memory"

    def __init__(self):
        self.base_url = os.environ.get("ARM_DAEMON_URL")
        self.token = os.environ.get("ARM_DAEMON_TOKEN")
        self.state_root = pathlib.Path(os.environ.get("ARM_STATE_DIR") or (pathlib.Path.home() / ".arm"))
        self.workspace = pathlib.Path.cwd()
        self.session_id = ""
        self.db_path = pathlib.Path.home() / ".hermes" / "state.db"
        self._lock = threading.Lock()
        self._requests = threading.Lock()
        self._daemon_gen = 0
        self._restart_gen = 0
        self._recovery = None
        self._executor = None
        self._sync_errors = {}
        self._sessions = set()
        self._closed = False
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    def _daemon_info(self):
        if self.base_url and self.token:
            return self.base_url, self.token
        info = json.loads((self.state_root / "daemon.json").read_text(encoding="utf-8"))
        if not isinstance(info, dict):
            raise KeyError("Invalid daemon connection metadata")
        port, token = info["port"], info["token"]
        if type(port) is not int or not 0 < port <= 65535 or not isinstance(token, str) or not token:
            raise KeyError("Invalid daemon connection metadata")
        self.base_url, self.token = "http://127.0.0.1:" + str(port), token
        return self.base_url, self.token
    def _start_daemon(self):
        entrypoint = os.environ.get("ARM_CLI_ENTRYPOINT")
        if not entrypoint:
            cfg = pathlib.Path(__file__).with_name("arm_memory_config.json")
            if cfg.is_file():
                entrypoint = json.loads(cfg.read_text(encoding="utf-8")).get("cliEntrypoint")
        if entrypoint:
            command = [os.environ.get("ARM_NODE", "node"), entrypoint, "daemon", "start"]
        else:
            executable = (
                shutil.which("arm.cmd") or shutil.which("arm.exe") or shutil.which("arm")
                if os.name == "nt" else shutil.which("arm")
            )
            if not executable:
                raise FileNotFoundError("ARM CLI executable was not found on PATH")
            if os.name == "nt" and pathlib.Path(executable).suffix.lower() not in (".cmd", ".bat", ".exe", ".com"):
                raise FileNotFoundError("ARM CLI requires a Windows executable or batch launcher")
            command = [executable, "daemon", "start"]
        options = {}
        if os.name == "nt":
            options["creationflags"] = subprocess.CREATE_NO_WINDOW
            if pathlib.Path(command[0]).suffix.lower() in (".cmd", ".bat"):
                env = os.environ.copy()
                shell, command = windows_batch_invocation(command, env)
                options.update(executable=shell, env=env)
        env = options.setdefault("env", os.environ.copy())
        env["ARM_STATE_DIR"] = str(self.state_root)
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL, timeout=15, **options)
    def _recover_daemon(self, generation, restart):
        with self._requests:
            if generation != self._daemon_gen:
                return self._restart_gen > generation
            recovery = self._recovery
            recover = recovery is None
            if recover:
                if not restart:
                    previous = (self.base_url, self.token)
                    self.base_url = self.token = None
                    try:
                        self._daemon_info()
                    except (FileNotFoundError, UnicodeDecodeError, json.JSONDecodeError, KeyError):
                        pass
                    else:
                        if (self.base_url, self.token) != previous:
                            self._daemon_gen += 1
                            return False
                recovery = self._recovery = Future()
        if not recover:
            recovery.result()
            return True

        # 启动期间仍允许其他请求尝试使用当前连接。
        try:
            self._start_daemon()
            with self._requests:
                self.base_url = self.token = None
                self._daemon_info()
                self._daemon_gen += 1
                self._restart_gen = self._daemon_gen
                self._recovery = None
        except BaseException as error:
            with self._requests:
                self._recovery = None
            recovery.set_exception(error)
            raise
        recovery.set_result(None)
        return True

    def _request(self, route, payload=None):
        drain = route == "/v1/session/drain"
        timeout = max(5.0, float(payload["timeoutMs"]) / 1000.0 + 2.0) if drain else 15.0
        data = None if payload is None else json.dumps(payload).encode()
        reloaded_401 = False
        restarted = False
        while True:
            try:
                with self._requests:
                    generation = self._daemon_gen
                    base_url, token = self._daemon_info()
                request = urllib.request.Request(base_url + route, data=data, headers={"content-type": "application/json", "Authorization": "Bearer " + token})
                with self._opener.open(request, timeout=timeout) as response:
                    return json.loads(response.read())
            except urllib.error.HTTPError as error:
                error.close()
                if restarted or error.code not in (401, 503):
                    raise
                if error.code == 401:
                    if reloaded_401:
                        raise
                    reloaded_401 = True
                    restarted = self._recover_daemon(generation, restart=False)
                    continue
            except DAEMON_CONNECTION_ERRORS as error:
                timed_out = isinstance(error, REQUEST_TIMEOUT_ERRORS) or isinstance(getattr(error, "reason", None), REQUEST_TIMEOUT_ERRORS)
                if restarted or timed_out:
                    raise
            if self._recover_daemon(generation, restart=True) or reloaded_401:
                restarted = True
            else:
                reloaded_401 = True
    def initialize(self, session_id, **kwargs):
        with self._lock:
            if self._closed:
                raise RuntimeError("ARM memory provider is closed")
            self.session_id = session_id
            self.workspace = pathlib.Path(kwargs.get("agent_workspace") or os.getcwd())
            self._sessions.add((str(self.workspace), session_id))
            self.db_path = pathlib.Path(kwargs.get("hermes_home") or os.environ.get("HERMES_HOME") or (pathlib.Path.home() / ".hermes")) / "state.db"
        self._request("/health")
    def is_available(self):
        return True
    def get_tool_schemas(self):
        return []
    def system_prompt_block(self):
        return ""
    def prefetch(self, query, *, session_id=""):
        with self._lock:
            if self._closed:
                raise RuntimeError("ARM memory provider is closed")
            payload = {"workspaceRoot": str(self.workspace), "sessionId": session_id or self.session_id, "host": "hermes"}
        return self._request("/v1/delta/pull", payload).get("delta") or ""
    def on_session_switch(self, new_session_id, *, parent_session_id="", reset=False, rewound=False, **kwargs):
        with self._lock:
            if self._closed:
                raise RuntimeError("ARM memory provider is closed")
            self.session_id = new_session_id
            self._sessions.add((str(self.workspace), new_session_id))

    def sync_turn(self, user_content, assistant_content, *, session_id="", messages=None, turn_author=None, **kwargs):
        with self._lock:
            if self._closed:
                raise RuntimeError("ARM memory provider is closed")
            active = session_id or self.session_id
            self._sessions.add((str(self.workspace), active))
            payload = {"workspaceRoot": str(self.workspace), "sessionId": active, "sourceId": "state.db#session:" + active, "filename": "state.db", "host": "hermes", "readerOptions": {"sessionId": active, "dbPath": str(self.db_path)}}
            if self._executor is None:
                self._executor = ThreadPoolExecutor(max_workers=1)
            self._executor.submit(copy_context().run, self._sync_notify, payload)
    def _sync_notify(self, payload):
        key = (payload["workspaceRoot"], payload["sessionId"])
        try:
            self._request("/v1/trajectory/notify", payload)
        except Exception as error:
            with self._lock:
                self._sync_errors.setdefault(key, error)
        else:
            with self._lock:
                self._sync_errors.pop(key, None)
    def shutdown(self):
        with self._lock:
            if self._closed:
                return
            self._closed = True
            sessions = sorted(self._sessions)
        if self._executor is not None:
            self._executor.shutdown(wait=True)
        failures = list(self._sync_errors.values())
        for workspace, session_id in sessions:
            if not session_id:
                continue
            try:
                self._request("/v1/session/drain", {"workspaceRoot": workspace, "sessionId": session_id, "timeoutMs": 2000})
            except Exception as error:
                failures.append(error)
        if len(failures) == 1:
            raise failures[0]
        if failures:
            summary = "; ".join(f"{type(error).__name__}: {error}" for error in failures)
            raise RuntimeError(f"ARM session shutdown failed: {summary}") from failures[0]


MemoryProvider = ArmMemoryProvider


def register(ctx):
    ctx.register_memory_provider(ArmMemoryProvider())
