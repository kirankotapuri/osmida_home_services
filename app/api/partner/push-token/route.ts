import { NextResponse } from "next/server";
import { savePartnerPushSubscription } from "@/lib/notifications/webPush";
import { getPartnerSession } from "@/lib/auth/partnerSession";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { partnerId, subscription, fcmToken } = body;
    const session = getPartnerSession(req);

    if (!session) {
      return NextResponse.json({ error: "Partner session is invalid or expired." }, { status: 401 });
    }

    if (!partnerId) {
      return NextResponse.json({ error: "partnerId is required" }, { status: 400 });
    }
    if (partnerId !== session.partnerId) {
      return NextResponse.json({ error: "You cannot register notifications for another partner." }, { status: 403 });
    }
    if (!subscription?.endpoint && !fcmToken) {
      return NextResponse.json({ error: "A push subscription or FCM token is required." }, { status: 400 });
    }

    savePartnerPushSubscription({
      partnerId,
      endpoint: subscription?.endpoint || "",
      keys: subscription?.keys,
      fcmToken: fcmToken || null,
      updatedAt: Date.now(),
    });

    return NextResponse.json({
      success: true,
      message: "Worker push notification subscription registered successfully",
    });
  } catch (err) {
    console.error("Push token registration error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to register push token" },
      { status: 500 }
    );
  }
}
