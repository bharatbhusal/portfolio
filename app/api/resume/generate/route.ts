import { NextRequest, NextResponse, after } from "next/server";
import { buildResumeContext, buildSystemPrompt, buildUserPrompt, postProcessResume } from "@/lib/resume";
import { generateResume } from "@/lib/llm";
import { getResumesCollection } from "@/lib/mongodb";
import { checkLastResumeCooldown, ONE_RESUME_PER_DAY_ERROR } from "@/lib/resume-policy";
import type { JobRole } from "@/types/resume";

export const maxDuration = 30;

async function runResumeGeneration(role: JobRole): Promise<void> {
  const ctx = await buildResumeContext();
  const systemPrompt = buildSystemPrompt(role);
  const userPrompt = buildUserPrompt(ctx, role);
  const rawOutput = await generateResume(systemPrompt, userPrompt);
  const resume = postProcessResume(rawOutput as unknown as Record<string, unknown>, ctx);

  const col = await getResumesCollection();
  await col.insertOne({
    ...resume,
    role,
    createdAt: new Date(),
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => null)) as { role?: JobRole } | null;
    const role = body?.role;
    if (!role) {
      return NextResponse.json({ error: "role is required" }, { status: 400 });
    }

    const col = await getResumesCollection();
    const latest = await col.findOne(
      {},
      { sort: { createdAt: -1 }, projection: { createdAt: 1 } },
    );
    const check = checkLastResumeCooldown(latest?.createdAt ?? null);
    if (!check.allowed) {
      return NextResponse.json(
        { error: ONE_RESUME_PER_DAY_ERROR },
        { status: 429, headers: { "Cache-Control": "no-store" } },
      );
    }

    after(async () => {
      try {
        await runResumeGeneration(role);
      } catch (err) {
        console.error("Background resume generation failed:", err);
      }
    });

    return NextResponse.json(
      {
        status: "processing",
        message:
          "Resume generation started in the background. Please come back after some time to see the latest generated resume.",
      },
      { status: 202, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("Resume generation request failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
