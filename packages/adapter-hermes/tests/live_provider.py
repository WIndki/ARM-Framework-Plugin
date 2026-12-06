from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from arm_memory_provider import MemoryProvider

provider = MemoryProvider()
provider.initialize("s1", agent_workspace=sys.argv[1], hermes_home=sys.argv[2])
assert provider.get_tool_schemas() == []
assert provider.prefetch("query") == ""
provider.sync_turn("user", "assistant", session_id="s1")
provider.on_session_switch("s2", parent_session_id="s1")
provider.sync_turn("user", "assistant", turn_author={"id": "user"})
provider.shutdown()
