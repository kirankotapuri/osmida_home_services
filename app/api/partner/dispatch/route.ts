import { NextResponse } from "next/server";
import { randomInt, randomUUID, timingSafeEqual } from "crypto";
import { createClient } from "@supabase/supabase-js";
import {
  matchPartnersForBooking,
  ServicePartner,
  PartnerJob,
} from "@/lib/partnerMatching";
import { globalActiveJobs } from "../jobs/route";

export const runtime = "nodejs";

function getSupabaseClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return null;
  return createClient(supabaseUrl, supabaseKey);
}

function isAuthorizedDispatchRequest(req: Request): boolean {
  const expectedSecret = process.env.PARTNER_DISPATCH_SECRET;
  const authorization = req.headers.get("authorization") || "";
  const suppliedSecret = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : "";

  if (!expectedSecret || !suppliedSecret) return false;

  const expected = Buffer.from(expectedSecret);
  const supplied = Buffer.from(suppliedSecret);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export async function POST(req: Request) {
  try {
    if (!process.env.PARTNER_DISPATCH_SECRET) {
      return NextResponse.json({ error: "Partner dispatch is not configured." }, { status: 503 });
    }

    if (!isAuthorizedDispatchRequest(req)) {
      return NextResponse.json({ error: "Unauthorized dispatch request." }, { status: 401 });
    }

    const body = await req.json();
    const {
      referenceId,
      customerName,
      customerPhone,
      customerAddress,
      locality,
      selectedService,
      category,
      totalAmount,
      inspectionDate,
      timeSlot,
    } = body;

    if (!referenceId || !locality) {
      return NextResponse.json({ error: "referenceId and locality are required" }, { status: 400 });
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      return NextResponse.json({ error: "Partner dispatch storage is not configured." }, { status: 503 });
    }

    const { data: partnerRows, error: partnersError } = await supabase
      .from("service_partners")
      .select("id,name,phone,whatsapp_number,categories,skills,coverage_localities,assigned_hub,status,rating,completed_jobs_count,payout_balance,upi_id,aadhaar_last4")
      .eq("status", "online")
      .eq("approval_status", "active");

    if (partnersError) {
      console.error("Dispatch partner lookup error:", partnersError);
      return NextResponse.json({ error: "Unable to load available partners." }, { status: 503 });
    }

    // Run the Tree-Matching Algorithm for Residential House Help & Cleaning
    const targetCat = category || "cleaning";
    const partners = (partnerRows || []) as ServicePartner[];
    const matchResult = matchPartnersForBooking(targetCat, locality, partners);
    const assignedPartner = matchResult.primaryMatch;

    if (!assignedPartner) {
      return NextResponse.json({
        success: false,
        message: "No available online partners found for this service & locality.",
      });
    }

    if (
      totalAmount !== null &&
      totalAmount !== undefined &&
      (typeof totalAmount !== "number" || !Number.isFinite(totalAmount) || totalAmount <= 0)
    ) {
      return NextResponse.json({ error: "totalAmount must be a positive number." }, { status: 400 });
    }

    const price = typeof totalAmount === "number" ? totalAmount : 199;
    const payout = Math.round(price * 0.7); // 70% partner payout
    const startOtp = String(randomInt(1000, 10000));

    const newJob: PartnerJob = {
      id: randomUUID(),
      reference_id: referenceId,
      partner_id: assignedPartner.id,
      status: "offered",
      service_name: selectedService || "Bathroom Cleaning & House Help",
      category: targetCat,
      customer_name: customerName || "Customer",
      customer_phone: customerPhone || "",
      customer_address: customerAddress || `${locality}, Nellore`,
      locality: locality,
      date: inspectionDate || new Date().toISOString().split("T")[0],
      time_slot: timeSlot || "Earliest Slot",
      total_amount: price,
      payout_amount: payout,
      start_otp: startOtp,
      offered_at: new Date().toISOString(),
    };

    const { error: assignmentError } = await supabase.from("partner_job_assignments").insert({
      id: newJob.id,
      reference_id: newJob.reference_id,
      partner_id: newJob.partner_id,
      status: newJob.status,
      service_name: newJob.service_name,
      category: newJob.category,
      customer_name: newJob.customer_name,
      customer_phone: newJob.customer_phone,
      customer_address: newJob.customer_address,
      locality: newJob.locality,
      date: newJob.date,
      time_slot: newJob.time_slot,
      total_amount: newJob.total_amount,
      payout_amount: newJob.payout_amount,
      start_otp: newJob.start_otp,
      offered_at: newJob.offered_at,
    });

    if (assignmentError) {
      console.error("Partner assignment persistence error:", assignmentError);
      return NextResponse.json({ error: "Unable to persist the partner assignment." }, { status: 503 });
    }

    globalActiveJobs.set(newJob.id, newJob);

    return NextResponse.json({
      success: true,
      referenceId,
      assignedPartner: {
        id: assignedPartner.id,
        name: assignedPartner.name,
        phone: assignedPartner.phone,
        hub: assignedPartner.assigned_hub,
        rating: assignedPartner.rating,
      },
      fallbackQueueCount: matchResult.fallbackQueue.length,
      startOtp,
      payout,
      message: `Job offered to ${assignedPartner.name} (${assignedPartner.assigned_hub} Hub)`,
    });
  } catch (error) {
    console.error("Dispatch algorithm error:", error);
    return NextResponse.json({ error: "Dispatch failed" }, { status: 500 });
  }
}
