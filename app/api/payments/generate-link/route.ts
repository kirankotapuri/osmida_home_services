import { NextResponse } from "next/server";

export const runtime = "nodejs";

const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "";
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || "";

function getAuthHeader(): string {
  return "Basic " + Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString("base64");
}

/**
 * POST /api/payments/generate-link
 * Creates real Razorpay UPI QR Code & Payment Link for customer settlement.
 * The partner presents this on-screen to the customer for PhonePe/GPay/Paytm scanning.
 */
export async function POST(req: Request) {
  try {
    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
      return NextResponse.json(
        { error: "Razorpay is not configured" },
        { status: 503 }
      );
    }

    const body = await req.json();
    const { referenceId, amount, customerName, customerPhone, description } = body;

    const numAmount = Number(amount);
    if (!referenceId || !Number.isFinite(numAmount) || numAmount <= 0) {
      return NextResponse.json(
        { error: "referenceId and a positive amount are required" },
        { status: 400 }
      );
    }

    const amountInPaise = Math.round(numAmount * 100);
    const cleanPhone = String(customerPhone || "").replace(/\D/g, "").slice(-10);

    // 1. GENERATE OFFICIAL RAZORPAY UPI QR CODE (Direct scan in PhonePe/GPay/Paytm)
    let razorpayQrImageUrl = "";
    let razorpayQrId = "";
    try {
      const qrRes = await fetch("https://api.razorpay.com/v1/payments/qr_codes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: getAuthHeader(),
        },
        body: JSON.stringify({
          type: "upi_qr",
          name: "Osmida Home Services",
          usage: "single_use",
          fixed_amount: true,
          payment_amount: amountInPaise,
          description: description || `Osmida Service - ${referenceId}`,
          notes: {
            reference_id: referenceId,
            customer_name: customerName || "Customer",
          },
        }),
      });

      const qrData = await qrRes.json();
      if (qrRes.ok && qrData.image_url) {
        razorpayQrImageUrl = qrData.image_url;
        razorpayQrId = qrData.id;
      } else {
        console.warn("Razorpay QR codes endpoint note:", qrData);
      }
    } catch (qrErr) {
      console.warn("Razorpay QR codes API error:", qrErr);
    }

    // 2. GENERATE RAZORPAY PAYMENT LINK (For WhatsApp 1-tap share / card payment)
    let paymentLinkUrl = "";
    let paymentLinkId = "";
    try {
      const customerPayload: any = {
        name: customerName || "Customer",
      };
      if (cleanPhone.length === 10) {
        customerPayload.contact = `+91${cleanPhone}`;
      }

      const linkRes = await fetch("https://api.razorpay.com/v1/payment_links", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: getAuthHeader(),
        },
        body: JSON.stringify({
          amount: amountInPaise,
          currency: "INR",
          accept_partial: false,
          description: description || `Osmida Service Payment - ${referenceId}`,
          customer: customerPayload,
          notify: {
            sms: cleanPhone.length === 10,
            email: false,
          },
          reminder_enable: false,
          notes: {
            reference_id: referenceId,
            platform: "Osmida Nellore",
          },
          callback_url: `${process.env.NEXT_PUBLIC_APP_URL || "https://osmida.com"}/booking/${referenceId}`,
          callback_method: "get",
        }),
      });

      const linkData = await linkRes.json();
      if (linkRes.ok && linkData.short_url) {
        paymentLinkUrl = linkData.short_url;
        paymentLinkId = linkData.id;
      } else {
        console.warn("Razorpay Payment Links note:", linkData);
      }
    } catch (linkErr) {
      console.warn("Razorpay Payment Links API error:", linkErr);
    }

    if (!paymentLinkUrl) {
      return NextResponse.json(
        { error: "Razorpay could not create a payment link" },
        { status: 502 }
      );
    }

    // NPCI Direct UPI Intent URI
    const merchantUpiId = process.env.OSMIDA_UPI_ID?.trim();
    const upiUri = merchantUpiId
      ? `upi://pay?pa=${encodeURIComponent(merchantUpiId)}&pn=${encodeURIComponent("Osmida Home Services")}&am=${numAmount}&cu=INR&tn=${encodeURIComponent(`Osmida ${referenceId}`)}`
      : null;

    // Reliable final QR code URL
    const qrCodeUrl = razorpayQrImageUrl || `https://api.qrserver.com/v1/create-qr-code/?size=300x300&margin=10&data=${encodeURIComponent(paymentLinkUrl)}`;

    // Update booking payment status in Supabase if configured
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (supabaseUrl && supabaseKey) {
      try {
        const { createClient } = await import("@supabase/supabase-js");
        const supabase = createClient(supabaseUrl, supabaseKey);
        await supabase
          .from("bookings")
          .update({
            payment_method: "online",
            payment_status: "link_generated",
            updated_at: new Date().toISOString(),
          })
          .eq("reference_id", referenceId);
      } catch (dbErr) {
        console.warn("DB payment link update note:", dbErr);
      }
    }

    return NextResponse.json({
      success: true,
      paymentLinkId,
      paymentLink: paymentLinkUrl,
      shortUrl: paymentLinkUrl,
      qrCodeUrl,
      qrId: razorpayQrId,
      upiUri,
      amount: numAmount,
      isRealRazorpay: true,
    });
  } catch (err: any) {
    console.error("Payment link generation error:", err);
    return NextResponse.json(
      { error: err.message || "Failed to generate payment link" },
      { status: 500 }
    );
  }
}
