import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { prontoBookingsStore } from "@/app/api/bookings/route";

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
    const { phone, email, otp, action } = body;

    const cleanPhone = phone ? String(phone).replace(/\D/g, "").slice(-10) : "";
    const cleanEmail = email ? String(email).trim().toLowerCase() : "";

    // 1. Send OTP action for Phone / WhatsApp
    if (action === "send_otp") {
      if (!cleanPhone || cleanPhone.length !== 10) {
        return NextResponse.json(
          { error: "A valid 10-digit phone number is required" },
          { status: 400 }
        );
      }

      const { generateAndSendOtp } = await import("@/lib/sms/otpService");
      const sendResult = await generateAndSendOtp(cleanPhone);
      if (!sendResult.success) {
        return NextResponse.json(
          { error: sendResult.message },
          {
            status:
              sendResult.error === "RATE_LIMITED"
                ? 429
                : sendResult.error === "NOT_CONFIGURED" || sendResult.error === "DELIVERY_FAILED"
                ? 503
                : 400,
          }
        );
      }
      return NextResponse.json({
        success: true,
        message: sendResult.message,
        channel: sendResult.channel,
      });
    }

    const supabase = getSupabaseClient();
    const isEmailFetch = (action === "fetch_by_email" || (!cleanPhone && cleanEmail)) && cleanEmail;
    const authorization = req.headers.get("authorization") || "";
    const accessToken = authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : "";
    let authenticatedUser: { email?: string; phone?: string } | null = null;

    if (accessToken) {
      if (!supabase) {
        return NextResponse.json({ error: "Authentication is not configured." }, { status: 503 });
      }

      const { data, error } = await supabase.auth.getUser(accessToken);
      if (error || !data.user) {
        return NextResponse.json({ error: "The sign-in session is invalid or expired." }, { status: 401 });
      }
      authenticatedUser = { email: data.user.email, phone: data.user.phone };
    }

    if (isEmailFetch) {
      if (!authenticatedUser || authenticatedUser.email?.toLowerCase() !== cleanEmail) {
        return NextResponse.json({ error: "The signed-in account does not match this email." }, { status: 401 });
      }
    }
    
    // If not email fetch, we must verify OTP for phone
    if (!isEmailFetch) {
      if (!cleanPhone || cleanPhone.length !== 10) {
        return NextResponse.json(
          { error: "A valid 10-digit phone number or email address is required" },
          { status: 400 }
        );
      }

      const signedInPhone = String(authenticatedUser?.phone || "").replace(/\D/g, "").slice(-10);
      if (!authenticatedUser || signedInPhone !== cleanPhone) {
        const cleanOtp = String(otp || "").trim();
        const { verifySubmittedOtp } = await import("@/lib/sms/otpService");
        const verifyResult = verifySubmittedOtp(cleanPhone, cleanOtp);

        if (!verifyResult.valid) {
          return NextResponse.json(
            {
              error: verifyResult.error || "Invalid verification code",
              remainingAttempts: verifyResult.remainingAttempts,
            },
            { status: verifyResult.remainingAttempts === 0 ? 429 : 400 }
          );
        }
      }
    }

    const customerBookings: any[] = [];

    // Query Supabase
    if (supabase) {
      try {
        let query = supabase.from("bookings").select("*");

        if (cleanPhone) {
          query = query.ilike("phone", `%${cleanPhone}%`);
        } else if (cleanEmail) {
          query = query.ilike("notes", `%${cleanEmail}%`);
        }

        const { data, error } = await query.order("created_at", { ascending: false });

        if (data && !error) {
          const parsed = data.map((b) => {
            const cart = b.cart_items && typeof b.cart_items === "object" ? b.cart_items : {};
            return {
              ...b,
              total_amount:
                b.total_amount ||
                b.service_price ||
                cart.total_amount ||
                Math.round(
                  (b.duration_hours || cart.duration_hours || 1.0) *
                    (b.hourly_rate || cart.hourly_rate || 199)
                ),
              duration_hours: b.duration_hours || cart.duration_hours || 1.0,
              hourly_rate: b.hourly_rate || cart.hourly_rate || 199,
              payment_method: b.payment_method || cart.payment_method || "cash",
              otp_start: b.otp_start || cart.otp_start || b.start_otp,
              otp_end: b.otp_end || cart.otp_end || b.end_otp,
            };
          });
          customerBookings.push(...parsed);
        }
      } catch (err) {
        console.warn("DB customer bookings query note:", err);
      }
    }

    // Merge in-memory store
    for (const [_, b] of prontoBookingsStore.entries()) {
      const bPhone = String(b.phone || b.customer_phone || "").replace(/\D/g, "").slice(-10);
      const bNotes = String(b.notes || "").toLowerCase();
      const matchesPhone = cleanPhone && bPhone === cleanPhone;
      const matchesEmail = cleanEmail && bNotes.includes(cleanEmail);

      if (matchesPhone || matchesEmail) {
        if (!customerBookings.some((existing) => existing.reference_id === b.reference_id)) {
          customerBookings.unshift(b);
        }
      }
    }

    const latest = customerBookings[0] || null;
    const profile = latest
      ? {
          name: latest.customer_name || latest.contact_person || (cleanEmail ? cleanEmail.split("@")[0] : ""),
          phone: latest.phone || cleanPhone || "",
          email: cleanEmail || "",
          locality: latest.locality || "Pogathota",
          apartmentName:
            latest.apartment_name ||
            (latest.cart_items && latest.cart_items.apartment_name) ||
            "",
          flatNumber:
            latest.flat_number || (latest.cart_items && latest.cart_items.flat_number) || "",
          towerBlock:
            latest.tower_block || (latest.cart_items && latest.cart_items.tower_block) || "",
          address: latest.address || latest.site_address || "",
        }
      : null;

    return NextResponse.json({
      success: true,
      phone: cleanPhone,
      email: cleanEmail,
      bookings: customerBookings,
      profile,
    });
  } catch (error: any) {
    console.error("Customer bookings error:", error);
    return NextResponse.json(
      { error: "Failed to retrieve bookings", details: error.message },
      { status: 500 }
    );
  }
}
