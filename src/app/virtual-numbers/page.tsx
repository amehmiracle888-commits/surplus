import { PublicShell } from "@/components/layout/PublicShell";
import { PinLockScreen } from "@/components/auth/PinLockScreen";
import { VirtualNumbersClient, type ActivationRecord } from "@/components/virtualsms/VirtualNumbersClient";
import { getAuthenticatedUser } from "@/lib/auth";
import { getPinLockState } from "@/lib/pin-lock";
import { getPublicSiteConfig } from "@/lib/site-config";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Instant OTP Virtual Numbers",
};

export default async function VirtualNumbersPage({
  searchParams,
}: {
  searchParams: Promise<{
    reference?: string;
    checkout_id?: string;
    trxref?: string;
    countryId?: string;
    serviceCode?: string;
  }>;
}) {
  const params = await searchParams;
  const verifyReference = params.reference || params.checkout_id || params.trxref;
  const user = await getAuthenticatedUser().catch(() => null);
  let walletBalanceKobo: number | null = null;
  let initialActivations: ActivationRecord[] = [];

  if (user) {
    const [pinState, config] = await Promise.all([
      getPinLockState(user.id),
      getPublicSiteConfig(),
    ]);
    if (pinState.schemaReady && pinState.hasPin && !pinState.unlocked) {
      return (
        <PinLockScreen
          mode="unlock"
          brandName={config.branding.brandName || "IPcore"}
          userEmail={user.email}
        />
      );
    }

    const admin = createAdminClient();
    const [{ data: wallet }, { data: activations }] = await Promise.all([
      admin.from("wallets").select("balance_kobo").eq("user_id", user.id).maybeSingle(),
      admin
        .from("sms_activations")
        .select(
          "id, activation_id, service_code, service_name, country_id, country_name, phone_number, retail_price, status, sms_code, sms_text, expires_at, created_at"
        )
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })
        .limit(50),
    ]);

    walletBalanceKobo = Number(wallet?.balance_kobo ?? 0);
    initialActivations = (activations ?? []) as ActivationRecord[];
  }

  return (
    <PublicShell>
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <VirtualNumbersClient
          isAuthenticated={Boolean(user)}
          initialWalletKobo={walletBalanceKobo}
          initialActivations={initialActivations}
          verifyReference={verifyReference}
          pendingCountryId={params.countryId}
          pendingServiceCode={params.serviceCode}
        />
      </div>
    </PublicShell>
  );
}
