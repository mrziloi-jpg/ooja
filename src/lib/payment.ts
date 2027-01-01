import { config } from './config';

// Zarinpal amounts are in rial; PayPing and the store work in toman.
const toRial = (toman: number) => toman * 10;
const PAYPING = 'https://api.payping.ir/v3';

export type PayRequest = { orderCode: string; amount: number; phone: string; callbackUrl: string; description: string };

export async function requestPayment(req: PayRequest): Promise<{ authority: string; redirectUrl: string }> {
  if (config.paymentProvider === 'mock') {
    const authority = `MOCK-${req.orderCode}-${Date.now()}`;
    return { authority, redirectUrl: `/checkout/mock-gateway?authority=${encodeURIComponent(authority)}&amount=${req.amount}` };
  }
  if (config.paymentProvider === 'payping') {
    // PayPing returns the buyer to returnUrl with a POST form (status, errorCode, data); see /checkout/callback.
    const res = await fetch(`${PAYPING}/pay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${config.paypingToken}` },
      body: JSON.stringify({
        amount: req.amount,
        returnUrl: req.callbackUrl,
        payerIdentity: req.phone,
        description: req.description,
        clientRefId: req.orderCode,
      }),
      signal: AbortSignal.timeout(10000),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.paymentCode || !json?.url) throw new Error(`payping request failed (${res.status}): ${JSON.stringify(json)}`);
    return { authority: json.paymentCode as string, redirectUrl: json.url as string };
  }
  const host = config.zarinpalSandbox ? 'sandbox.zarinpal.com' : 'payment.zarinpal.com';
  const res = await fetch(`https://${host}/pg/v4/payment/request.json`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      merchant_id: config.zarinpalMerchant,
      amount: toRial(req.amount),
      currency: 'IRR',
      callback_url: req.callbackUrl,
      description: req.description,
      metadata: { mobile: req.phone, order_id: req.orderCode },
    }),
    signal: AbortSignal.timeout(10000),
  });
  const json = await res.json();
  if (json?.data?.code !== 100) throw new Error(`zarinpal request failed: ${JSON.stringify(json?.errors ?? json)}`);
  const authority = json.data.authority as string;
  return { authority, redirectUrl: `https://${host}/pg/StartPay/${authority}` };
}

export type VerifyResult = { ok: boolean; refId?: string; /** the gateway is still confirming; don't cancel the order */ pending?: boolean };

/**
 * Verifies with the gateway. Must be called before marking an order paid; the callback alone is not proof.
 * `gatewayRefId` is PayPing's paymentRefId from the return POST; `orderCode` is checked against PayPing's clientRefId.
 */
export async function verifyPayment(authority: string, amount: number, gatewayRefId?: string, orderCode?: string): Promise<VerifyResult> {
  if (config.paymentProvider === 'mock') return { ok: authority.startsWith('MOCK-'), refId: `MOCKREF${Date.now() % 1e8}` };
  if (config.paymentProvider === 'payping') return verifyPayping(authority, amount, gatewayRefId, orderCode);
  const host = config.zarinpalSandbox ? 'sandbox.zarinpal.com' : 'payment.zarinpal.com';
  const res = await fetch(`https://${host}/pg/v4/payment/verify.json`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ merchant_id: config.zarinpalMerchant, amount: toRial(amount), authority }),
    signal: AbortSignal.timeout(10000),
  });
  const json = await res.json();
  // 100 = verified now, 101 = already verified (user refreshed the callback page)
  const code = json?.data?.code;
  return code === 100 || code === 101 ? { ok: true, refId: String(json.data.ref_id) } : { ok: false };
}

async function verifyPayping(paymentCode: string, amount: number, refId?: string, orderCode?: string): Promise<VerifyResult> {
  if (!refId || !/^\d{1,20}$/.test(refId)) return { ok: false };
  // paymentRefId is an int64; write it into the JSON as-is so it can't lose precision as a JS number.
  const body = `{"paymentRefId":${refId},"paymentCode":${JSON.stringify(paymentCode)},"amount":${Math.round(amount)}}`;
  // 202/502 = PayPing is still confirming: ask again a few times (the payment is refunded if not verified in 10 min).
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 2000));
    let res: Response;
    try {
      res = await fetch(`${PAYPING}/pay/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${config.paypingToken}` },
        body,
        signal: AbortSignal.timeout(15000),
      });
    } catch (e) {
      console.error('[payping] verify network error', e);
      continue;
    }
    const json = await res.json().catch(() => null);
    if (res.status === 200) {
      if (Number(json?.amount) !== Math.round(amount) || (orderCode && json?.clientRefId && json.clientRefId !== orderCode)) {
        console.error('[payping] verify mismatch', { paymentCode, amount, orderCode, got: { amount: json?.amount, clientRefId: json?.clientRefId } });
        return { ok: false };
      }
      return { ok: true, refId };
    }
    if (res.status === 409 && json?.metaData?.code === 110) return { ok: true, refId }; // already verified
    if (res.status === 202 || res.status === 502) continue;
    console.error('[payping] verify failed', res.status, JSON.stringify(json));
    return { ok: false };
  }
  return { ok: false, pending: true };
}
