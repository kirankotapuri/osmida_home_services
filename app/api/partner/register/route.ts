import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { hashPartnerPin } from "@/lib/auth/partnerPin";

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
    const {
      name,
      phone,
      aadhaarNumber,
      aadhaarUrl,
      selfieUrl,
      upiId,
      bankAccountNo,
      bankIfsc,
      skills, // Array: ['Bathroom Cleaning', 'Kitchen Cleaning', 'Dishwashing', 'General House Help']
      pin,
    } = body;

    const cleanPhone = String(phone || "").replace(/\D/g, "").slice(-10);
    const cleanName = String(name || "").trim();

    if (!cleanName || cleanPhone.length !== 10) {
      return NextResponse.json(
        { error: "Full name and a valid 10-digit phone number are required" },
        { status: 400 }
      );
    }

    if (!/^\d{4}$/.test(String(pin || ""))) {
      return NextResponse.json({ error: "A 4-digit PIN is required" }, { status: 400 });
    }
    const hashedPin = await hashPartnerPin(String(pin));

    const supabase = getSupabaseClient();
    if (!supabase) {
      return NextResponse.json({ error: "Partner registration is not configured." }, { status: 503 });
    }

    const newWorker = {
      name: cleanName,
      phone: cleanPhone,
      whatsapp_number: cleanPhone,
      auth_pin: hashedPin,
      categories: ["cleaning"],
      skills: Array.isArray(skills) && skills.length > 0 ? skills : [
        "Bathroom Cleaning",
        "Kitchen Cleaning",
        "Dishwashing",
        "General House Help",
      ],
      coverage_localities: ["Pogathota", "Haranathapuram", "Magunta Layout", "Vedayapalem"],
      assigned_hub: "Central",
      status: "offline",
      approval_status: "pending",
      rating: 5.0,
      completed_jobs_count: 0,
      payout_balance: 0,
      upi_id: upiId || null,
      bank_account_no: bankAccountNo || null,
      bank_ifsc: bankIfsc || null,
      aadhaar_last4: aadhaarNumber ? aadhaarNumber.slice(-4) : null,
      aadhaar_url: aadhaarUrl || null,
      selfie_url: selfieUrl || null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabase
      .from("service_partners")
      .insert({
        ...newWorker,
        categories: newWorker.categories,
        coverage_localities: newWorker.coverage_localities,
      });

    if (error) {
      console.error("Partner registration database error:", error);
      return NextResponse.json({ error: "Failed to register partner" }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: "Partner registration submitted for operations approval.",
    });
  } catch (error) {
    console.error("Partner register error:", error);
    return NextResponse.json({ error: "Failed to register partner" }, { status: 500 });
  }
}
