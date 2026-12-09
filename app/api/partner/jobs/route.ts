import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { PartnerJob } from "@/lib/partnerMatching";
import { getPartnerSession } from "@/lib/auth/partnerSession";

export const runtime = "nodejs";

function getSupabaseClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return null;
  return createClient(supabaseUrl, supabaseKey);
}

export const globalActiveJobs: Map<string, PartnerJob> = new Map();

export function omitVerificationCodes(job: PartnerJob) {
  const partnerVisibleJob = { ...job };
  delete partnerVisibleJob.start_otp;
  delete partnerVisibleJob.end_otp;
  delete partnerVisibleJob.otp_end;
  return partnerVisibleJob;
}

export async function GET(req: Request) {
  try {
    const session = getPartnerSession(req);
    if (!session) {
      return NextResponse.json({ error: "Partner session is invalid or expired." }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const requestedPartnerId = searchParams.get("partnerId");
    if (requestedPartnerId && requestedPartnerId !== session.partnerId) {
      return NextResponse.json({ error: "You cannot access another partner's jobs." }, { status: 403 });
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      return NextResponse.json({ error: "Partner job storage is not configured." }, { status: 503 });
    }

    const partnerId = session.partnerId;
    let jobs: PartnerJob[] = [];
    const { data: partnerRow, error: partnerError } = await supabase
      .from("service_partners")
      .select("status,approval_status")
      .eq("id", partnerId)
      .maybeSingle();

    if (partnerError) {
      console.error("Partner status lookup error:", partnerError);
      return NextResponse.json({ error: "Unable to load partner status." }, { status: 500 });
    }

    if (!partnerRow || (partnerRow.approval_status && partnerRow.approval_status !== "active")) {
      return NextResponse.json({ error: "Partner account is unavailable." }, { status: 403 });
    }

    const isOffline = partnerRow.status !== "online";
    const { data, error } = await supabase
      .from("partner_job_assignments")
      .select("*")
      .eq("partner_id", partnerId)
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Partner jobs query error:", error);
      return NextResponse.json({ error: "Unable to load partner jobs." }, { status: 500 });
    }

    jobs = (data || []) as PartnerJob[];

    // Include any in-memory active jobs
    for (const [id, job] of globalActiveJobs.entries()) {
      const isMatch = job.partner_id === partnerId;
      if (isMatch && !jobs.some((j) => j.id === id || j.reference_id === job.reference_id)) {
        jobs.unshift(job);
      }
    }

    // Offline partners must NEVER receive offered jobs
    const visibleJobs = jobs.map(omitVerificationCodes);
    const offeredJobs = isOffline ? [] : visibleJobs.filter((j) => j.status === "offered");
    const activeJob = visibleJobs.find((j) => ["accepted", "dispatched", "in_progress"].includes(j.status)) || null;
    const completedJobs = visibleJobs.filter((j) => j.status === "completed");

    return NextResponse.json({
      success: true,
      jobs: isOffline ? visibleJobs.filter((j) => j.status !== "offered") : visibleJobs,
      offeredJobs,
      activeJob,
      completedJobs,
      isOnline: !isOffline,
    });
  } catch (error) {
    console.error("Partner jobs fetch error:", error);
    return NextResponse.json({ error: "Failed to fetch jobs" }, { status: 500 });
  }
}
