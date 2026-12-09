import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { ServicePartner } from "@/lib/partnerMatching";
import { hashPartnerPin } from "@/lib/auth/partnerPin";
import { generateAndSendOtp, verifySubmittedOtp } from "@/lib/sms/otpService";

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
    const action = body.action || "reset_pin";
    const phone = String(body.phone || "").replace(/\D/g, "").slice(-10);

    if (!phone || phone.length !== 10) {
      return NextResponse.json({ error: "Please enter a valid 10-digit mobile number" }, { status: 400 });
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      return NextResponse.json({ error: "Partner PIN recovery is not configured." }, { status: 503 });
    }

    const { data, error: lookupError } = await supabase
      .from("service_partners")
      .select("aadhaar_last4")
      .eq("phone", phone)
      .maybeSingle();

    if (lookupError) {
      console.error("Partner PIN recovery lookup error:", lookupError);
      return NextResponse.json({ error: "Failed to verify partner account." }, { status: 500 });
    }

    const partner = data as Pick<ServicePartner, "aadhaar_last4"> | null;
    if (!partner) {
      return NextResponse.json(
        { error: "No partner account found with this phone number. Please register first or contact Osmida Support." },
        { status: 404 }
      );
    }

    // -------------------------------------------------------------
    // ACTION 1: SEND VERIFICATION CODE (OTP) TO PARTNER PHONE
    // -------------------------------------------------------------
    if (action === "send_otp") {
      const otpRes = await generateAndSendOtp(phone);
      if (!otpRes.success) {
        return NextResponse.json(
          { error: otpRes.message || "Failed to dispatch verification code" },
          { status: 400 }
        );
      }

      return NextResponse.json({
        success: true,
        message: otpRes.message || `Verification code sent to +91 ${phone} via WhatsApp / SMS.`,
        channel: otpRes.channel,
      });
    }

    // -------------------------------------------------------------
    // ACTION 2: VERIFY OTP AND RESET 4-DIGIT PIN
    // -------------------------------------------------------------
    const otp = String(body.otp || "").trim();
    const newPin = String(body.newPin || "").trim();
    const confirmPin = String(body.confirmPin || "").trim();
    const aadhaarLast4 = String(body.aadhaarLast4 || "").trim();

    if (!otp) {
      return NextResponse.json({ error: "Please enter the 4-digit verification code sent to your phone" }, { status: 400 });
    }

    // Verify OTP code
    const verification = verifySubmittedOtp(phone, otp);
    if (!verification.valid) {
      return NextResponse.json(
        { error: verification.error || "Invalid verification code. Please check and retry." },
        { status: 400 }
      );
    }

    if (!newPin || newPin.length !== 4 || !/^\d{4}$/.test(newPin)) {
      return NextResponse.json({ error: "New PIN must be exactly 4 digits" }, { status: 400 });
    }

    if (newPin !== confirmPin) {
      return NextResponse.json({ error: "PINs do not match. Please verify." }, { status: 400 });
    }

    const partnerAadhaar = partner.aadhaar_last4 || "";
    if (partnerAadhaar && partnerAadhaar !== aadhaarLast4) {
      return NextResponse.json({ error: "Aadhaar digits do not match our registered records" }, { status: 400 });
    }

    const hashedPin = await hashPartnerPin(newPin);
    const { error: updateError } = await supabase
      .from("service_partners")
      .update({
        auth_pin: hashedPin,
        updated_at: new Date().toISOString(),
      })
      .eq("phone", phone);

    if (updateError) {
      console.error("Partner PIN reset database error:", updateError);
      return NextResponse.json({ error: "Failed to update partner PIN." }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: "Security PIN has been reset successfully! You can now login with your new PIN.",
    });
  } catch (error) {
    console.error("Reset PIN error:", error);
    return NextResponse.json({ error: "Failed to reset PIN. Please try again." }, { status: 500 });
  }
}
