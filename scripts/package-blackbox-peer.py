"""Build the Linux desktop peer bundle from the tracked sources and a Linux Prime runner."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import tarfile

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("runner", type=Path)
args = parser.parse_args()
binary = args.runner.read_bytes()
if binary[:6] != b"\x7fELF\x02\x01" or int.from_bytes(binary[18:20], "little") != 62:
    parser.error("Build prime-agent-loop/runner for x86_64 Linux first.")
version = json.loads((root / "package.json").read_text())["version"]
files = {
    "prime-agent/agoragentic-pa-runner": binary,
    "blackbox-peer.cjs": (root / "peer/blackbox-peer.cjs").read_bytes(),
    "step-queue.cjs": (root / "peer/step-queue.cjs").read_bytes(),
    "tailnet-companion.cjs": (root / "src/tailnet-companion.cjs").read_bytes(),
    "prime-agent.cjs": (root / "src/prime-agent.cjs").read_bytes(),
    "agoragentic-desktop-peer.service": (root / "peer/agoragentic-desktop-peer.service").read_bytes(),
    "install-user.sh": (root / "peer/install-user.sh").read_bytes().replace(b"\r\n", b"\n"),
    "PRIME-LICENSE": (root / "prime-sidecar/LICENSE").read_bytes(),
}
files["SHA256SUMS"] = "".join(f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in files.items()).encode()
target = root / "release" / f"Agoragentic-Blackbox-Prime-Peer-{version}-linux-x64.tar.gz"
target.parent.mkdir(exist_ok=True)
with tarfile.open(target, "w:gz") as archive:
    for name, data in files.items():
        info = tarfile.TarInfo(name)
        info.size = len(data)
        info.mode = 0o755 if name == "install-user.sh" or name.startswith("prime-agent/") else 0o644
        archive.addfile(info, io.BytesIO(data))
print(target)
