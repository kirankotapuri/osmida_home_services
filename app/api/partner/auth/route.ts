import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { hashPartnerPin, verifyPartnerPin } from "@/lib/auth/partnerPin";
import {
  clearPartnerSessionCookie,
  getPartnerSession,
  setPartnerSessionCookie,
} from "@/lib/auth/partnerSession";

export const runtime = "nodejs";

const PARTNER_FIELDS =
  "id,name,phone,whatsapp_number,categories,skills,coverage_localities,assigned_hub,status,approval_status,rating,completed_jobs_count,payout_balance,upi_id";
const PARTNER_LOGIN_FIELDS = `${PARTNER_FIELDS},auth_pin`;

interface PartnerAuthDatabase {
  public: {
    Tables: {
      partner_auth_attempts: {
        Row: {
          phone: string;
          failed_attempts: number;
          locked_until: string | null;
          updated_at: string;
        };
        Insert: {
          phone: string;
          failed_attempts?: number;
          locked_until?: string | null;
          updated_at?: string;
        };
        Update: {
          phone?: string;
          failed_attempts?: number;
          locked_until?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      record_partner_auth_failure: {
        Args: { p_phone: string };
        Returns: { failed_attempts: number; locked_until: string | null }[];
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

function getSupabaseClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return null;
  return createClient(supabaseUrl, supabaseKey);
}

export async function GET(req: Request) {
  const session = getPartnerSession(req);
  if (!session) {
    return NextResponse.json({ error: "Partner session is invalid or expired." }, { status: 401 });
  }

  const supabase = getSupabaseClient();
  if (!supabase) {
    return NextResponse.json({ error: "Partner authentication is not configured." }, { status: 503 });
  }

  const { data: partner, error } = await supabase
    .from("service_partners")
    .select(PARTNER_FIELDS)
    .eq("id", session.partnerId)
    .maybeSingle();

  if (error) {
    console.error("Partner session lookup error:", error);
    return NextResponse.json({ error: "Unable to verify partner session." }, { status: 500 });
  }

  if (!partner || (partner.approval_status && partner.approval_status !== "active")) {
    const response = NextResponse.json(
      { error: "Partner account is unavailable or awaiting approval." },
      { status: 403 }
    );
    clearPartnerSessionCookie(response);
    return response;
  }

  return NextResponse.json({ success: true, partner });
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const phone = String(body.phone || "").replace(/\D/g, "").slice(-10);
    const pin = String(body.pin || "").trim();

    if (!phone || phone.length !== 10) {
      return NextResponse.json({ error: "Please enter a valid 10-digit mobile number" }, { status: 400 });
    }

    if (!/^\d{4}$/.test(pin)) {
      return NextResponse.json({ error: "Please enter your 4-digit PIN" }, { status: 400 });
    }

    if (!process.env.PARTNER_SESSION_SECRET) {
      return NextResponse.json(
        { error: "Partner session signing is not configured." },
        { status: 503 }
      );
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      return NextResponse.json({ error: "Partner authentication is not configured." }, { status: 503 });
    }

    const { data: attemptState, error: attemptLookupError } = await supabase
      .from("partner_auth_attempts")
      .select("locked_until")
      .eq("phone", phone)
      .maybeSingle();

    if (attemptLookupError) {
      console.error("Partner login rate-limit lookup error:", attemptLookupError);
      return NextResponse.json(
        { error: "Partner login security is not configured. Apply the latest Supabase migrations." },
        { status: 503 }
      );
    }

    if (attemptState?.locked_until && Date.parse(attemptState.locked_until) > Date.now()) {
      const minutesLeft = Math.ceil(
        (Date.parse(attemptState.locked_until) - Date.now()) / 60_000
      );
      return NextResponse.json(
        { error: `Too many failed attempts. Please try again in ${minutesLeft} minute(s).` },
        { status: 429 }
      );
    }

    const { data, error } = await supabase
      .from("service_partners")
      .select(PARTNER_LOGIN_FIELDS)
      .eq("phone", phone)
      .maybeSingle();

    if (error) {
      console.error("Partner authentication database error:", error);
      return NextResponse.json({ error: "Partner authentication failed." }, { status: 500 });
    }

    if (!data) {
      await recordFailedLogin(phone);
      return NextResponse.json({ error: "Invalid phone number or PIN." }, { status: 401 });
    }

    if (data.approval_status && data.approval_status !== "active") {
      return NextResponse.json({ error: "Partner account is awaiting approval." }, { status: 403 });
    }

    const { auth_pin: storedPin, ...partner } = data;
    const pinResult = await verifyPartnerPin(pin, storedPin || "");
    if (!pinResult.valid) {
      await recordFailedLogin(phone);
      return NextResponse.json({ error: "Invalid phone number or PIN." }, { status: 401 });
    }

    if (pinResult.needsRehash) {
      const hashedPin = await hashPartnerPin(pin);
      const { error: updateError } = await supabase
        .from("service_partners")
        .update({ auth_pin: hashedPin, updated_at: new Date().toISOString() })
        .eq("id", partner.id);

      if (updateError) {
        console.error("Partner PIN migration error:", updateError);
        return NextResponse.json(
          { error: "Unable to secure the partner account. Please try again." },
          { status: 503 }
        );
      }
    }

    const { error: clearAttemptsError } = await supabase
      .from("partner_auth_attempts")
      .delete()
      .eq("phone", phone);

    if (clearAttemptsError) {
      console.error("Partner login attempt reset error:", clearAttemptsError);
      return NextResponse.json(
        { error: "Unable to complete sign-in. Please try again." },
        { status: 503 }
      );
    }

    const response = NextResponse.json({
      success: true,
      partner,
      message: `Welcome back, ${partner.name}!`,
    });
    setPartnerSessionCookie(response, partner.id);
    return response;
  } catch (error) {
    console.error("Partner auth error:", error);
    return NextResponse.json({ error: "Authentication failed" }, { status: 500 });
  }
}

async function recordFailedLogin(phone: string): Promise<void> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) {
    throw new Error("Partner login security is not configured.");
  }

  const supabase = createClient<PartnerAuthDatabase>(supabaseUrl, supabaseKey);
  const { error } = await supabase.rpc("record_partner_auth_failure", {
    p_phone: phone,
  });

  if (error) {
    console.error("Partner login attempt update error:", error);
    throw new Error("Partner login security is unavailable.");
  }
}

export async function PUT(req: Request) {
  try {
    const session = getPartnerSession(req);
    if (!session) {
      return NextResponse.json({ error: "Partner session is invalid or expired." }, { status: 401 });
    }

    const body = await req.json();
    const partnerId = String(body.partnerId || "");
    const newStatus = body.status as "online" | "offline";

    if (partnerId !== session.partnerId) {
      return NextResponse.json({ error: "You cannot change another partner's status." }, { status: 403 });
    }

    if (!["online", "offline"].includes(newStatus)) {
      return NextResponse.json({ error: "Invalid partner status" }, { status: 400 });
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      return NextResponse.json({ error: "Partner status storage is not configured." }, { status: 503 });
    }

    const { data, error } = await supabase
      .from("service_partners")
      .update({ status: newStatus, updated_at: new Date().toISOString() })
      .eq("id", session.partnerId)
      .eq("approval_status", "active")
      .select("id")
      .maybeSingle();

    if (error) {
      console.error("Partner status update error:", error);
      return NextResponse.json({ error: "Failed to update partner status." }, { status: 500 });
    }

    if (!data) {
      return NextResponse.json({ error: "Partner account not found." }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      status: newStatus,
      message: `Status updated to ${newStatus.toUpperCase()}`,
    });
  } catch (error) {
    console.error("Partner status toggle error:", error);
    return NextResponse.json({ error: "Failed to update status" }, { status: 500 });
  }
}

export async function DELETE() {
  const response = NextResponse.json({ success: true });
  clearPartnerSessionCookie(response);
  return response;
}
