# The name of the action is the first argument. Its parameters are in environment variables starting with ARG_, and
# also in the JSON on standard input.
set -eu
api() { curl -fsS -H "authorization: Bearer $TOKEN" "$@"; }
case $1 in
  show) api --get --data-urlencode "id=$ARG_ID" "https://$API_ADDR/orders" ;;
  close) api --data-urlencode "id=$ARG_ID" --data-urlencode "reason=$ARG_REASON" "https://$API_ADDR/orders/close" ;;
esac
