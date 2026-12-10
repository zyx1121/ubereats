// Made-up mail and API data. No real store, amount, card or name.
export const eatsHtml = (o: { store: string; total: string; card: string; charged: string; xid: string; savings?: string }) => `
<html><head><style>.x{}</style></head><body>
<p>2026 年 10 月 4 日</p><p>下午 1:05</p><p>2026 年 10 月 4 日 , 下午 1:05</p>
<p>測試，感謝您的訂單</p>
<p>以下是您在${o.store}訂購的電子明細。</p>
<p>總計</p><p>${o.total}</p>
${o.savings ? `<p>${o.savings}</p><p>已使用 Uber One 優惠和其他獎勵</p>` : ""}
<p>款項</p><p>Apple Pay Mastercard &bull;&bull;&bull;&bull;${o.card}</p><p>${o.total}</p><p>${o.charged}</p>
<p>xid${o.xid}</p></body></html>`

export const rideHtml = (o: { total: string; hold?: boolean }) => `
<p>測試，感謝您的搭乘</p><p>總計</p><p>${o.total}</p>
<p>行程費用</p><p>$150.00</p><p>折扣優惠</p><p>-$50.00</p>
<p>款項</p><p>Mastercard ••••1111</p><p>${o.total}</p><p>2026/10/5 下午 6:04</p>
${o.hold ? `<p>我們已在您的付款方式 Mastercard ••••1111 中暫時預扣一筆 ${o.total} 的款項。此預扣不會實際扣款，且會在稍後移除。</p>` : ""}
<p>車行／車隊：</p><p>測試車隊 一號</p><p>UberX</p><p>3.00 公里, 10 minutes</p>`

export const invoiceHtml = `
<p>發票號碼(Invoice Number) : ZZ12345678</p><p>總計 20</p>
<p>2026-10-04 13:20:11</p>
<p>品名</p><p>單價 * 數量</p><p>小計</p>
<p>外送費</p><p>$60 * 1</p><p>$60</p>
<p>送餐優惠</p><p>$-40 * 1</p><p>$-40</p>
<p>補充說明(Additional Information) :</p>`

export const mail = (from: string, subject: string, html: string, headers: Record<string, string> = {}) => ({ from, subject, html, headers })

/** One getPastOrdersV1 entry, the shape fetch.py returns. */
export const apiOrder = (o: {
  uuid: string
  store: string
  completedAt: string
  total: number
  creator?: boolean
  people: { name: string; items: { title: string; price: number; qty?: number; option?: number }[] }[]
}) => ({
  uuid: o.uuid,
  order: {
    baseEaterOrder: {
      completedAt: o.completedAt,
      isCancelled: false,
      isOrderCreator: o.creator ?? true,
      userGroupedItems: o.people.map((p) => ({
        displayName: p.name,
        items: p.items.map((it) => ({
          title: it.title,
          price: it.price,
          quantity: it.qty ?? 1,
          customizations: it.option ? [{ title: "加料", childOptions: { options: [{ title: "珍珠", price: it.option, quantity: 1 }] } }] : [],
        })),
      })),
    },
    storeInfo: { title: o.store },
    fareInfo: {
      totalPrice: o.total,
      checkoutInfo: [
        { key: "eats_fare.subtotal", label: "小計", rawValue: 200 },
        { key: "eats.mp.charges.delivery_fee", label: "外送費", rawValue: 30 },
        { key: "eats.mp.discounts.x", label: "會員優惠", rawValue: -10 },
        { key: "eats_fare.total", label: "總計", rawValue: 220 },
      ],
    },
  },
})
