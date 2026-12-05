import { requireCustomer } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { RenewalsClient } from "@/components/dashboard/RenewalsClient";

export const dynamic = "force-dynamic";

export default async function RenewalsPage({
  searchParams,
}: {
  searchParams: Promise<{ reference?: string; trxref?: string; checkout_id?: string }>;
}) {
  const user = await requireCustomer();
  const params = await searchParams;
  const verifyReference = params.reference || params.checkout_id || params.trxref;
  const admin = createAdminClient();

  const [{ data: wallet }, { data: services }, { data: renewals }] = await Promise.all([
    admin.from("wallets").select("balance_kobo").eq("user_id", user.id).maybeSingle(),
    admin
      .from("customer_services")
      .select("id, service_label, category_slug, status, expires_at, renewal_price_kobo")
      .eq("user_id", user.id)
      .order("expires_at", { ascending: true }),
    admin
      .from("renewals")
      .select("id, amount_kobo, duration_days, status, new_expires_at, created_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
  ]);

  return (
    <RenewalsClient
      services={services ?? []}
      renewals={renewals ?? []}
      walletBalanceKobo={Number(wallet?.balance_kobo ?? 0)}
      verifyReference={verifyReference}
    />
  );
}
