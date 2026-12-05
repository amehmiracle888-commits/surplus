import { NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireCustomer } from "@/lib/auth";
import { BachsApiError, createBachsCheckoutSession } from "@/lib/bachs";
import { executeServiceRenewal } from "@/lib/renewals";
import { getAppUrl } from "@/lib/site-url";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateReference } from "@/lib/utils";

const RenewSchema = z.object({
  paymentMethod: z.enum(["wallet", "bachs"]).default("wallet"),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireCustomer();
    const { id } = await context.params;
    const rawBody = await request.json().catch(() => ({}));
    const parsed = RenewSchema.safeParse(rawBody);
    const paymentMethod = parsed.success ? parsed.data.paymentMethod : "wallet";

    const admin = createAdminClient();

    const { data: service } = await admin
      .from("customer_services")
      .select("*, product:products(duration_days, renewal_price_kobo, retail_price_kobo)")
      .eq("id", id)
      .eq("user_id", user.id)
      .single();

    if (!service) {
      return NextResponse.json({ error: "Service not found." }, { status: 404 });
    }

    const product = service.product as {
      duration_days: number;
      renewal_price_kobo: number | null;
      retail_price_kobo: number;
    } | null;

    const renewalAmountKobo =
      service.renewal_price_kobo ?? product?.renewal_price_kobo ?? product?.retail_price_kobo;
    if (!renewalAmountKobo || renewalAmountKobo <= 0) {
      return NextResponse.json(
        { error: "This service does not support renewal." },
        { status: 400 }
      );
    }

    const durationDays = product?.duration_days ?? 30;
    const renewalRef = generateReference("REN");

    const baseTime =
      service.expires_at && new Date(service.expires_at).getTime() > Date.now()
        ? new Date(service.expires_at).getTime()
        : Date.now();
    const nextExpiry = new Date(baseTime + durationDays * 24 * 60 * 60 * 1000).toISOString();

    if (paymentMethod === "bachs") {
      const { data: renewal, error: renErr } = await admin
        .from("renewals")
        .insert({
          user_id: user.id,
          customer_service_id: service.id,
          order_id: service.order_id,
          amount_kobo: renewalAmountKobo,
          duration_days: durationDays,
          status: "pending",
          previous_expires_at: service.expires_at,
          new_expires_at: nextExpiry,
        })
        .select("*")
        .single();

      if (renErr || !renewal) {
        console.error("[Renewal direct create error]", renErr);
        return NextResponse.json(
          { error: "Unable to start renewal payment right now. Please try again." },
          { status: 500 }
        );
      }

      const appUrl = getAppUrl(request);
      const bachsRef = generateReference("BCH");
      const session = await createBachsCheckoutSession({
        amountKobo: renewalAmountKobo,
        email: user.email,
        name: user.fullName || undefined,
        reference: bachsRef,
        successUrl: `${appUrl}/dashboard/renewals?reference=${encodeURIComponent(bachsRef)}`,
        cancelUrl: `${appUrl}/dashboard/renewals`,
        metadata: {
          user_id: user.id,
          purpose: "renewal_payment",
          renewal_id: renewal.id,
          customer_service_id: service.id,
        },
      });

      const { error: txErr } = await admin.from("payment_transactions").insert({
        user_id: user.id,
        order_id: service.order_id,
        purpose: "renewal_payment",
        provider: "bachs",
        reference: bachsRef,
        provider_reference: session.id,
        channel: "bachs_checkout",
        amount_kobo: renewalAmountKobo,
        currency: "NGN",
        status: "initialized",
        metadata: {
          renewal_id: renewal.id,
          customer_service_id: service.id,
          renewal_ref: renewalRef,
          duration_days: durationDays,
          checkout_id: session.id,
        },
      });

      if (txErr) {
        console.error("[Renewal bachs tx insert error]", txErr);
        return NextResponse.json(
          { error: "Unable to start renewal payment right now. Please try again." },
          { status: 500 }
        );
      }

      return NextResponse.json({
        paymentMethod: "bachs",
        checkout_url: session.checkout_url,
        reference: bachsRef,
      });
    }

    // Wallet payment path
    const { error: debitErr } = await admin.rpc("apply_wallet_ledger_entry", {
      p_user_id: user.id,
      p_entry_type: "debit",
      p_category: "renewal",
      p_amount_kobo: renewalAmountKobo,
      p_reference: renewalRef,
      p_description: `Renewal for ${service.service_label}`,
      p_order_id: service.order_id,
    });

    if (debitErr) {
      const isInsufficient = /insufficient wallet balance/i.test(debitErr.message);
      if (!isInsufficient) console.error("[Renewal wallet debit error]", debitErr);
      return NextResponse.json(
        {
          error: isInsufficient
            ? "Insufficient wallet balance. Choose Pay Directly or fund your wallet."
            : "Unable to process wallet renewal right now. Please try again.",
        },
        { status: 400 }
      );
    }

    const { data: renewal, error: renErr } = await admin
      .from("renewals")
      .insert({
        user_id: user.id,
        customer_service_id: service.id,
        order_id: service.order_id,
        amount_kobo: renewalAmountKobo,
        duration_days: durationDays,
        status: "processing",
        previous_expires_at: service.expires_at,
        new_expires_at: nextExpiry,
      })
      .select("*")
      .single();

    if (renErr || !renewal) {
      console.error("[Renewal record insert error]", renErr);
      await admin.rpc("apply_wallet_ledger_entry", {
        p_user_id: user.id,
        p_entry_type: "credit",
        p_category: "refund",
        p_amount_kobo: renewalAmountKobo,
        p_reference: `REFUND-${renewalRef}`,
        p_description: `Auto-refund: renewal setup for ${service.service_label}`,
        p_order_id: service.order_id,
      });
      return NextResponse.json(
        { error: "Unable to complete renewal right now. Your wallet has been refunded." },
        { status: 500 }
      );
    }

    const outcome = await executeServiceRenewal({
      serviceId: service.id,
      renewalId: renewal.id,
      renewalRef,
      userId: user.id,
      userEmail: user.email,
      amountKobo: renewalAmountKobo,
      durationDays,
    });

    if (outcome.status === "failed") {
      return NextResponse.json({ error: outcome.message }, { status: 502 });
    }

    return NextResponse.json({
      paymentMethod: "wallet",
      status: outcome.status,
      expiresAt: outcome.expiresAt,
      message: outcome.message,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof BachsApiError) {
      console.error("[Renewal Bachs error]", err.detail || err.message);
      return NextResponse.json(
        { error: "Unable to connect to the payment gateway right now. Please try again shortly." },
        { status: err.status >= 400 && err.status < 500 ? 400 : 502 }
      );
    }
    console.error("[Renewal route error]", err);
    return NextResponse.json(
      { error: "Unable to process renewal right now. Please try again." },
      { status: 500 }
    );
  }
}
