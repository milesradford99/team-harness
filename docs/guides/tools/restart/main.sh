# The commands that can run are fixed here, and the service can only be one of those listed in tool.json.
# known_hosts is next to this file and contains the output of: ssh-keyscan -p 22 staging-1.corp | sed 's/^[^ ]*/staging-1.corp/'
set -eu
umask 077
printf '%s\n' "$SSH_KEY" > "$TMPDIR/key"
on_host() {
  ssh -F /dev/null -i "$TMPDIR/key" -p "$HOST_PORT" -l "$SSH_USER" -o BatchMode=yes \
    -o StrictHostKeyChecking=yes -o UserKnownHostsFile=known_hosts -o HostKeyAlias="${HOST_ADDR%:*}" "$HOST_HOST" "$1"
}
case $1 in
  status) on_host "systemctl status --lines=50 --no-pager $ARG_SERVICE" ;;
  restart) on_host "sudo systemctl restart $ARG_SERVICE" ;;
esac
