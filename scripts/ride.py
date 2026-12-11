# Runs on the Mac that holds the Safari session, fed through
# `ssh <host> uv run --with playwright python - <base64 JSON>`.
# Read only: it asks Uber's web app for fares; it never requests, reserves or pays for a ride.
# The session cookie stays on the Mac: it is read from Safari's cookie jar into a headless
# Chrome context in memory and never printed or written.
#
#   argument: base64 of {"from": {"lat", "lng"}, "to": {"lat", "lng"}, "times": ["YYYY-MM-DDTHH:MM", ...]}
#   stdout:   {"quotes": [{"at": "now" | time, "body": <Uber's GraphQL reply>}]}
#   errors:   {"error": "<code>", "detail": "..."} and exit 1
#
# Uber's auth page sits behind a bot check that plain HTTP clients fail, so the session
# is exchanged in a real browser; the fare queries then run inside that page.
import base64, json, os, struct, sys, time

JAR = os.path.expanduser("~/Library/Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies")
QUERY = """query Products($destinations: [InputCoordinate!]!, $includeRecommended: Boolean = false, $isHcv: Boolean,
 $payment: InputPayment, $pickup: InputCoordinate!, $pickupFormattedTime: String, $targetProductType: EnumRVWebCommonTargetProductType) {
  products(destinations: $destinations, includeRecommended: $includeRecommended, isHcv: $isHcv, payment: $payment,
   pickup: $pickup, pickupFormattedTime: $pickupFormattedTime, targetProductType: $targetProductType) {
    productsUnavailableMessage
    tiers { title products { displayName description estimatedTripTime etaInMin isAvailable reserveEnabled currencyCode
      fares { capacity fare fareAmountE5 meta } } }
  }
}"""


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
    pos, found = 8 + n * 4, []
    for size in sizes:
        page, pos = data[pos:pos + size], pos + size
        for k in range(struct.unpack("<I", page[4:8])[0]):
            off = struct.unpack("<I", page[8 + k * 4:12 + k * 4])[0]
            c = page[off:]
            flags = struct.unpack("<I", c[8:12])[0]
            uo, no, po, vo = (struct.unpack("<I", c[i:i + 4])[0] for i in (16, 20, 24, 28))

            def s(o):
                return c[o:c.index(b"\x00", o)].decode("utf-8", "replace")

            domain = s(uo)
            if domain.lstrip(".") == "uber.com" or domain.endswith(".uber.com"):
                found.append({"name": s(no), "value": s(vo), "domain": domain, "path": s(po) or "/",
                              "secure": bool(flags & 1), "httpOnly": bool(flags & 4)})
    return found


def main():
    try:
        args = json.loads(base64.b64decode(sys.argv[1]))
        pickup = {"latitude": float(args["from"]["lat"]), "longitude": float(args["from"]["lng"])}
        drop = {"latitude": float(args["to"]["lat"]), "longitude": float(args["to"]["lng"])}
        times = [str(t) for t in args.get("times") or []]
    except (IndexError, KeyError, TypeError, ValueError) as e:
        out({"error": "usage", "detail": type(e).__name__}, 1)
    jar = cookies()
    if not any(c["name"] == "sid" for c in jar):
        out({"error": "signed-out", "detail": "no Uber session in Safari"}, 1)
    try:
        from playwright.sync_api import Error as PlaywrightError, sync_playwright
    except ImportError:
        out({"error": "no-playwright", "detail": ""}, 1)
    base = {"includeRecommended": False, "destinations": [drop], "isHcv": False, "payment": {"uberCashToggleOn": True}, "pickup": pickup}
    runs = [("now", base)] + [(t, {**base, "pickupFormattedTime": t, "targetProductType": "RESERVE"}) for t in times]
    with sync_playwright() as p:
        try:
            browser = p.chromium.launch(channel="chrome", headless=True, args=["--disable-blink-features=AutomationControlled"])
        except PlaywrightError as e:
            out({"error": "no-chrome", "detail": str(e).splitlines()[0][:200]}, 1)
        try:
            # The bot check turns away a user agent that says HeadlessChrome.
            major = browser.version.split(".")[0]
            ctx = browser.new_context(locale="zh-TW", timezone_id="Asia/Taipei", user_agent=(
                f"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{major}.0.0.0 Safari/537.36"))
            ctx.add_cookies(jar)
            page = ctx.new_page()
            page.goto("https://m.uber.com/go/home", wait_until="domcontentloaded", timeout=60000)
            for _ in range(60):
                if page.url.startswith("https://m.uber.com/go"):
                    break
                time.sleep(1)
            else:
                code = "challenge" if "auth.uber.com" in page.url and "Cloudflare" in page.content() else "signed-out"
                out({"error": code, "detail": page.url.split("?")[0]}, 1)
            quotes = []
            for at, variables in runs:
                r = page.evaluate("""async ([q, v]) => {
                    const r = await fetch('/go/graphql', {method: 'POST', body: JSON.stringify({operationName: 'Products', variables: v, query: q}),
                      headers: {'content-type': 'application/json', 'x-csrf-token': 'x', 'x-uber-client-name': 'web-plan'}});
                    return {status: r.status, text: await r.text()} }""", [QUERY, variables])
                if r["status"] != 200:
                    out({"error": "http", "detail": str(r["status"])}, 1)
                quotes.append({"at": at, "body": json.loads(r["text"])})
        finally:
            browser.close()
    out({"quotes": quotes})


if __name__ == "__main__":
    main()
