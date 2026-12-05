import { NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireCustomer } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { BachsApiError, createBachsCheckoutSession } from "@/lib/bachs";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { getAppUrl } from "@/lib/site-url";
import { generateReference, nairaToKobo } from "@/lib/utils";
import { getPrices, VirtualSmsError } from "@/lib/virtualsms";
import {
  calculateRetailPriceNaira,
  getCachedVirtualSmsCatalogData,
  getSmsPricingConfig,
  resolveEnabledCountries,
} from "@/lib/virtualsms-pricing";

const CheckoutSchema = z.object({
  serviceCode: z.string().min(1).max(32),
  countryId: z.string().min(1).max(32),
});

export async function POST(request: Request) {
  try {
    const user = await requireCustomer();
    const ip = getClientIp(request);
    const rl = checkRateLimit(`virtualsms-checkout:${user.id}:${ip}`, 12, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please wait a moment and try again." },
        { status: 429 }
      );
    }

    const body = await request.json();
    const parsed = CheckoutSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Please select a valid country and service." }, { status: 400 });
    }

    const { serviceCode, countryId } = parsed.data;
    const admin = createAdminClient();

    const [config, livePrices, catalogMeta] = await Promise.all([
      getSmsPricingConfig(),
      getPrices(countryId, serviceCode),
      getCachedVirtualSmsCatalogData().catch(() => null),
    ]);

    const allowedCountries = resolveEnabledCountries(
      config.enabled_countries,
      catalogMeta?.countries ?? [],
      Object.keys(livePrices)
    );
    const matchedCountry = allowedCountries.find((c) => c.id === countryId);
    if (!matchedCountry) {
      return NextResponse.json({ error: "Selected country is currently unavailable." }, { status: 400 });
    }

    const priceInfo = livePrices[countryId]?.[serviceCode];
    if (!priceInfo || priceInfo.count <= 0 || priceInfo.cost <= 0) {
      return NextResponse.json(
        { error: "No numbers are currently available for this option. Please pick another." },
        { status: 409 }
      );
    }

    const retailPrice = calculateRetailPriceNaira({
      wholesaleUsd: priceInfo.cost,
      usdToNgnRate: config.usd_to_ngn_rate,
      markupPercent: config.markup_percent,
      flatFee: config.flat_fee,
    });
    const amountKobo = nairaToKobo(retailPrice);
    const serviceName =
      catalogMeta?.services.find((s) => s.code.toLowerCase() === serviceCode.toLowerCase())?.name ||
      serviceCode.toUpperCase();

    let { data: wallet } = await admin
      .from("wallets")
      .select("id")
      .eq("user_id", user.id)
      .maybeSingle();

    if (!wallet) {
      const { data: createdWallet, error: walletErr } = await admin
        .from("wallets")
        .upsert({ user_id: user.id, balance_kobo: 0, currency: "NGN" }, { onConflict: "user_id" })
        .select("id")
        .single();
      if (walletErr || !createdWallet) {
        console.error("[VirtualSMS checkout wallet error]", walletErr);
        return NextResponse.json({ error: "Unable to start payment right now." }, { status: 500 });
      }
      wallet = createdWallet;
    }

    const reference = generateReference("BCH");
    const appUrl = getAppUrl(request);
    const successUrl = `${appUrl}/virtual-numbers?reference=${encodeURIComponent(reference)}&countryId=${encodeURIComponent(countryId)}&serviceCode=${encodeURIComponent(serviceCode)}`;

    const session = await createBachsCheckoutSession({
      amountKobo,
      email: user.email,
      name: user.fullName || undefined,
      reference,
      successUrl,
      cancelUrl: `${appUrl}/virtual-numbers`,
      metadata: {
        user_id: user.id,
        purpose: "wallet_deposit",
        intended_flow: "virtualsms",
        country_id: countryId,
        service_code: serviceCode,
      },
    });

    const { error: insertErr } = await admin.from("payment_transactions").insert({
      user_id: user.id,
      wallet_id: wallet.id,
      purpose: "wallet_deposit",
      provider: "bachs",
      reference,
      provider_reference: session.id,
      channel: "bachs_checkout",
      amount_kobo: amountKobo,
      currency: "NGN",
      status: "initialized",
      metadata: {
        intended_flow: "virtualsms",
        country_id: countryId,
        country_name: matchedCountry.name,
        service_code: serviceCode,
        service_name: serviceName,
        amount_naira: retailPrice,
        checkout_id: session.id,
      },
    });

    if (insertErr) {
      console.error("[VirtualSMS checkout insertErr]", insertErr);
      return NextResponse.json({ error: "Unable to start payment right now." }, { status: 500 });
    }

    return NextResponse.json({
      checkout_url: session.checkout_url,
      checkout_id: session.id,
      reference,
      amountNaira: retailPrice,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof VirtualSmsError) {
      return NextResponse.json({ error: err.message }, { status: err.httpStatus });
    }
    if (err instanceof BachsApiError) {
      console.error("[VirtualSMS checkout Bachs error]", err.detail || err.message);
      return NextResponse.json(
        { error: "Unable to connect to the payment gateway right now. Please try again shortly." },
        { status: err.status >= 400 && err.status < 500 ? 400 : 502 }
      );
    }
    console.error("[VirtualSMS checkout error]", err);
    return NextResponse.json(
      { error: "Unable to start direct payment right now. Please try again." },
      { status: 500 }
    );
  }
}
