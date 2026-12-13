import { useState } from "react";
import { BookOpen, CircleHelp, Compass, Mail } from "lucide-react";
import { WikiAsk, WikiStart, WikiTech } from "./wiki-pages";
import { Card } from "./ui";

const BUG = "report_flying_tomato_bugs@gobbledygook.me";

type Page = "start" | "ask" | "tech";

const PAGES: { id: Page; label: string; icon: typeof Compass }[] = [
  { id: "start", label: "How to", icon: Compass },
  { id: "ask", label: "Questions", icon: CircleHelp },
  { id: "tech", label: "Technical", icon: BookOpen },
];

export function WikiView() {
  const [page, setPage] = useState<Page>("start");
  return (
    <div className="grid gap-3">
      <Card>
        <h1 className="text-xl text-fg">Wiki</h1>
        <p className="mt-1 text-sm text-muted">Read this before you tap around. Short steps. Plain words.</p>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {PAGES.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setPage(item.id)}
              className={`flex min-h-16 flex-col items-center justify-center gap-1 rounded-2xl border text-xs ${page === item.id ? "border-clove text-clove" : "border-line text-muted"}`}
            >
              <item.icon className="size-5" />
              {item.label}
            </button>
          ))}
        </div>
      </Card>
      {page === "start" ? <WikiStart /> : null}
      {page === "ask" ? <WikiAsk /> : null}
      {page === "tech" ? <WikiTech /> : null}
      <Card>
        <p className="flex items-center gap-2 text-sm text-fg">
          <Mail className="size-4 text-clove" />
          Something broke?
        </p>
        <p className="mt-2 text-sm text-muted">
          Send a mail to{" "}
          <a className="break-all text-clove" href={`mailto:${BUG}`}>
            {BUG}
          </a>
          . Say what you tapped, what you saw, and the phone you use. Do not send your 24 words. Do not send a private key.
        </p>
      </Card>
    </div>
  );
}
