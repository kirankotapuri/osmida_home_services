import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getPartnerSession } from "@/lib/auth/partnerSession";

export const runtime = "nodejs";

function getSupabaseClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return null;
  return createClient(supabaseUrl, supabaseKey);
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { jobId, lat, lng, locality } = body;
    const session = getPartnerSession(req);
    if (!session) {
      return NextResponse.json({ error: "Partner session is invalid or expired." }, { status: 401 });
    }

    if (body.partnerId && body.partnerId !== session.partnerId) {
      return NextResponse.json({ error: "You cannot send an alert for another partner." }, { status: 403 });
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      return NextResponse.json({ error: "Emergency alert storage is not configured." }, { status: 503 });
    }

    const { data: partner, error: partnerError } = await supabase
      .from("service_partners")
      .select("id,name,phone,approval_status")
      .eq("id", session.partnerId)
      .maybeSingle();

    if (partnerError) {
      console.error("Partner SOS identity lookup error:", partnerError);
      return NextResponse.json({ error: "Unable to verify partner account." }, { status: 500 });
    }

    if (!partner || (partner.approval_status && partner.approval_status !== "active")) {
      return NextResponse.json({ error: "Partner account is unavailable." }, { status: 403 });
    }

    const timestamp = new Date().toISOString();
    const latitude = Number(lat);
    const longitude = Number(lng);
    const hasCoordinates =
      Number.isFinite(latitude) &&
      Number.isFinite(longitude) &&
      latitude >= -90 &&
      latitude <= 90 &&
      longitude >= -180 &&
      longitude <= 180;
    const mapsLink = hasCoordinates
      ? `https://www.google.com/maps?q=${latitude},${longitude}`
      : null;

    const { error: insertError } = await supabase.from("partner_sos_alerts").insert({
      partner_id: partner.id,
      partner_name: partner.name,
      partner_phone: partner.phone,
      job_id: jobId || null,
      latitude: hasCoordinates ? latitude : null,
      longitude: hasCoordinates ? longitude : null,
      maps_url: mapsLink,
      locality: locality || "Nellore",
      status: "triggered",
      created_at: timestamp,
    });

    if (insertError) {
      console.error("Partner SOS persistence error:", insertError);
      return NextResponse.json({ error: "Emergency alert could not be recorded." }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: "Emergency alert was recorded for the operations team.",
      emergencyContact: process.env.NEXT_PUBLIC_SUPPORT_PHONE || null,
      timestamp,
      mapsLink,
    });
  } catch (error) {
    console.error("Partner SOS processing error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to process SOS alert" },
      { status: 500 }
    );
  }
}
