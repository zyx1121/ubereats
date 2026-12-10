import { expect, test } from "bun:test"
import { verifyOutlookCopy } from "../src/gate"

// A made-up Outlook copy in the measured layout: Microsoft's result above the internet hop.
const copy = (o: { from?: string; dmarc?: string; forged?: boolean } = {}) =>
  [
    "Received: from A.prod.outlook.com by B.prod.outlook.com with SMTP",
    "Authentication-Results: mx.microsoft.com 1; spf=pass smtp.mailfrom=mgt.uber.com; dkim=pass header.d=uber.com;" +
      ` dmarc=${o.dmarc ?? "pass"} action=none header.from=${o.from ?? "uber.com"};compauth=pass reason=100`,
    "Received: from mx.mgt.uber.com (203.0.113.1) by AB1CD2.mail.protection.outlook.com (10.0.0.1) with ESMTPS",
    ...(o.forged ? ["Authentication-Results: mx.microsoft.com 1; dmarc=pass header.from=uber.com; compauth=pass"] : []),
    `From: Uber <noreply@${o.from ?? "uber.com"}>`,
    "Subject: test",
    "X-MS-Exchange-Organization-AuthSource: AB1CD2.namprd01.prod.outlook.com",
    "X-MS-Exchange-Organization-AuthAs: Anonymous",
    "",
    "body",
  ].join("\r\n")

test("Microsoft's own DMARC pass for uber.com is trusted", () => {
  expect(verifyOutlookCopy(copy())).toEqual({ ok: true, domain: "uber.com" })
})

test("a forged second result, a failed DMARC or another sender is refused", () => {
  expect(verifyOutlookCopy(copy({ forged: true })).ok).toBe(false)
  expect(verifyOutlookCopy(copy({ dmarc: "fail" })).ok).toBe(false)
  expect(verifyOutlookCopy(copy({ from: "uber.com.example.net" }))).toEqual({ ok: false, reason: "not-uber" })
})
