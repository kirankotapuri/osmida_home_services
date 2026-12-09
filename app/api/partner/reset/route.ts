import { NextResponse } from "next/server";
import { globalActiveJobs } from "../jobs/route";
import { osmidaBookingsStore } from "@/app/api/bookings/route";

export const runtime = "nodejs";

export async function POST() {
  if (
    process.env.NODE_ENV === "production" ||
    process.env.ALLOW_TEST_DATA_RESET !== "true"
  ) {
    return NextResponse.json({ error: "Test data reset is disabled." }, { status: 404 });
  }

  globalActiveJobs.clear();
  osmidaBookingsStore.clear();

  return NextResponse.json({
    success: true,
    message: "In-memory test jobs were cleared. Persisted bookings were not changed.",
    memoryCleared: true,
  });
}
