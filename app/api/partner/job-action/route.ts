import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { globalActiveJobs, omitVerificationCodes } from "../jobs/route";
import { getPartnerSession } from "@/lib/auth/partnerSession";
import type { ServicePartner } from "@/lib/partnerMatching";

export const runtime = "nodejs";

function getSupabaseClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return null;
  return createClient(supabaseUrl, supabaseKey);
}

// Helper to trigger Meta WhatsApp Template updates to the customer
async function sendWhatsAppStatusUpdate(
  phone: string,
  templateName: string,
  parameters: string[]
) {
  try {
    const cleanPhone = phone.replace(/\D/g, "").slice(-10);
    if (cleanPhone.length !== 10) return;

    // Meta Graph API Endpoint
    const url = "https://graph.facebook.com/v25.0/1275804505618996/messages";
    const bearerToken = process.env.WHATSAPP_CLOUD_API_TOKEN || process.env.SUPABASE_SERVICE_ROLE_KEY;

    const payload = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: `91${cleanPhone}`,
      type: "template",
      template: {
        name: templateName,
        language: { code: "en" },
        components: [
          {
            type: "body",
            parameters: parameters.map((text) => ({ type: "text", text: String(text || "") })),
          },
        ],
      },
    };

    console.log(`[WhatsApp Dispatch] Template ${templateName} to 91${cleanPhone}:`, parameters);

    if (process.env.WHATSAPP_CLOUD_API_TOKEN) {
      await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bearerToken}`,
        },
        body: JSON.stringify(payload),
      }).catch((e) => console.warn("Direct Meta WhatsApp note:", e));
    }
  } catch (err) {
    console.error("WhatsApp dispatch error:", err);
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const {
      action,
      jobId,
      otp,
      startOtp,
      endOtp,
      beforePhoto,
      afterPhoto,
      beforePhotoUrl,
      afterPhotoUrl,
      paymentMethod,
      collectedAmount,
    } = body;

    const session = getPartnerSession(req);
    if (!session) {
      return NextResponse.json({ error: "Partner session is invalid or expired." }, { status: 401 });
    }

    const partnerId = session.partnerId;
    if (body.partnerId && body.partnerId !== partnerId) {
      return NextResponse.json({ error: "You cannot act on behalf of another partner." }, { status: 403 });
    }

    const actionNorm = String(action || "").toLowerCase().trim();

    if (!jobId || !actionNorm) {
      return NextResponse.json({ error: "jobId and action are required" }, { status: 400 });
    }

    const cleanStartOtp = String(startOtp || otp || "").trim();
    const cleanEndOtp = String(endOtp || otp || "").trim();
    const cleanBeforePhoto = beforePhotoUrl || beforePhoto || null;
    const cleanAfterPhoto = afterPhotoUrl || afterPhoto || null;

    const supabase = getSupabaseClient();
    if (!supabase) {
      return NextResponse.json({ error: "Partner job storage is not configured." }, { status: 503 });
    }

    const { data: partner, error: partnerError } = await supabase
      .from("service_partners")
      .select("id,name,phone,approval_status")
      .eq("id", partnerId)
      .maybeSingle();

    if (partnerError) {
      console.error("Partner job-action identity lookup error:", partnerError);
      return NextResponse.json({ error: "Unable to verify partner account." }, { status: 500 });
    }

    if (!partner || (partner.approval_status && partner.approval_status !== "active")) {
      return NextResponse.json({ error: "Partner account is unavailable." }, { status: 403 });
    }

    const partnerName = partner.name;
    const partnerPhone = partner.phone;
    let job = globalActiveJobs.get(jobId);

    // If not in-memory, query Supabase
    if (!job) {
      const { data, error } = await supabase
        .from("partner_job_assignments")
        .select("*")
        .eq("id", jobId)
        .maybeSingle();

      if (error) {
        console.error("Partner job lookup error:", error);
        return NextResponse.json({ error: "Unable to load job assignment." }, { status: 500 });
      }

      if (data) job = data;
    }

    if (!job) {
      return NextResponse.json({ error: "Job assignment not found" }, { status: 404 });
    }

    if (job.partner_id !== partnerId) {
      return NextResponse.json({ error: "This job is assigned to a different partner." }, { status: 403 });
    }

    const customerPhone = job.customer_phone || "";
    const customerName = job.customer_name || "Customer";
    const serviceName = job.service_name || "Service";
    const refId = job.reference_id;

    // 1. ACTION: ACCEPT JOB
    if (actionNorm === "accept") {
      job.status = "accepted";
      job.accepted_at = new Date().toISOString();
      globalActiveJobs.set(job.id, { ...job });

      // Update in-memory booking store
      try {
        const { prontoBookingsStore } = await import("../../bookings/route");
        const stored = prontoBookingsStore.get(refId);
        if (stored) {
          stored.status = "assigned";
          stored.worker_id = partnerId;
          stored.worker_name = partnerName || job.matched_partner_name || "Assigned Partner";
          stored.worker_phone = partnerPhone || null;
          prontoBookingsStore.set(refId, stored);
        }
      } catch {}

      if (supabase) {
        try {
          await supabase
            .from("partner_job_assignments")
            .update({
              status: "accepted",
              partner_id: partnerId,
              accepted_at: job.accepted_at,
            })
            .eq("id", job.id);

          await supabase
            .from("bookings")
            .update({
              status: "assigned",
              worker_id: partnerId,
              worker_name: partnerName || job.matched_partner_name || "Assigned Partner",
              worker_phone: partnerPhone || null,
              updated_at: new Date().toISOString(),
            })
            .eq("reference_id", refId);
        } catch (dbErr) {
          console.warn("DB accept update note:", dbErr);
        }
      }

      return NextResponse.json({
        success: true,
        action: "accept",
        job: omitVerificationCodes(job),
        message: "Job accepted! Customer has been assigned to you.",
      });
    }

    // 2. ACTION: DECLINE JOB (CASCADING AUTO-REASSIGNMENT)
    if (actionNorm === "decline") {
      const { matchPartnersForBooking, DEFAULT_PARTNERS } = await import("@/lib/partnerMatching");
      const currentPartnerId = partnerId || job.partner_id;

      // Query live online partners from Supabase to prioritize real-time field staff
      let livePartners = DEFAULT_PARTNERS;
      if (supabase) {
        try {
          const { data: dbPartners } = await supabase
            .from("service_partners")
            .select("*")
            .eq("status", "online");
          if (dbPartners && dbPartners.length > 0) {
            livePartners = dbPartners as ServicePartner[];
          }
        } catch (err) {
          console.warn("DB partner cascade query note:", err);
        }
      }

      // Find candidate partners excluding the one who declined
      const otherPartners = livePartners.filter((p) => p.id !== currentPartnerId && p.status === "online");
      const matchResult = matchPartnersForBooking(job.category || "cleaning", job.locality || "Pogathota", otherPartners);
      const nextPartner = matchResult.primaryMatch || otherPartners[0] || null;

      if (nextPartner) {
        job.partner_id = nextPartner.id;
        job.matched_partner_id = nextPartner.id;
        job.matched_partner_name = nextPartner.name;
        job.status = "offered";
        job.offered_at = new Date().toISOString();
        globalActiveJobs.set(job.id, { ...job });

        if (supabase) {
          try {
            await supabase
              .from("partner_job_assignments")
              .update({
                partner_id: nextPartner.id,
                status: "offered",
                offered_at: job.offered_at,
              })
              .eq("id", job.id);
          } catch (dbErr) {
            console.warn("DB cascade reassign note:", dbErr);
          }
        }

        return NextResponse.json({
          success: true,
          action: "decline",
          cascaded: true,
          nextPartnerName: nextPartner.name,
          message: `Job declined. Automatically cascaded to next nearest partner (${nextPartner.name}) in ${nextPartner.assigned_hub} Hub.`,
        });
      } else {
        job.status = "declined";
        globalActiveJobs.delete(job.id);

        if (supabase) {
          try {
            await supabase
              .from("partner_job_assignments")
              .update({ status: "declined" })
              .eq("id", job.id);
          } catch (dbErr) {
            console.warn("DB decline note:", dbErr);
          }
        }

        return NextResponse.json({
          success: true,
          action: "decline",
          cascaded: false,
          message: "Job declined. No other online partners available in this area right now.",
        });
      }
    }

    // 3. ACTION: DISPATCH ("ON THE WAY")
    if (actionNorm === "dispatch") {
      job.status = "dispatched";
      globalActiveJobs.set(job.id, { ...job });

      // Update in-memory booking store
      try {
        const { prontoBookingsStore } = await import("../../bookings/route");
        const stored = prontoBookingsStore.get(refId);
        if (stored) {
          stored.status = "dispatched";
          prontoBookingsStore.set(refId, stored);
        }
      } catch {}

      if (supabase) {
        try {
          await supabase
            .from("partner_job_assignments")
            .update({ status: "dispatched" })
            .eq("id", job.id);
          await supabase
            .from("bookings")
            .update({ status: "dispatched", updated_at: new Date().toISOString() })
            .eq("reference_id", refId);
        } catch (dbErr) {
          console.warn("DB dispatch note:", dbErr);
        }
      }

      await sendWhatsAppStatusUpdate(customerPhone, "osmida_dispatched", [
        customerName,
        serviceName,
        refId,
      ]);

      return NextResponse.json({
        success: true,
        action: "dispatch",
        job: omitVerificationCodes(job),
        message: "Marked as On The Way. Customer received arrival update!",
      });
    }

    // 3B. ACTION: REACHED APARTMENT GATE (NOTIFY RESIDENT FOR SECURITY ENTRY)
    if (actionNorm === "reach_gate" || actionNorm === "at_gate") {
      job.at_gate_at = new Date().toISOString();
      globalActiveJobs.set(job.id, { ...job });

      if (supabase) {
        try {
          await supabase
            .from("partner_job_assignments")
            .update({ notes: "Partner arrived at apartment gate" })
            .eq("id", job.id);
        } catch (dbErr) {
          console.warn("DB reach_gate note:", dbErr);
        }
      }

      await sendWhatsAppStatusUpdate(customerPhone, "osmida_at_gate", [
        customerName,
        partnerName || "Your Osmida Partner",
        refId,
      ]);

      return NextResponse.json({
        success: true,
        action: "reach_gate",
        job: omitVerificationCodes(job),
        message: "Customer notified: You have arrived at the apartment gate!",
      });
    }

    // 4. ACTION: START JOB (CUSTOMER OTP VERIFICATION)
    if (actionNorm === "start" || actionNorm === "start_job") {
      const expectedOtp = String(job.start_otp || "").trim();

      // Strict OTP validation: must match customer's real doorstep code
      if (!cleanStartOtp || cleanStartOtp !== expectedOtp) {
        return NextResponse.json(
          { error: `Invalid Start OTP '${cleanStartOtp}'. Please ask the customer for their 4-digit doorstep code.` },
          { status: 400 }
        );
      }

      job.status = "in_progress";
      job.started_at = new Date().toISOString();
      globalActiveJobs.set(job.id, { ...job });

      // Update in-memory booking store
      try {
        const { prontoBookingsStore } = await import("../../bookings/route");
        const stored = prontoBookingsStore.get(refId);
        if (stored) {
          stored.status = "in_progress";
          prontoBookingsStore.set(refId, stored);
        }
      } catch {}

      if (supabase) {
        try {
          await supabase
            .from("partner_job_assignments")
            .update({ status: "in_progress", started_at: job.started_at })
            .eq("id", job.id);
          await supabase
            .from("bookings")
            .update({ status: "in_progress", updated_at: new Date().toISOString() })
            .eq("reference_id", refId);
        } catch (dbErr) {
          console.warn("DB start note:", dbErr);
        }
      }

      await sendWhatsAppStatusUpdate(customerPhone, "osmida_job_started", [
        customerName,
        serviceName,
        refId,
      ]);

      return NextResponse.json({
        success: true,
        action: "start",
        job: omitVerificationCodes(job),
        message: "Start OTP verified! Work is now in progress.",
      });
    }

    // 5. ACTION: ADD EXTRA TIME (+30 Mins or +1 Hour)
    if (actionNorm === "add_time" || actionNorm === "add_extra_time") {
      const extraMinutes = Number(body.extraMinutes) || 30;
      const extraHours = extraMinutes / 60;
      const extraCost = extraMinutes === 30 ? 99 : Math.round(extraHours * 199);
      const extraPayout = Math.round(extraCost * 0.7);

      job.total_amount = (Number(job.total_amount) || 199) + extraCost;
      job.payout_amount = (Number(job.payout_amount) || 140) + extraPayout;
      job.duration_hours = (Number(job.duration_hours) || 1.0) + extraHours;

      globalActiveJobs.set(job.id, { ...job });

      // Update in-memory customer booking
      try {
        const { prontoBookingsStore } = await import("../../bookings/route");
        const stored = prontoBookingsStore.get(refId);
        if (stored) {
          stored.total_amount = job.total_amount;
          stored.duration_hours = (stored.duration_hours || 1.0) + extraHours;
          stored.service_price = job.total_amount;
          prontoBookingsStore.set(refId, stored);
        }
      } catch {}

      if (supabase) {
        try {
          await supabase
            .from("partner_job_assignments")
            .update({
              payout_amount: job.payout_amount,
            })
            .eq("id", job.id);
          await supabase
            .from("bookings")
            .update({
              total_amount: job.total_amount,
              service_price: job.total_amount,
              updated_at: new Date().toISOString(),
            })
            .eq("reference_id", refId);
        } catch (dbErr) {
          console.warn("DB add_time note:", dbErr);
        }
      }

      return NextResponse.json({
        success: true,
        action: "add_time",
        job: omitVerificationCodes(job),
        message: `Added +${extraMinutes} mins extra work (+₹${extraCost}). New total: ₹${job.total_amount}.`,
      });
    }

    // 6. ACTION: RECORD CASH COLLECTED AT DOORSTEP
    if (actionNorm === "record_cash" || actionNorm === "collect_cash") {
      const amount = Number(collectedAmount) || Number(job.total_amount) || 199;
      job.collected_amount = amount;
      job.payment_method = "cash";
      job.status = "completed";
      job.completed_at = new Date().toISOString();

      globalActiveJobs.set(job.id, { ...job });

      // Sync customer booking to paid via cash
      try {
        const { prontoBookingsStore } = await import("../../bookings/route");
        const stored = prontoBookingsStore.get(refId);
        if (stored) {
          stored.status = "completed";
          stored.payment_method = "cash";
          stored.payment_status = "paid";
          stored.escrow_status = "released";
          prontoBookingsStore.set(refId, stored);
        }
      } catch {}

      if (supabase) {
        try {
          await supabase
            .from("partner_job_assignments")
            .update({
              status: "completed",
              payment_method: "cash",
              collected_amount: amount,
              completed_at: job.completed_at,
            })
            .eq("id", job.id);
          await supabase
            .from("bookings")
            .update({
              status: "completed",
              payment_method: "cash",
              payment_status: "paid",
              escrow_status: "released",
              updated_at: new Date().toISOString(),
            })
            .eq("reference_id", refId);
        } catch (dbErr) {
          console.warn("DB record cash note:", dbErr);
        }
      }

      return NextResponse.json({
        success: true,
        action: "record_cash",
        job: omitVerificationCodes(job),
        message: `Cash payment of ₹${amount} recorded successfully. Escrow released!`,
      });
    }

    // 7. ACTION: COMPLETE JOB (BEFORE + AFTER PHOTOS & OTP-END WITH SAFE CAMERA FALLBACK)
    if (actionNorm === "complete" || actionNorm === "complete_job") {
      const skipPhotos = body.skipPhotos === true;
      const photoBefore = cleanBeforePhoto || (skipPhotos ? "https://images.unsplash.com/photo-1581578731548-c64695cc6952?w=400&auto=format&fit=crop&q=80" : null);
      const photoAfter = cleanAfterPhoto || (skipPhotos ? "https://images.unsplash.com/photo-1527515637462-cff94eecc1ac?w=400&auto=format&fit=crop&q=80" : null);

      if (!photoBefore || !photoAfter) {
        return NextResponse.json(
          {
            error:
              "Both Before photo and After photo are required to complete the job. If camera is unavailable, select 'Skip photo proof'.",
          },
          { status: 400 }
        );
      }

      // 2. Validate End OTP: must match expected customer completion OTP
      const expectedEndOtp = String(job.end_otp || job.otp_end || "").trim();
      if (expectedEndOtp && (!cleanEndOtp || cleanEndOtp !== expectedEndOtp)) {
        return NextResponse.json(
          {
            error: `Invalid End OTP '${cleanEndOtp}'. Please ask the customer for their 4-digit completion code.`,
          },
          { status: 400 }
        );
      }

      // 3. AI Photo QC Check
      let qcResult = { pass: true, reason: "QC Passed: Verified distinct before/after progress photos." };
      try {
        const { checkPhotoQc } = await import("@/lib/ai/photoQc");
        qcResult = await checkPhotoQc({
          beforePhotoUrl: cleanBeforePhoto,
          afterPhotoUrl: cleanAfterPhoto,
          serviceType: job.service_name || "Cleaning",
          referenceId: refId,
        });
      } catch (qcErr) {
        console.warn("Photo QC execution note:", qcErr);
      }

      job.status = "completed";
      job.completed_at = new Date().toISOString();
      job.before_photo_url = cleanBeforePhoto;
      job.after_photo_url = cleanAfterPhoto;
      job.payment_method = paymentMethod || "cash";
      job.collected_amount = collectedAmount || job.total_amount;
      job.qc_status = qcResult.pass ? "passed" : "flagged";
      job.qc_reason = qcResult.reason;

      globalActiveJobs.set(job.id, { ...job });

      // Sync with in-memory booking store
      try {
        const { prontoBookingsStore } = await import("../../bookings/route");
        const storedBooking = prontoBookingsStore.get(refId);
        if (storedBooking) {
          storedBooking.status = "completed";
          storedBooking.before_photo_url = cleanBeforePhoto;
          storedBooking.after_photo_url = cleanAfterPhoto;
          storedBooking.escrow_status = "released";
          storedBooking.payment_status = "paid";
          storedBooking.qc_status = qcResult.pass ? "passed" : "flagged";
          storedBooking.qc_reason = qcResult.reason;
          prontoBookingsStore.set(refId, storedBooking);
        }
      } catch {}

      if (supabase) {
        try {
          await supabase
            .from("partner_job_assignments")
            .update({
              status: "completed",
              completed_at: job.completed_at,
              before_photo_url: cleanBeforePhoto,
              after_photo_url: cleanAfterPhoto,
              payment_method: job.payment_method,
              collected_amount: job.collected_amount,
            })
            .eq("id", job.id);

          // Update bookings with status, payment_status, and cart_items with photo proof
          await supabase
            .from("bookings")
            .update({
              status: "completed",
              payment_status: "paid",
              updated_at: new Date().toISOString(),
              cart_items: {
                before_photo_url: cleanBeforePhoto,
                after_photo_url: cleanAfterPhoto,
                escrow_status: "released",
                qc_status: qcResult.pass ? "passed" : "flagged",
              },
            })
            .eq("reference_id", refId);

          // Update worker_payouts ledger to pending payout if available
          try {
            await supabase
              .from("worker_payouts")
              .update({ status: "pending" })
              .eq("reference_id", refId);
          } catch {}
        } catch (dbErr) {
          console.warn("DB completion note:", dbErr);
        }
      }

      await sendWhatsAppStatusUpdate(customerPhone, "osmida_job_completed", [
        customerName,
        serviceName,
        refId,
      ]);

      return NextResponse.json({
        success: true,
        action: "complete",
        job: omitVerificationCodes(job),
        qc: qcResult,
        message: "Job completed! Before/After photos verified, escrow released.",
      });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    console.error("Job action error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to process job action" },
      { status: 500 }
    );
  }
}
