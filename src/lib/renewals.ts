import { createAdminClient } from "@/lib/supabase/admin";
import { buildSupplierContext, getSupplierAdapter, type SupplierDbRow } from "@/lib/suppliers/registry";
import { sendNotification } from "@/lib/notifications";
import { formatNaira } from "@/lib/utils";

export interface RenewalFulfilmentResult {
  status: "completed" | "processing" | "failed";
  expiresAt?: string;
  message: string;
}

/**
 * Executes supplier renewal or queues manual admin renewal after payment has been confirmed.
 * Auto-refunds the customer's wallet if an automated supplier renewal fails.
 */
export async function executeServiceRenewal(params: {
  serviceId: string;
  renewalId: string;
  renewalRef: string;
  userId: string;
  userEmail: string;
  amountKobo: number;
  durationDays: number;
}): Promise<RenewalFulfilmentResult> {
  const admin = createAdminClient();
  const { data: service } = await admin
    .from("customer_services")
    .select("*, product:products(delivery_method), supplier:suppliers(*)")
    .eq("id", params.serviceId)
    .eq("user_id", params.userId)
    .maybeSingle();

  if (!service) {
    return {
      status: "processing",
      message: "Renewal payment confirmed and queued for processing.",
    };
  }

  const product = service.product as { delivery_method?: string } | null;
  const baseTime =
    service.expires_at && new Date(service.expires_at).getTime() > Date.now()
      ? new Date(service.expires_at).getTime()
      : Date.now();
  const nextExpiry = new Date(baseTime + params.durationDays * 24 * 60 * 60 * 1000).toISOString();

  if (service.supplier && service.external_service_id && product?.delivery_method === "automated") {
    const ctx = buildSupplierContext(service.supplier as unknown as SupplierDbRow);
    const adapter = getSupplierAdapter(ctx.adapterKey);
    if (adapter.renew) {
      const result = await adapter.renew(ctx, {
        externalServiceId: service.external_service_id,
        durationDays: params.durationDays,
        idempotencyKey: params.renewalRef,
      });

      if (result.status === "failed") {
        console.error("[Automated renewal failed]", {
          serviceId: params.serviceId,
          renewalId: params.renewalId,
          errorMessage: result.errorMessage,
        });
        const { error: refundErr } = await admin.rpc("apply_wallet_ledger_entry", {
          p_user_id: params.userId,
          p_entry_type: "credit",
          p_category: "refund",
          p_amount_kobo: params.amountKobo,
          p_reference: `REFUND-${params.renewalRef}`,
          p_description: `Automatic refund for renewal of ${service.service_label}`,
          p_order_id: service.order_id,
        });
        if (refundErr) {
          console.error("[Renewal auto-refund error]", refundErr);
        }

        await admin
          .from("renewals")
          .update({ status: "refunded", error_message: result.errorMessage ?? "Renewal failed" })
          .eq("id", params.renewalId);

        return {
          status: "failed",
          message: "Unable to renew right now. Your payment has been refunded to your wallet.",
        };
      }

      if (result.status === "delivered") {
        const finalExpiry = result.expiresAt ?? nextExpiry;
        await admin
          .from("customer_services")
          .update({ expires_at: finalExpiry, status: "active" })
          .eq("id", service.id);
        await admin
          .from("renewals")
          .update({ status: "completed", new_expires_at: finalExpiry })
          .eq("id", params.renewalId);

        await sendNotification({
          userId: params.userId,
          type: "renewal_success",
          recipientEmail: params.userEmail,
          subject: `Subscription Renewed - ${service.service_label}`,
          bodyText: `Your service ${service.service_label} has been renewed for ${formatNaira(params.amountKobo)}. New expiry: ${finalExpiry}.`,
          bodyHtml: `<p>Your service <strong>${service.service_label}</strong> has been renewed.</p><p>New expiry: ${new Date(finalExpiry).toUTCString()}</p>`,
        });

        return {
          status: "completed",
          expiresAt: finalExpiry,
          message: "Service renewed successfully.",
        };
      }
    }
  }

  await admin
    .from("renewals")
    .update({ status: "processing", new_expires_at: nextExpiry })
    .eq("id", params.renewalId);

  return {
    status: "processing",
    message: "Renewal payment received and is being processed.",
  };
}
