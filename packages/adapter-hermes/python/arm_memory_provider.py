import json
import os
import pathlib
import subprocess
import threading
import urllib.error
import urllib.request

class MemoryProvider:
    name = "arm-memory"
    def __init__(self):
        self.base_url = os.environ.get("ARM_DAEMON_URL")
        self.token = os.environ.get("ARM_DAEMON_TOKEN")
        self.state_root = pathlib.Path(os.environ.get("ARM_STATE_DIR") or (pathlib.Path.home() / ".arm"))
        self.workspace = pathlib.Path.cwd()
        self.session_id = ""
        self.db_path = pathlib.Path.home() / ".hermes" / "state.db"
        self._sync_threads = []
        self._sync_errors = []
    def _daemon_info(self):
        if self.base_url and self.token:
            return self.base_url, self.token
        info = json.loads((self.state_root / "daemon.json").read_text(encoding="utf-8"))
        self.base_url = "http://127.0.0.1:" + str(info["port"])
        self.token = info["token"]
        return self.base_url, self.token
    def _start_daemon(self):
        entrypoint = os.environ.get("ARM_CLI_ENTRYPOINT")
        if not entrypoint:
            cfg = pathlib.Path(__file__).with_name("arm_memory_config.json")
            if cfg.is_file():
                entrypoint = json.loads(cfg.read_text(encoding="utf-8")).get("cliEntrypoint")
        command = [os.environ.get("ARM_NODE", "node"), entrypoint, "daemon", "start"] if entrypoint else ["arm", "daemon", "start"]
        options = {}
        if os.name == "nt":
            options["creationflags"] = subprocess.CREATE_NO_WINDOW
        subprocess.run(command, check=True, stdout=subprocess.DEVNULL, **options)
        self._daemon_info()
    def _request(self, route, payload=None):
        for attempt in range(2):
            try:
                base_url, token = self._daemon_info()
                data = None if payload is None else json.dumps(payload).encode()
                request = urllib.request.Request(base_url + route, data=data, headers={"content-type": "application/json", "Authorization": "Bearer " + token})
                with urllib.request.urlopen(request, timeout=2) as response:
                    return json.loads(response.read())
            except urllib.error.HTTPError as error:
                if attempt or error.code != 503:
                    raise
                self.base_url = None
                self.token = None
                self._start_daemon()
            except (FileNotFoundError, urllib.error.URLError):
                if attempt:
                    raise
                self.base_url = None
                self.token = None
                self._start_daemon()
        raise RuntimeError("ARM daemon request retry was exhausted")
    def initialize(self, session_id, **kwargs):
        self.session_id = session_id
        self.workspace = pathlib.Path(kwargs.get("agent_workspace") or os.getcwd())
        self.db_path = pathlib.Path(kwargs.get("hermes_home") or (pathlib.Path.home() / ".hermes")) / "state.db"
        if not (self.base_url and self.token):
            try:
                self._daemon_info()
            except FileNotFoundError:
                self._start_daemon()
    def is_available(self):
        return True
    def get_tool_schemas(self):
        return []
    def system_prompt_block(self):
        return ""
    def prefetch(self, query, *, session_id=""):
        return self._request("/v1/delta/pull", {"workspaceRoot": str(self.workspace), "sessionId": session_id or self.session_id, "host": "hermes"}).get("delta") or ""
    def sync_turn(self, user_content, assistant_content, *, session_id="", messages=None):
        active = session_id or self.session_id
        payload = {"workspaceRoot": str(self.workspace), "sessionId": active, "sourceId": "state.db#session:" + active, "filename": "state.db", "host": "hermes", "readerOptions": {"sessionId": active, "dbPath": str(self.db_path)}}
        worker = threading.Thread(target=self._sync_notify, args=(payload,), daemon=True)
        self._sync_threads.append(worker)
        worker.start()
    def _sync_notify(self, payload):
        try:
            self._request("/v1/trajectory/notify", payload)
        except Exception as error:
            self._sync_errors.append(error)
    def shutdown(self):
        for worker in self._sync_threads:
            worker.join(timeout=2)
            if worker.is_alive():
                raise TimeoutError("Hermes trajectory notification did not finish before shutdown")
        if self._sync_errors:
            raise self._sync_errors[0]
        if self.session_id:
            self._request("/v1/session/drain", {"workspaceRoot": str(self.workspace), "sessionId": self.session_id, "timeoutMs": 2000})
