import { NextResponse } from "next/server";
import {
  extractBachsWebhookReference,
  type BachsWebhookEventPayload,
  verifyBachsWebhookSignature,
} from "@/lib/bachs";
import { settleBachsPayment } from "@/lib/payment-settlement";

const SUPPORTED_WEBHOOK_EVENTS = new Set([
  "checkout.completed",
  "checkout.session.completed",
  "collection.succeeded",
]);

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    const signature = request.headers.get("x-bachs-signature");
    const timestamp = request.headers.get("x-bachs-timestamp");
    const signatureV2 = request.headers.get("x-bachs-signature-v2");

    if (!verifyBachsWebhookSignature(rawBody, signature, timestamp, undefined, undefined, signatureV2)) {
      return NextResponse.json({ error: "Invalid Bachs webhook signature" }, { status: 401 });
    }

    const event = JSON.parse(rawBody) as BachsWebhookEventPayload;

    if (!event.type || !SUPPORTED_WEBHOOK_EVENTS.has(event.type)) {
      return NextResponse.json({ received: true, ignored: event.type ?? null });
    }

    const refOrId = extractBachsWebhookReference(event);
    if (!refOrId) {
      return NextResponse.json({ error: "Missing checkout session reference" }, { status: 400 });
    }

    const result = await settleBachsPayment(refOrId, "webhook");
    return NextResponse.json({ received: true, ...result });
  } catch (err) {
    console.error("[Bachs webhook error]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Bachs webhook processing failed" },
      { status: 500 }
    );
  }
}
