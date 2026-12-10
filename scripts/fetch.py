# Runs on the Mac that holds the Safari session, fed through `ssh <host> python - <command>`.
# Read only: it lists past orders and reads receipts; it never orders, pays or touches a cart.
# The session cookie stays on the Mac: it is read from Safari's cookie jar into memory and never printed.
#
#   python - orders <since YYYY-MM-DD>   order list, newest first, back to since
#   python - receipt <uuid> [<uuid> ...] receipts as Uber returns them
#
# stdout: one JSON object. Errors: {"error": "<code>", "detail": "..."} and exit 1.
import json, os, struct, sys, time, urllib.error, urllib.request

JAR = os.path.expanduser("~/Library/Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies")
HOST = "www.ubereats.com"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 "
      "(KHTML, like Gecko) Version/26.5 Safari/605.1.15")


def out(obj, code=0):
    print(json.dumps(obj, ensure_ascii=False))
    sys.exit(code)


def cookies():
    try:
        data = open(JAR, "rb").read()
    except OSError as e:
        out({"error": "no-jar", "detail": type(e).__name__}, 1)
    if data[:4] != b"cook":
        out({"error": "no-jar", "detail": "format"}, 1)
    n = struct.unpack(">I", data[4:8])[0]
    sizes = [struct.unpack(">I", data[8 + i * 4:12 + i * 4])[0] for i in range(n)]
    pos, jar = 8 + n * 4, {}
    for size in sizes:
        page, pos = data[pos:pos + size], pos + size
        count = struct.unpack("<I", page[4:8])[0]
        for k in range(count):
            off = struct.unpack("<I", page[8 + k * 4:12 + k * 4])[0]
            c = page[off:]
            uo, no, _, vo = (struct.unpack("<I", c[i:i + 4])[0] for i in (16, 20, 24, 28))

            def s(o):
                return c[o:c.index(b"\x00", o)].decode("utf-8", "replace")

            domain = s(uo).lstrip(".")
            if (HOST == domain or HOST.endswith("." + domain)) and s(no) not in jar:
                jar[s(no)] = s(vo)
    return "; ".join(f"{k}={v}" for k, v in jar.items())


def api(cookie, name, payload):
    req = urllib.request.Request(
        f"https://{HOST}/_p/api/{name}?localeCode=tw", data=json.dumps(payload).encode(), method="POST",
        headers={"content-type": "application/json", "x-csrf-token": "x", "accept": "*/*",
                 "accept-language": "zh-TW,zh;q=0.9,en;q=0.8", "origin": f"https://{HOST}",
                 "referer": f"https://{HOST}/tw/orders", "user-agent": UA, "cookie": cookie,
                 "x-requested-with": "XMLHttpRequest"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            body = json.loads(r.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        out({"error": "challenge" if e.code == 403 else "http", "detail": str(e.code)}, 1)
    except (urllib.error.URLError, TimeoutError) as e:
        out({"error": "network", "detail": type(e).__name__}, 1)
    except json.JSONDecodeError:
        out({"error": "not-json", "detail": name}, 1)
    if body.get("status") == "failure":
        msg = str((body.get("data") or {}).get("message", ""))
        out({"error": "signed-out" if "user uuid" in msg else "api", "detail": msg[:200]}, 1)
    return body.get("data") or {}


def orders(cookie, since):
    found, cursor = [], None
    for _ in range(50):
        d = api(cookie, "getPastOrdersV1", {} if cursor is None else {"lastWorkflowUUID": cursor})
        uuids = d.get("orderUuids") or []
        for u in uuids:
            found.append({"uuid": u, "order": (d.get("ordersMap") or {}).get(u)})
        if not uuids or not (d.get("meta") or {}).get("hasMore"):
            break
        oldest = min(((o["order"] or {}).get("baseEaterOrder", {}).get("completedAt") or "9") for o in found[-len(uuids):])
        if oldest[:10] < since:
            break
        cursor = uuids[-1]
        time.sleep(0.4)
    return {"orders": found}


def receipts(cookie, uuids):
    got = {}
    for u in uuids:
        d = api(cookie, "getReceiptByWorkflowUuidV1", {"contentType": "JSON", "workflowUuid": u, "timestamp": None})
        try:
            got[u] = json.loads(d["receiptData"])
        except (KeyError, TypeError, json.JSONDecodeError):
            got[u] = None
        time.sleep(0.4)
    return {"receipts": got}


if __name__ == "__main__":
    args = sys.argv[1:]
    if not args or args[0] not in ("orders", "receipt"):
        out({"error": "usage", "detail": "orders <since> | receipt <uuid>..."}, 1)
    jar = cookies()
    if args[0] == "orders":
        out(orders(jar, args[1] if len(args) > 1 else "0000"))
    out(receipts(jar, args[1:]))
