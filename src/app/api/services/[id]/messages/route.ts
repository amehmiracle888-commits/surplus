import { NextResponse } from "next/server";
import { AuthError, requireCustomer } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildSupplierContext, getSupplierAdapter, type SupplierDbRow } from "@/lib/suppliers/registry";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireCustomer();
    const { id } = await context.params;
    const admin = createAdminClient();

    const { data: service } = await admin
      .from("customer_services")
      .select("*, supplier:suppliers(*)")
      .eq("id", id)
      .eq("user_id", user.id)
      .single();

    if (!service) {
      return NextResponse.json({ error: "UK number service not found" }, { status: 404 });
    }

    const meta = (service.public_metadata ?? {}) as { sms_capable?: boolean };
    if (!meta.sms_capable) {
      return NextResponse.json({
        supported: false,
        messages: [],
        message: "This number does not support inbound SMS reception.",
      });
    }

    if (!service.supplier || !service.external_service_id) {
      return NextResponse.json({
        supported: false,
        messages: [],
        message: "Live SMS inbox is not enabled for this number.",
      });
    }

    const ctx = buildSupplierContext(service.supplier as unknown as SupplierDbRow);
    const adapter = getSupplierAdapter(ctx.adapterKey);
    if (!adapter.fetchInboundMessages) {
      return NextResponse.json({
        supported: false,
        messages: [],
        message: "Live SMS inbox is not enabled for this number.",
      });
    }

    const result = await adapter.fetchInboundMessages(ctx, service.external_service_id);
    return NextResponse.json(
      result.ok
        ? result
        : { ok: false, messages: [], message: "Unable to load messages right now. Please try again shortly." }
    );
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[Messages check error]", err);
    return NextResponse.json({ error: "Unable to load messages right now." }, { status: 500 });
  }
}
