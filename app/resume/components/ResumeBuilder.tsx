"use client";

import { useState, useCallback, useEffect } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkLastResumeCooldown } from "@/lib/resume-policy";
import ResumePreview from "./ResumePreview";
import ResumeCard from "./ResumeCard";
import type { ResumeData, ResumeDocument } from "@/types/resume";

interface HistoryPage {
  docs: Pick<ResumeDocument, "_id" | "createdAt" | "basics">[];
  total: number;
  page: number;
  pages: number;
}

function formatTimer(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} hours, ${String(m).padStart(2, "0")} minutes`;
  if (m > 0) return `${m} minutes, ${String(s).padStart(2, "0")} seconds`;
  return `${s} ${s === 1 ? "second" : "seconds"}`;
}

type LatestResume = ResumeData & { createdAt: string };

export default function ResumeBuilder() {
  const [resume, setResume] = useState<LatestResume | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [history, setHistory] = useState<HistoryPage | null>(null);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyLoading, setHistoryLoading] = useState(false);

  useEffect(() => {
    fetch("/api/resume/latest")
      .then((r) => r.json())
      .then((doc: LatestResume | null) => {
        if (doc) {
          setResume(doc);
          setCooldown(checkLastResumeCooldown(doc.createdAt).retryAfterMs);
        }
      })
      .catch(() => {});

    fetchHistory(1);
  }, []);

  useEffect(() => {
    const createdAt = resume?.createdAt;
    const tick = () =>
      setCooldown(checkLastResumeCooldown(createdAt).retryAfterMs);
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [resume]);

  function fetchHistory(page: number) {
    setHistoryLoading(true);
    fetch(`/api/resume/history?page=${page}&limit=6`)
      .then((r) => r.json())
      .then((d: HistoryPage) => {
        setHistory(d);
        setHistoryPage(page);
        setHistoryLoading(false);
      })
      .catch(() => setHistoryLoading(false));
  }

  const generate = useCallback(async () => {
    setLoading(true);
    setError(null);
    setNotice(null);

    try {
      const res = await fetch("/api/resume/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "Software Engineer" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Generation failed");
      }
      setNotice(
        data.message ||
          "Resume generation started in the background. Please come back after some time to see the latest generated resume.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }, []);

  const disabled = loading || cooldown > 0;

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Preview */}
      {resume && (
        <div id="resume-preview">
          <ResumePreview data={resume} />
        </div>
      )}

      {/* Actions */}
      <div className="flex flex-col items-center gap-2">
        <Button onClick={generate} disabled={disabled}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
          {loading
            ? "Starting..."
            : cooldown > 0
              ? `Generate New Resume in ${formatTimer(cooldown)}`
              : "Generate New Resume"}
        </Button>
      </div>

      {/* Background notice */}
      {notice && (
        <div className="text-center text-sm text-primary bg-primary/10 rounded-lg px-4 py-3">
          {notice}
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="text-center text-sm text-destructive bg-destructive/10 rounded-lg px-4 py-3">
          {error}
        </div>
      )}

      {/* History */}
      {history && history.docs.length > 0 && (
        <div className="space-y-4">
          <div className="border-t pt-4">
            <h2 className="text-2xl font-bold tracking-tight mb-6">
              Previously Generated Resumes
            </h2>
            {historyLoading ? (
              <div className="flex justify-center py-10">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {history.docs.map((doc) => (
                  <ResumeCard key={String(doc._id)} resume={doc} />
                ))}
              </div>
            )}
          </div>

          {history.pages > 1 && (
            <div className="flex justify-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={historyPage <= 1}
                onClick={() => fetchHistory(historyPage - 1)}
              >
                Previous
              </Button>
              <span className="flex items-center px-3 text-sm text-muted-foreground">
                {historyPage} / {history.pages}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={historyPage >= history.pages}
                onClick={() => fetchHistory(historyPage + 1)}
              >
                Next
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
