"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CreditCard, Loader2, Wallet } from "lucide-react";
import { sanitizeUserErrorMessage } from "@/lib/errors";
import { formatNaira } from "@/lib/utils";

interface RenewableService {
  id: string;
  service_label: string;
  category_slug: string;
  status: string;
  expires_at: string | null;
  renewal_price_kobo: number | null;
}

interface RenewalRecord {
  id: string;
  amount_kobo: number;
  duration_days: number;
  status: string;
  new_expires_at: string | null;
  created_at: string;
}

export function RenewalsClient({
  services,
  renewals,
  walletBalanceKobo,
  verifyReference,
}: {
  services: RenewableService[];
  renewals: RenewalRecord[];
  walletBalanceKobo: number;
  verifyReference?: string;
}) {
  const router = useRouter();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!verifyReference) return;
    fetch(`/api/payments/bachs/verify?reference=${encodeURIComponent(verifyReference)}`)
      .then((r) => r.json())
      .then((data) => {
        if (data.settled) {
          setMessage(data.message || "Renewal payment confirmed.");
          router.refresh();
        } else {
          setError(
            sanitizeUserErrorMessage(
              data.message || data.error,
              "Payment verification did not complete yet. Please wait a moment and refresh."
            )
          );
        }
      })
      .catch(() => setError("Unable to verify payment right now. Please try again."))
      .finally(() => {
        if (typeof window !== "undefined") {
          window.history.replaceState(null, "", "/dashboard/renewals");
        }
      });
  }, [verifyReference, router]);

  async function renew(id: string, paymentMethod: "wallet" | "bachs") {
    setBusyKey(`${id}:${paymentMethod}`);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch(`/api/services/${id}/renew`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paymentMethod }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(sanitizeUserErrorMessage(data.error, "Unable to complete renewal right now."));
        return;
      }
      if (paymentMethod === "bachs" && data.checkout_url) {
        window.location.href = data.checkout_url;
        return;
      }
      setMessage(data.message || "Renewal processed.");
      router.refresh();
    } catch {
      setError("Network error while processing renewal. Please try again.");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Subscription Renewals</h1>
          <p className="mt-1 text-sm text-slate-400">
            Renew using your wallet balance or pay directly anytime, even with a low wallet balance.
          </p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0D1326] px-4 py-2.5 text-right">
          <p className="text-[11px] uppercase tracking-wider text-slate-400">Wallet Balance</p>
          <p className="text-base font-bold text-white">{formatNaira(walletBalanceKobo)}</p>
        </div>
      </div>

      {message && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {error}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {services.length === 0 ? (
          <div className="col-span-full rounded-2xl border border-dashed border-slate-800 bg-[#0D1326] p-10 text-center text-sm text-slate-400">
            No renewable services found.
          </div>
        ) : (
          services.map((srv) => {
            const hasEnoughWallet =
              srv.renewal_price_kobo !== null && walletBalanceKobo >= srv.renewal_price_kobo;
            return (
              <div
                key={srv.id}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-800 bg-[#0D1326] p-5"
              >
                <div>
                  <h2 className="text-base font-semibold text-white">{srv.service_label}</h2>
                  <p className="mt-1 text-xs text-slate-400">
                    Status: {srv.status.replace(/_/g, " ")} • Expires:{" "}
                    {srv.expires_at ? new Date(srv.expires_at).toLocaleDateString() : "N/A"}
                  </p>
                  {srv.renewal_price_kobo && (
                    <p className="mt-2 text-sm font-bold text-blue-300">
                      Renewal Price: {formatNaira(srv.renewal_price_kobo)}
                    </p>
                  )}
                </div>
                {srv.renewal_price_kobo && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={Boolean(busyKey)}
                      onClick={() => renew(srv.id, "bachs")}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
                    >
                      {busyKey === `${srv.id}:bachs` ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CreditCard className="h-3.5 w-3.5" />
                      )}
                      Pay Directly
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyKey) || !hasEnoughWallet}
                      onClick={() => renew(srv.id, "wallet")}
                      title={
                        hasEnoughWallet
                          ? "Renew with wallet balance"
                          : "Wallet balance is too low — use Pay Directly"
                      }
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-[#070B19] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {busyKey === `${srv.id}:wallet` ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Wallet className="h-3.5 w-3.5 text-violet-400" />
                      )}
                      {hasEnoughWallet ? "Use Wallet" : "Wallet Low"}
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="rounded-2xl border border-slate-800 bg-[#0D1326] p-6">
        <h2 className="text-base font-semibold text-white">Renewal History</h2>
        <div className="mt-4 space-y-2">
          {renewals.length === 0 ? (
            <p className="text-sm text-slate-400">No renewal requests yet.</p>
          ) : (
            renewals.map((r) => (
              <div
                key={r.id}
                className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#070B19] px-4 py-3 text-sm"
              >
                <div>
                  <p className="font-medium text-white">
                    {r.duration_days} Days Renewal ({r.status})
                  </p>
                  <p className="text-xs text-slate-400">
                    {new Date(r.created_at).toLocaleString()}
                  </p>
                </div>
                <span className="font-semibold text-white">{formatNaira(r.amount_kobo)}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
