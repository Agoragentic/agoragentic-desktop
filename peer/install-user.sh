#!/bin/sh
set -eu
umask 077
src=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
node_id=${1:?Supply the permitted desktop Tailscale node ID}
case "$node_id" in n*[!A-Za-z0-9]*|n|'') exit 2;; n*) :;; *) exit 2;; esac
test -x /usr/bin/node
test -x /usr/bin/tailscale
test -x "$src/prime-agent/agoragentic-pa-runner"
(cd "$src" && sha256sum -c SHA256SUMS)
dest="$HOME/.local/lib/agoragentic-desktop-peer"
state="$HOME/.local/share/agoragentic-desktop-peer"
units="$HOME/.config/systemd/user"
mkdir -p "$dest" "$state" "$units"
chmod 700 "$state"
node - "$state/pairing.json" "$node_id" <<'JS'
const fs=require("node:fs"), crypto=require("node:crypto");
const [file,peerNodeId]=process.argv.slice(2);
if (fs.existsSync(file)) {
  const saved=JSON.parse(fs.readFileSync(file,"utf8"));
  if(saved.peerNodeId!==peerNodeId) throw Error("This service is already paired to another node.");
} else {
  const temp=file+"."+crypto.randomUUID();
  try {
    fs.writeFileSync(temp, JSON.stringify({peerNodeId,port:47618,token:crypto.randomBytes(32).toString("base64url")}), {mode:0o600,flag:"wx"});
    fs.linkSync(temp,file);
  } finally {fs.rmSync(temp,{force:true});}
}
JS
release=$(sha256sum "$src/SHA256SUMS" | cut -c1-64)
stage=$(mktemp -d "$dest/.stage.XXXXXXXX")
trap 'rmdir "$stage" 2>/dev/null || :' EXIT
mkdir -p "$stage/prime-agent"
install -m 0644 "$src"/*.cjs "$src/PRIME-LICENSE" "$stage/"
install -m 0755 "$src/prime-agent/agoragentic-pa-runner" "$stage/prime-agent/"
if test -d "$dest/$release"; then
  (cd "$dest/$release" && sha256sum -c "$src/SHA256SUMS" --ignore-missing)
  rm -f "$stage"/*.cjs "$stage/PRIME-LICENSE" "$stage/prime-agent/agoragentic-pa-runner"
  rmdir "$stage/prime-agent"
else
  mv -T "$stage" "$dest/$release"
fi
ln -s "$release" "$dest/link.$$"
mv -Tf "$dest/link.$$" "$dest/current"
install -m 0644 "$src/agoragentic-desktop-peer.service" "$units/agoragentic-desktop-peer.service"
systemctl --user daemon-reload
systemctl --user enable agoragentic-desktop-peer.service
systemctl --user restart agoragentic-desktop-peer.service
